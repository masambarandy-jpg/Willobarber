from datetime import time, timedelta
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from cart.models import Cart, CartItem
from core.models import Barber, Barbershop, Reservation, Service, User
from core.recommendations import salon_now

pytestmark = pytest.mark.django_db

BANNED = '/api/users/banned/'
QUICK = '/api/reservations/quick-create/'
REASON = 'Trois lapins en un mois'


def api_for(user=None):
    api = APIClient()
    if user:
        api.force_authenticate(user)
    return api


def ban(by_user, target, reason=REASON):
    return api_for(by_user).post(f'/api/users/{target.pk}/ban/', {'reason': reason}, format='json')


def unban(by_user, target):
    return api_for(by_user).post(f'/api/users/{target.pk}/unban/')


def _willo_fk():
    barber, _ = Barber.objects.get_or_create(
        name='Willo Diallo',
        defaults={'role': 'Fondateur', 'status': 'Actif', 'is_active': True},
    )
    return barber


def book(client, service, days, status='confirmed'):
    return Reservation.objects.create(
        user=client, service=service, barber_fk=_willo_fk(),
        date=salon_now().date() + timedelta(days=days), time=time(14), status=status,
    )


def assert_refused_without_reason(response):
    """Le client apprend le refus, jamais le motif."""
    assert response.status_code == 403
    assert response.json() == {'error': 'Réservation impossible. Contactez le salon.', 'code': 'user_banned'}


@pytest.fixture
def admin():
    return User.objects.create_user('gerant', first_name='Gérant', role='admin')


@pytest.fixture
def barber():
    return User.objects.create_user('willo', first_name='Willo', role='barber')


@pytest.fixture
def other_barber():
    return User.objects.create_user('malik', first_name='Malik', role='barber')


@pytest.fixture
def service(admin):
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=admin)
    return Service.objects.create(name='Coupe', price=20, duration=30, barbershop=shop)


@pytest.fixture
def client():
    return User.objects.create_user('lucas', first_name='Lucas', phone='0470 11 22 33')


@pytest.fixture
def regular(client, service):
    """Client ayant déjà eu un RDV au salon."""
    book(client, service, days=-10)
    return client


@pytest.fixture
def banned(regular, barber):
    regular.ban(barber, REASON)
    return regular


@pytest.fixture
def stripe_create(monkeypatch):
    """Réponses plausibles : si un blocage saute, le test échoue sans appeler Stripe."""
    create = Mock(return_value=SimpleNamespace(id='pi_1', client_secret='s', status='requires_payment_method'))
    monkeypatch.setattr('stripe.PaymentIntent.create', create)
    monkeypatch.setattr('stripe.Customer.create', Mock(return_value=SimpleNamespace(id='cus_1')))
    return create


# ─── Bannir ──────────────────────────────────────────────────────────────────

# Annulé ou no-show : c'est justement le client qu'on veut pouvoir bannir.
@pytest.mark.parametrize('status', ['confirmed', 'no_show', 'cancelled_client'])
def test_barber_can_ban_client_with_prior_appointment(barber, client, service, status):
    book(client, service, days=-10, status=status)

    response = ban(barber, client)

    assert response.status_code == 200
    data = response.json()
    assert (data['is_banned'], data['ban_reason'], data['banned_by_name']) == (True, REASON, 'Willo')
    client.refresh_from_db()
    assert (client.is_banned, client.ban_reason, client.banned_by) == (True, REASON, barber)
    assert timezone.now() - client.banned_at < timedelta(minutes=1)


def test_admin_can_ban_client(admin, regular):
    assert ban(admin, regular).status_code == 200
    regular.refresh_from_db()
    assert regular.banned_by == admin


def test_superuser_with_client_role_can_ban(regular):
    root = User.objects.create_superuser('root', 'root@test.local', 'x')
    assert ban(root, regular).status_code == 200


def test_barber_cannot_ban_client_without_prior_appointment(barber, client, service):
    book(client, service, days=10)  # à venir : ne compte pas

    response = ban(barber, client)

    assert response.status_code == 403
    assert response.json()['code'] == 'no_relationship'
    client.refresh_from_db()
    assert not client.is_banned


def test_barber_cannot_ban_another_barber(barber, other_barber):
    response = ban(barber, other_barber)

    assert response.status_code == 400
    assert response.json()['code'] == 'not_a_client'
    other_barber.refresh_from_db()
    assert not other_barber.is_banned


def test_client_cannot_ban_anyone(regular, banned):
    intruder = User.objects.create_user('intrus')

    assert ban(intruder, regular, 'x').status_code == 403
    assert unban(intruder, banned).status_code == 403
    assert api_for(intruder).get(BANNED).status_code == 403
    banned.refresh_from_db()
    assert (banned.is_banned, banned.ban_reason) == (True, REASON)


def test_anonymous_is_rejected(regular):
    assert ban(None, regular).status_code == 401
    assert unban(None, regular).status_code == 401
    assert api_for().get(BANNED).status_code == 401


@pytest.mark.parametrize('body', [{}, {'reason': ''}, {'reason': '   '}, {'reason': None}])
def test_ban_reason_required(barber, regular, body):
    response = api_for(barber).post(f'/api/users/{regular.pk}/ban/', body, format='json')

    assert response.status_code == 400
    assert response.json()['code'] == 'missing_reason'
    regular.refresh_from_db()
    assert not regular.is_banned


