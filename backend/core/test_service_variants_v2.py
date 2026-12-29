"""Chantier "service variantes V1.5" partie 2/2 — propagation bout-en-bout.

Couvre :
  - Reservation : variant_id en entrée + variant_name exposé en lecture.
  - Rejet d'une variante qui n'appartient pas au service choisi.
  - SSE `reservation_payload` (via `signals.reservation_payload`) : propage
    `variant_name` au dashboard.
  - Email de confirmation : la variante apparaît dans la ligne « Prestation ».
  - Suppression (désactivation) d'une variante : `SET_NULL` conserve le RDV.
"""
from datetime import date, time, timedelta
from decimal import Decimal

import pytest
from rest_framework.test import APIClient

from core.emails import render_reservation_email
from core.models import Barber, Barbershop, Reservation, Service, ServiceVariant, User
from core.signals import reservation_payload

pytestmark = pytest.mark.django_db


FUTURE = date.today() + timedelta(days=14)


@pytest.fixture
def willo(db):
    Barber.objects.all().delete()
    return Barber.objects.create(name='Willo Diallo', role='Fondateur', status='Actif', is_active=True)


@pytest.fixture
def services(db, willo):
    owner = User.objects.create_user(username='owner', email='owner@test.local', password='x', role='admin')
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=owner)
    signature = Service.objects.create(name='Signature', category='coupe_homme', price=Decimal('45'), duration=45, barbershop=shop)
    barbe = Service.objects.create(name='Barbe', category='barbe', price=Decimal('25'), duration=30, barbershop=shop)
    return signature, barbe


@pytest.fixture
def variants(services):
    signature, _ = services
    v1 = ServiceVariant.objects.create(service=signature, name='Taper bas', description='Fondu discret', display_order=0)
    v2 = ServiceVariant.objects.create(service=signature, name='Burst fade', display_order=1)
    inactive = ServiceVariant.objects.create(service=signature, name='Legacy', display_order=2, is_active=False)
    return v1, v2, inactive


@pytest.fixture
def client_user(db):
    return User.objects.create_user(username='paul', email='paul@test.local', password='x', first_name='Paul')


def _auth_client(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def test_reservation_accepts_variant_id(services, variants, willo, client_user):
    signature, _ = services
    taper, _, _ = variants
    c = _auth_client(client_user)
    r = c.post('/api/reservations/', {
        'service': signature.id,
        'barber_id': willo.id,
        'variant_id': taper.id,
        'date': FUTURE.isoformat(),
        'time': '11:00',
    }, format='json')
    assert r.status_code == 201, r.data
    assert r.data['variant_name'] == 'Taper bas'
    created = Reservation.objects.get(pk=r.data['id'])
    assert created.variant_id == taper.id


def test_reservation_without_variant_is_valid(services, willo, client_user):
    _, barbe = services
    c = _auth_client(client_user)
    r = c.post('/api/reservations/', {
        'service': barbe.id,
        'barber_id': willo.id,
        'date': FUTURE.isoformat(),
        'time': '11:00',
    }, format='json')
    assert r.status_code == 201, r.data
    assert r.data['variant_name'] == ''
    assert Reservation.objects.get(pk=r.data['id']).variant_id is None


def test_reservation_rejects_variant_of_another_service(services, variants, willo, client_user):
    _, barbe = services  # Barbe
    taper, _, _ = variants  # Appartient à Signature
    c = _auth_client(client_user)
    r = c.post('/api/reservations/', {
        'service': barbe.id,
        'barber_id': willo.id,
        'variant_id': taper.id,
        'date': FUTURE.isoformat(),
        'time': '11:00',
    }, format='json')
    assert r.status_code == 400
    assert 'variant_id' in r.data


def test_reservation_rejects_inactive_variant(services, variants, willo, client_user):
    signature, _ = services
    _, _, inactive = variants
    c = _auth_client(client_user)
    r = c.post('/api/reservations/', {
        'service': signature.id,
        'barber_id': willo.id,
        'variant_id': inactive.id,
        'date': FUTURE.isoformat(),
        'time': '11:00',
    }, format='json')
    assert r.status_code == 400
    assert 'variant_id' in r.data


def test_reservation_payload_includes_variant_name(services, variants, willo, client_user):
    signature, _ = services
    taper, _, _ = variants
    resa = Reservation.objects.create(
        user=client_user, service=signature, variant=taper, barber_fk=willo,
        date=FUTURE, time=time(14, 0),
    )
    payload = reservation_payload(resa)
    assert payload['service_name'] == 'Signature'
    assert payload['variant_name'] == 'Taper bas'


def test_reservation_payload_variant_name_empty_when_no_variant(services, willo, client_user):
    _, barbe = services
    resa = Reservation.objects.create(
        user=client_user, service=barbe, barber_fk=willo,
        date=FUTURE, time=time(14, 0),
    )
    payload = reservation_payload(resa)
    assert payload['variant_name'] == ''


def test_confirmation_email_includes_variant(services, variants, willo, client_user):
    signature, _ = services
    taper, _, _ = variants
    resa = Reservation.objects.create(
        user=client_user, service=signature, variant=taper, barber_fk=willo,
        date=FUTURE, time=time(14, 0),
    )
    subject, html = render_reservation_email(resa, 'confirmed', 'https://willobarber.example')
    # La variante doit apparaître à côté du nom du service dans le corps HTML.
    assert 'Signature · Taper bas' in html


def test_confirmation_email_no_variant_falls_back_to_service_only(services, willo, client_user):
    _, barbe = services
    resa = Reservation.objects.create(
        user=client_user, service=barbe, barber_fk=willo,
        date=FUTURE, time=time(14, 0),
    )
    _, html = render_reservation_email(resa, 'confirmed', 'https://willobarber.example')
    assert 'Barbe' in html
    # Aucun séparateur de variante parasite : pas de « · Taper » surprise.
    assert '· Taper' not in html


def test_deactivating_variant_keeps_reservation(services, variants, willo, client_user):
    signature, _ = services
    taper, _, _ = variants
    resa = Reservation.objects.create(
        user=client_user, service=signature, variant=taper, barber_fk=willo,
        date=FUTURE, time=time(14, 0),
    )
    # Admin bascule la variante en inactive : le RDV existant garde l'info.
    taper.is_active = False
    taper.save(update_fields=['is_active'])
    resa.refresh_from_db()
    assert resa.variant_id == taper.id
    assert resa.variant.name == 'Taper bas'


def test_deleting_variant_sets_reservation_variant_to_null(services, variants, willo, client_user):
    signature, _ = services
    taper, _, _ = variants
    resa = Reservation.objects.create(
        user=client_user, service=signature, variant=taper, barber_fk=willo,
        date=FUTURE, time=time(14, 0),
    )
    taper.delete()
    resa.refresh_from_db()
    # SET_NULL : le RDV reste, mais la variante est effacée.
    assert resa.variant_id is None
    assert resa.service_id == signature.id
