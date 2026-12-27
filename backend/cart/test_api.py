from datetime import date, time, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import patch

import pytest
import stripe
from django.utils import timezone
from rest_framework.test import APIClient

from cart.models import Cart, CartItem
from core.models import Barber, Barbershop, Reservation, Service, User

STRIPE_CREATE = 'cart.views.stripe.PaymentIntent.create'
STRIPE_RETRIEVE = 'cart.views.stripe.PaymentIntent.retrieve'
STRIPE_CANCEL = 'cart.views.stripe.PaymentIntent.cancel'
STRIPE_CUSTOMER = 'cart.views.get_or_create_stripe_customer'


def future_saturday():
    """Samedi dans au moins 2 semaines : ouvert 11h–21h (horaires par défaut)."""
    d = date.today() + timedelta(days=14)
    return d + timedelta(days=(5 - d.weekday()) % 7)


DAY = future_saturday()


def intent(status='requires_payment_method', pi_id='pi_cart_1'):
    return SimpleNamespace(id=pi_id, client_secret=f'{pi_id}_secret', status=status)


@pytest.fixture
def willo(db):
    Barber.objects.all().delete()
    return Barber.objects.create(name='Willo Diallo', role='Fondateur', status='Actif', is_active=True)


@pytest.fixture
def services(db, willo):
    # willo garantit qu'un Barber actif existe pour les CartItem / Reservation.
    owner = User.objects.create_user(username='owner', email='owner@test.local', password='x', role='admin')
    shop = Barbershop.objects.create(name='WilloBarber', address='Bruxelles', phone='0000', owner=owner)
    adult = Service.objects.create(name='Coupe signature', category='coupe_homme', price=Decimal('25.00'), duration=30, barbershop=shop)
    child = Service.objects.create(name='Coupe enfant', category='enfant', price=Decimal('15.00'), duration=20, barbershop=shop)
    return adult, child


@pytest.fixture
def papa(db):
    return User.objects.create_user(username='papa', email='papa@test.local', password='x')


@pytest.fixture
def other(db):
    return User.objects.create_user(username='voisin', email='voisin@test.local', password='x')


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def add(c, service, at, barber_id=None, **extra):
    # Chantier #16 Phase 3 Commit 4 — barber_id requis. Par défaut on résout
    # « Willo » (le willo fixture est autoused via les fonctions de test).
    if barber_id is None:
        barber_id = Barber.objects.get(name__istartswith='Willo ').id
    return c.post('/api/cart/items/', {
        'service_id': service.id, 'barber_id': barber_id, 'date': DAY.isoformat(), 'time': at, **extra,
    }, format='json')


# --- GET /current/ ---------------------------------------------------------

def test_current_creates_cart_once(papa):
    c = client_for(papa)
    first = c.get('/api/cart/current/')
    second = c.get('/api/cart/current/')
    assert first.status_code == 200
    assert first.data['status'] == 'open'
    assert first.data['items'] == []
    assert first.data['total_amount'] == '0.00'
    assert second.data['id'] == first.data['id']
    assert Cart.objects.filter(user=papa).count() == 1


def test_current_requires_auth(db):
    assert APIClient().get('/api/cart/current/').status_code == 401


# --- POST /items/ ----------------------------------------------------------

def test_add_item_snapshots_price_and_holds_slot(services, papa):
    adult, child = services
    c = client_for(papa)
    c.get('/api/cart/current/')
    add(c, adult, '11:00')
    r = add(c, child, '11:30', beneficiary_name='  Lucas ')

    assert r.status_code == 201
    assert r.data['item']['price_at_add'] == '15.00'
    assert r.data['item']['beneficiary_name'] == 'Lucas'
    assert r.data['item']['is_held'] is True
    assert r.data['cart_total'] == '40.00'
    assert Cart.objects.get(user=papa).expires_at > timezone.now()