def test_double_ban_updates_reason(other_barber, banned):
    first_ban = banned.banned_at

    assert ban(other_barber, banned, 'Insultes').status_code == 200

    banned.refresh_from_db()
    assert (banned.is_banned, banned.ban_reason, banned.banned_by) == (True, 'Insultes', other_barber)
    assert banned.banned_at > first_ban


def test_unban_resets_all_fields(admin, banned):
    assert unban(admin, banned).status_code == 200

    banned.refresh_from_db()
    assert (banned.is_banned, banned.ban_reason, banned.banned_at, banned.banned_by) == (False, '', None, None)


# ─── Consulter ───────────────────────────────────────────────────────────────

def test_banned_user_appears_in_banned_list(barber, banned):
    User.objects.create_user('sans-histoire')

    data = api_for(barber).get(BANNED).json()

    assert [c['id'] for c in data] == [banned.pk]
    assert (data[0]['ban_reason'], data[0]['banned_by_name']) == (REASON, 'Willo')
    unban(barber, banned)
    assert api_for(barber).get(BANNED).json() == []


def test_admin_sees_bans_from_all_barbers(admin, barber, other_barber, service):
    for by_user in (barber, other_barber):
        target = User.objects.create_user(f'banni-par-{by_user.username}')
        book(target, service, days=-10 if by_user == barber else -11)
        assert ban(by_user, target).status_code == 200

    data = api_for(admin).get(BANNED).json()

    assert {c['banned_by_name'] for c in data} == {'Willo', 'Malik'}


def test_barber_sees_bans_from_other_barbers(other_barber, banned):
    data = api_for(other_barber).get(BANNED).json()

    assert [(c['id'], c['banned_by_name']) for c in data] == [(banned.pk, 'Willo')]


def test_client_list_shows_ban_status(admin, banned):
    data = api_for(admin).get('/api/clients/').json()

    assert [(c['id'], c['is_banned'], c['ban_reason']) for c in data] == [(banned.pk, True, REASON)]


def test_banned_client_never_sees_the_ban_in_their_profile(banned):
    data = api_for(banned).get('/api/auth/me/').json()

    assert not [key for key in data if 'ban' in key]


# ─── Réserver ────────────────────────────────────────────────────────────────

def test_banned_client_cannot_create_reservation(banned, service):
    response = api_for(banned).post('/api/reservations/', {
        'service': service.pk, 'date': (salon_now().date() + timedelta(days=3)).isoformat(), 'time': '14:00',
    }, format='json')

    assert_refused_without_reason(response)
    assert Reservation.objects.filter(user=banned).count() == 1


def test_create_payment_intent_blocks_banned_client(stripe_create, banned):
    response = api_for(banned).post('/api/payments/create-payment-intent/', {'amount': 5}, format='json')

    assert_refused_without_reason(response)
    stripe_create.assert_not_called()


def test_cart_payment_blocks_banned_client(stripe_create, barber, regular, service):
    # Banni après avoir rempli son panier.
    cart = Cart.objects.create(user=regular, expires_at=timezone.now() + timedelta(minutes=15))
    CartItem.objects.create(
        cart=cart, service=service, barber_fk=_willo_fk(), date=salon_now().date() + timedelta(days=3), time=time(14),
        price_at_add=service.price, is_held=True,
    )
    regular.ban(barber, REASON)

    assert_refused_without_reason(api_for(regular).post('/api/cart/checkout/', {}, format='json'))

    stripe_create.assert_not_called()
    cart.refresh_from_db()
    assert (cart.status, cart.stripe_payment_intent_id) == (Cart.STATUS_OPEN, None)
    assert Reservation.objects.filter(user=regular).count() == 1


def test_banned_client_cannot_hold_a_slot_in_cart(banned, service):
    Cart.objects.create(user=banned)

    response = api_for(banned).post('/api/cart/items/', {
        'service_id': service.pk, 'barber_id': _willo_fk().id, 'time': '14:00',
        'date': (salon_now().date() + timedelta(days=3)).isoformat(),
    }, format='json')

    assert_refused_without_reason(response)
    assert not CartItem.objects.exists()


def test_quick_create_shows_reason_to_salon_then_works_after_unban(barber, banned, service):
    payload = {
        'first_name': 'Lucas', 'phone': '0470 11 22 33', 'service_id': service.pk, 'barber_id': _willo_fk().id,
        'date': (salon_now().date() + timedelta(days=3)).isoformat(), 'time': '14:00',
    }

    refused = api_for(barber).post(QUICK, payload, format='json')

    assert refused.status_code == 403
    data = refused.json()
    assert (data['code'], data['user_id'], data['ban_reason']) == ('user_banned', banned.pk, REASON)
    assert REASON in data['error']
    assert Reservation.objects.filter(user=banned).count() == 1

    unban(barber, banned)
    assert api_for(barber).post(QUICK, payload, format='json').status_code == 201


# ─── RDV existants ───────────────────────────────────────────────────────────

def test_banned_client_still_sees_their_past_appointments(banned):
    data = api_for(banned).get('/api/reservations/').json()

    assert [r['id'] for r in data] == [banned.reservation_set.get().pk]


def test_banned_but_existing_future_appointment_still_valid(barber, regular, service):
    upcoming = book(regular, service, days=5)

    assert ban(barber, regular).status_code == 200

    upcoming.refresh_from_db()
    assert upcoming.status == 'confirmed'
    assert upcoming.pk in [r['id'] for r in api_for(regular).get('/api/reservations/').json()]
