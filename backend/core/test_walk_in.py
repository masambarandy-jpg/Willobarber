import importlib
import logging
from datetime import date, time, timedelta
from types import SimpleNamespace

import pytest
from django.apps import apps
from django.core.exceptions import ValidationError
from django.db import IntegrityError, connection, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from core.models import Barbershop, Reservation, Service, User
from core.phone import normalize_phone

pytestmark = pytest.mark.django_db

PHONE = '+32470112233'


def make_walk_in(phone='0470 11 22 33', username='walkin_1'):
    return User.objects.create_user(username, first_name='Sam', phone=phone, account_status='walk_in')


@pytest.mark.parametrize('raw, expected', [
    ('0470 11 22 33', PHONE),
    ('0470/11.22.33', PHONE),
    ('0470-11-22-33', PHONE),
    ('+32 470 11 22 33', PHONE),
    ('0032470112233', PHONE),
    ('32470112233', PHONE),
    ('+32 (0)470 11 22 33', PHONE),
    ('0032 (0)470 11 22 33', PHONE),
    ('+320470112233', PHONE),
    ('02 555 04 04', '+3225550404'),
    ('(02) 555 04 04', '+3225550404'),
    ('+33 6 45 78 29 70', '+33645782970'),
    ('06 45 78 29 70', None),
    ('0470 11 22 3', None),
    ('470112233', None),
    ('abc', None),
    ('', None),
    (None, None),
])
def test_normalize_phone(raw, expected):
    assert normalize_phone(raw) == expected


def test_existing_style_user_is_active_by_default():
    user = User.objects.create_user('client')
    assert user.account_status == 'active'
    assert user.status == 'nouveau'
    assert user.phone_e164 is None


def test_walk_in_then_activate():
    user = make_walk_in()
    assert user.is_walk_in()
    assert not user.has_usable_password()
    user.generate_activation_token()

    user.activate('Motdepasse-123')

    user.refresh_from_db()
    assert not user.is_walk_in()
    assert user.account_status == 'active'
    assert user.check_password('Motdepasse-123')
    assert user.activation_token is None
    assert user.activation_token_expires_at is None


def test_active_account_cannot_be_activated_again():
    user = User.objects.create_user('client', password='Original-123')
    with pytest.raises(ValueError):
        user.generate_activation_token()
    with pytest.raises(ValueError):
        user.activate('Pirate-123')
    user.refresh_from_db()
    assert user.check_password('Original-123')


def test_activation_token_is_stored_hashed():
    user = make_walk_in()
    raw = user.generate_activation_token()
    user.refresh_from_db()
    assert user.activation_token != raw
    assert user.activation_token == User.hash_activation_token(raw)
    remaining = user.activation_token_expires_at - timezone.now()
    assert timedelta(days=6, hours=23) < remaining <= timedelta(days=7)

    assert user.generate_activation_token() != raw
    assert user.activation_token != User.hash_activation_token(raw)


def test_phone_is_deduplicated_whatever_its_format():
    user = make_walk_in('0470 11 22 33')
    assert user.phone == '0470 11 22 33'
    assert user.phone_e164 == PHONE
    with pytest.raises(ValidationError):
        User(username='autre', phone='+32 470 11 22 33').clean()
    with pytest.raises(IntegrityError), transaction.atomic():
        make_walk_in('0032470112233', username='walkin_2')


def test_empty_or_invalid_phones_do_not_collide():
    for i, phone in enumerate([None, None, '', '', 'abc', 'abc']):
        assert make_walk_in(phone, username=f'u{i}').phone_e164 is None


def test_phone_e164_follows_phone_with_update_fields():
    user = User.objects.get(pk=make_walk_in().pk)
    user.phone = ''
    user.save(update_fields=['phone'])
    user.refresh_from_db()
    assert user.phone_e164 is None


def test_account_deletion_erases_normalized_phone():
    user = make_walk_in()
    api = APIClient()
    api.force_authenticate(User.objects.get(pk=user.pk))
    assert api.delete('/api/auth/delete-account/').status_code == 200
    user.refresh_from_db()
    assert (user.phone, user.phone_e164) == ('', None)


def test_profile_rejects_taken_phone_with_400():
    make_walk_in()
    client = User.objects.create_user('client', phone='0471 00 00 00')
    api = APIClient()
    api.force_authenticate(client)
    response = api.patch('/api/auth/me/', {'phone': '+32470112233'}, format='json')
    assert response.status_code == 400
    assert response.data['phone'] == [User.PHONE_TAKEN_MESSAGE]
    # Changer le format de son propre numéro reste possible.
    response = api.patch('/api/auth/me/', {'phone': '+32471000000'}, format='json')
    assert response.status_code == 200


def test_register_rejects_taken_phone_with_400():
    make_walk_in()
    response = APIClient().post('/api/auth/register/', {
        'username': 'nouveau@example.com', 'email': 'nouveau@example.com', 'first_name': 'N', 'last_name': 'N',
        'password': 'Motdepasse-123', 'password2': 'Motdepasse-123', 'phone': '32470112233',
    }, format='json')
    assert response.status_code == 400
    assert 'phone' in response.data


def test_backfill_gives_number_to_most_active_non_deleted_account(caplog):
    few, most, deleted = (User.objects.create_user(name) for name in ('few', 'most', 'deleted'))
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=few)
    service = Service.objects.create(name='Coupe', price=20, duration=30, barbershop=shop)
    day = date(2030, 1, 1)
    for owner, count in ((few, 1), (most, 2), (deleted, 3)):
        for _ in range(count):
            Reservation.objects.create(user=owner, service=service, date=day, time=time(10))
            day += timedelta(days=1)
    # update() contourne save() : reproduit les données d'avant la migration.
    User.objects.filter(pk=few.pk).update(phone='0470 11 22 33')
    User.objects.filter(pk=most.pk).update(phone='+32470112233')
    User.objects.filter(pk=deleted.pk).update(phone='32470112233', is_deleted=True)

    migration = importlib.import_module('core.migrations.0044_backfill_phone_e164')
    with caplog.at_level(logging.WARNING):
        # backfill ne lit que schema_editor.connection.
        migration.backfill(apps, SimpleNamespace(connection=connection))

    for user in (few, most, deleted):
        user.refresh_from_db()
    assert (few.phone_e164, most.phone_e164, deleted.phone_e164) == (None, PHONE, None)
    assert few.phone == '0470 11 22 33'
    assert f'user {most.pk} garde' in caplog.text and f'[{few.pk}]' in caplog.text
    assert '470112233' not in caplog.text

    # Le doublon historique reste utilisable : save() complet et profil inchangé.
    duplicate = User.objects.get(pk=few.pk)
    duplicate.first_name = 'Sam'
    duplicate.full_clean(exclude=['password'])
    duplicate.save()
    api = APIClient()
    api.force_authenticate(duplicate)
    response = api.patch('/api/auth/me/', {'first_name': 'Max', 'phone': '0470 11 22 33'}, format='json')
    assert response.status_code == 200