def test_add_item_without_open_cart_is_400(services, papa):
    assert add(client_for(papa), services[0], '11:00').status_code == 400


def test_add_item_rejects_invalid_slots(services, papa):
    c = client_for(papa)
    c.get('/api/cart/current/')
    closed = add(c, services[0], '09:00')            # avant l'ouverture
    assert closed.status_code == 400 and 'fermé' in closed.data['error']
    add(c, services[0], '11:00')
    dup = add(c, services[1], '11:00')               # déjà dans le panier
    assert dup.status_code == 400 and 'déjà dans votre panier' in dup.data['error']


def test_add_item_rejects_slot_taken_by_reservation(services, papa, other):
    Reservation.objects.create(user=other, service=services[0], date=DAY, time=time(11, 0), barber_fk=Barber.objects.get(name__istartswith='Willo '))
    c = client_for(papa)
    c.get('/api/cart/current/')
    r = add(c, services[0], '11:00')
    assert r.status_code == 409
    assert '11:00' in r.data['error']


def test_add_item_rejects_slot_held_by_other_cart_until_it_expires(services, papa, other):
    a = client_for(other)
    a.get('/api/cart/current/')
    add(a, services[0], '11:00')

    b = client_for(papa)
    b.get('/api/cart/current/')
    assert add(b, services[0], '11:00').status_code == 409

    # Panier A abandonné : passé expires_at, le créneau redevient libre.
    Cart.objects.filter(user=other).update(expires_at=timezone.now() - timedelta(minutes=1))
    assert add(b, services[0], '11:00').status_code == 201
    assert not CartItem.objects.get(cart__user=other).is_held


# --- DELETE /items/<id>/ ---------------------------------------------------

def test_delete_item(services, papa, other):
    c = client_for(papa)
    c.get('/api/cart/current/')
    item_id = add(c, services[0], '11:00').data['item']['id']

    assert client_for(other).delete(f'/api/cart/items/{item_id}/').status_code == 403
    assert c.delete(f'/api/cart/items/{item_id}/').status_code == 204
    assert not CartItem.objects.filter(pk=item_id).exists()
    assert c.delete(f'/api/cart/items/{item_id}/').status_code == 404


@patch(STRIPE_CUSTOMER, return_value=SimpleNamespace(id='cus_1'))
@patch(STRIPE_CREATE, return_value=intent())
def test_delete_item_refused_during_checkout(_create, _customer, services, papa):
    c = client_for(papa)
    c.get('/api/cart/current/')
    item_id = add(c, services[0], '11:00').data['item']['id']
    c.post('/api/cart/checkout/')
    assert c.delete(f'/api/cart/items/{item_id}/').status_code == 409


# --- POST /checkout/ -------------------------------------------------------

def test_checkout_empty_cart_is_400(papa):
    c = client_for(papa)
    c.get('/api/cart/current/')
    assert c.post('/api/cart/checkout/').status_code == 400


@patch(STRIPE_CUSTOMER, return_value=SimpleNamespace(id='cus_1'))
@patch(STRIPE_CREATE, side_effect=stripe.error.APIConnectionError('Stripe down'))
def test_checkout_stripe_error_keeps_cart_open(_create, _customer, services, papa):
    c = client_for(papa)
    c.get('/api/cart/current/')
    add(c, services[0], '11:00')
    r = c.post('/api/cart/checkout/')
    assert r.status_code == 502
    cart = Cart.objects.get(user=papa)
    assert cart.status == 'open' and cart.total_amount is None
    assert cart.items.get().is_held


@patch(STRIPE_CUSTOMER, return_value=SimpleNamespace(id='cus_1'))
@patch(STRIPE_CREATE, return_value=intent())
def test_checkout_rejects_slot_reserved_meanwhile(_create, _customer, services, papa, other):
    c = client_for(papa)
    c.get('/api/cart/current/')
    add(c, services[0], '11:00')
    # RDV créé « par la bande » (admin) sur le créneau bloqué.
    Reservation.objects.create(user=other, service=services[0], date=DAY, time=time(11, 0), barber_fk=Barber.objects.get(name__istartswith='Willo '))
    r = c.post('/api/cart/checkout/')
    assert r.status_code == 409 and '11:00' in r.data['error']
    assert Cart.objects.get(user=papa).status == 'open'
    _create.assert_not_called()


# --- POST /cancel/ ---------------------------------------------------------

@patch(STRIPE_CANCEL)
@patch(STRIPE_RETRIEVE, return_value=intent())
@patch(STRIPE_CUSTOMER, return_value=SimpleNamespace(id='cus_1'))
@patch(STRIPE_CREATE, return_value=intent())
def test_cancel_cancels_payment_intent_and_releases_slots(_create, _customer, _retrieve, cancel, services, papa):
    c = client_for(papa)
    c.get('/api/cart/current/')
    add(c, services[0], '11:00')
    c.post('/api/cart/checkout/')

    r = c.post('/api/cart/cancel/')
    assert r.status_code == 200 and r.data['status'] == 'cancelled'
    cancel.assert_called_once_with('pi_cart_1')
    assert not CartItem.objects.filter(is_held=True).exists()
    # Nouveau panier vierge au prochain GET.
    assert c.get('/api/cart/current/').data['id'] != r.data['id']


@patch(STRIPE_CANCEL)
@patch(STRIPE_RETRIEVE, return_value=intent(status='succeeded'))
@patch(STRIPE_CUSTOMER, return_value=SimpleNamespace(id='cus_1'))
@patch(STRIPE_CREATE, return_value=intent())
def test_cancel_refused_when_already_paid(_create, _customer, _retrieve, cancel, services, papa):
    c = client_for(papa)
    c.get('/api/cart/current/')
    add(c, services[0], '11:00')
    c.post('/api/cart/checkout/')
    assert c.post('/api/cart/cancel/').status_code == 409
    cancel.assert_not_called()
    assert Cart.objects.get(user=papa).status == 'checkout'


# --- Workflow complet ------------------------------------------------------

@patch(STRIPE_CUSTOMER, return_value=SimpleNamespace(id='cus_1'))
@patch(STRIPE_CREATE, return_value=intent())
def test_full_workflow_cart_to_checkout(create, _customer, services, papa):
    adult, child = services
    c = client_for(papa)
    cart_id = c.get('/api/cart/current/').data['id']
    assert add(c, adult, '11:00').status_code == 201
    assert add(c, child, '11:30', beneficiary_name='Lucas').status_code == 201
    assert add(c, child, '12:00', beneficiary_name='Noah').status_code == 201

    r = c.post('/api/cart/checkout/', {'amount': 1}, format='json')  # un montant client est ignoré

    assert r.status_code == 200
    assert r.data['client_secret'] == r.data['clientSecret'] == 'pi_cart_1_secret'
    assert r.data['payment_intent_id'] == 'pi_cart_1'
    assert r.data['cart']['status'] == 'checkout'
    assert r.data['cart']['total_amount'] == '55.00'

    kwargs = create.call_args.kwargs
    assert kwargs['amount'] == 5500 and kwargs['currency'] == 'eur'
    assert kwargs['metadata'] == {'kind': 'cart', 'cart_id': cart_id, 'user_id': papa.id}
    assert kwargs['customer'] == 'cus_1'

    cart = Cart.objects.get(pk=cart_id)
    assert cart.stripe_payment_intent_id == 'pi_cart_1'
    assert cart.total_amount == Decimal('55.00')
    assert all(item.is_held for item in cart.items.all())
    # Étape 3 : les Reservation ne sont créées qu'au paiement confirmé.
    assert not Reservation.objects.exists()
    # Second checkout pendant le paiement : refusé.
    assert c.post('/api/cart/checkout/').status_code == 409
