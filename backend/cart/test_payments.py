"""Étape 3 : webhook Stripe, expire_carts, carte enregistrée."""
import hashlib
import hmac
import json
import time as clock
from datetime import time, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import patch

import pytest
import stripe
from django.core.management import call_command
from django.utils import timezone
from rest_framework.test import APIClient

from cart.availability import is_slot_held
from cart.emails import render_cart_confirmation_email
from cart.models import Cart, CartItem
from cart.test_api import DAY, add, client_for, intent, other, papa, services, willo  # noqa: F401 (fixtures)
from core.models import Barber, Reservation

SECRET = 'whsec_cart_test'
PI = 'pi_cart_1'


@pytest.fixture(autouse=True)
def webhook_secret(settings):
    settings.STRIPE_CART_WEBHOOK_SECRET = SECRET
    settings.APP_URL = 'https://app.test/'


def make_cart(user, services, status=Cart.STATUS_CHECKOUT, pi=PI, expires_in=timedelta(minutes=10)):
    """Panier « papa + Lucas + Noah » (55 €), créneaux bloqués."""
    adult, child = services
    cart = Cart.objects.create(user=user, status=status, stripe_payment_intent_id=pi,
                               total_amount=Decimal('55.00'), expires_at=timezone.now() + expires_in)
    CartItem.objects.create(cart=cart, service=adult, barber_fk=Barber.objects.get(name__istartswith='Willo '), date=DAY, time=time(11, 0),
                            price_at_add=Decimal('25.00'), is_held=True)
    CartItem.objects.create(cart=cart, service=child, barber_fk=Barber.objects.get(name__istartswith='Willo '), date=DAY, time=time(11, 30),
                            beneficiary_name='Lucas', price_at_add=Decimal('15.00'), is_held=True)
    CartItem.objects.create(cart=cart, service=child, barber_fk=Barber.objects.get(name__istartswith='Willo '), date=DAY, time=time(12, 0),
                            beneficiary_name='Noah', price_at_add=Decimal('15.00'), is_held=True)
    return cart


def send_event(event_type, pi_id=PI, secret=SECRET):
    payload = json.dumps({
        'id': 'evt_1', 'object': 'event', 'type': event_type,
        'data': {'object': {'id': pi_id, 'object': 'payment_intent'}},
    })
    ts = int(clock.time())
    sig = hmac.new(secret.encode(), f"{ts}.{payload}".encode(), hashlib.sha256).hexdigest()
    return APIClient().post('/api/cart/webhook/', data=payload, content_type='application/json',
                            HTTP_STRIPE_SIGNATURE=f"t={ts},v1={sig}")


# --- Webhook payment_intent.succeeded --------------------------------------

@patch('cart.payments.queue_cart_confirmation_email')
def test_succeeded_confirms_cart_and_creates_reservation_group(queue_email, services, papa):
    cart = make_cart(papa, services)

    r = send_event('payment_intent.succeeded')

    assert r.status_code == 200
    cart.refresh_from_db()
    assert cart.status == 'paid' and cart.paid_at is not None

    parent, lucas, noah = Reservation.objects.order_by('time')
    assert {r.status for r in (parent, lucas, noah)} == {'pending'}
    assert parent.payment_intent_id == PI and parent.amount_paid == Decimal('55.00')
    assert parent.payment_status == 'paid_online' and parent.parent_reservation is None
    for child in (lucas, noah):
        assert child.parent_reservation == parent
        assert child.payment_intent_id == '' and child.amount_paid == 0

    items = list(cart.items.order_by('time'))
    assert [i.reservation for i in items] == [parent, lucas, noah]
    assert not any(i.is_held for i in items)
    papa.refresh_from_db()
    assert papa.loyalty_points == 25 * 2 + 10 + 10
    queue_email.assert_called_once()


@patch('cart.payments.queue_cart_confirmation_email')
def test_succeeded_twice_is_idempotent(_email, services, papa):
    make_cart(papa, services)
    send_event('payment_intent.succeeded')
    r = send_event('payment_intent.succeeded')
    assert r.status_code == 200
    assert Reservation.objects.count() == 3


def test_succeeded_unknown_payment_intent_is_ignored(services, papa):
    make_cart(papa, services)
    r = send_event('payment_intent.succeeded', pi_id='pi_ancien_flow')
    assert r.status_code == 200
    assert not Reservation.objects.exists()


def test_bad_signature_is_400(services, papa):
    make_cart(papa, services)
    assert send_event('payment_intent.succeeded', secret='whsec_autre').status_code == 400
    assert Cart.objects.get().status == 'checkout'


def test_missing_secret_is_503(settings, db):
    settings.STRIPE_CART_WEBHOOK_SECRET = None
    assert send_event('payment_intent.succeeded').status_code == 503


@patch('cart.payments.queue_auto_refund_emails')
@patch('cart.payments.stripe.Refund.create', return_value=SimpleNamespace(id='re_1'))
def test_succeeded_with_slot_taken_meanwhile_refunds_everything(refund, refund_emails, services, papa, other):
    cart = make_cart(papa, services)
    # RDV posé par le salon sur le créneau de Noah pendant le paiement.
    Reservation.objects.create(user=other, service=services[1], date=DAY, time=time(12, 0), barber_fk=Barber.objects.get(name__istartswith='Willo '))

    assert send_event('payment_intent.succeeded').status_code == 200
    assert send_event('payment_intent.succeeded').status_code == 200   # renvoi Stripe

    cart.refresh_from_db()
    assert cart.status == 'cancelled' and cart.refund_id == 're_1'
    refund.assert_called_once_with(payment_intent=PI, idempotency_key=f'cart-refund-{cart.id}-{PI}')
    refund_emails.assert_called_once()
    assert Reservation.objects.count() == 1                             # seul le RDV du salon
    assert not CartItem.objects.filter(is_held=True).exists()


@patch('cart.payments.queue_auto_refund_emails')
@patch('cart.payments.stripe.Refund.create', return_value=SimpleNamespace(id='re_2'))
def test_succeeded_on_expired_cart_refunds(refund, _emails, services, papa):
    make_cart(papa, services, status=Cart.STATUS_EXPIRED)
    send_event('payment_intent.succeeded')
    refund.assert_called_once()
    assert Cart.objects.get().status == 'cancelled'
    assert not Reservation.objects.exists()


@patch('cart.payments.queue_auto_refund_failure_alert')
@patch('cart.payments.stripe.Refund.create', side_effect=stripe.error.APIConnectionError('down'))
def test_failed_auto_refund_alerts_admin(_refund, alert, services, papa):
    make_cart(papa, services, status=Cart.STATUS_CANCELLED)
    assert send_event('payment_intent.succeeded').status_code == 200
    alert.assert_called_once()


def test_confirmation_email_lists_every_slot_once(services, papa):
    cart = make_cart(papa, services)
    subject, html = render_cart_confirmation_email(cart, 'https://app.test/')
    assert 'confirmés' in subject
    for text in ('Lucas', 'Noah', 'papa', '11h00', '11h30', '12h00', '55 €'):
        assert text in html


# --- Webhook payment_intent.payment_failed ---------------------------------

@patch('cart.payments.stripe.PaymentIntent.cancel')
def test_payment_failed_reopens_cart_and_cancels_intent(cancel, services, papa):
    cart = make_cart(papa, services)

    assert send_event('payment_intent.payment_failed').status_code == 200

    cancel.assert_called_once_with(PI)
    cart.refresh_from_db()
    assert cart.status == 'open'
    assert cart.stripe_payment_intent_id is None and cart.total_amount is None
    assert cart.expires_at > timezone.now() + timedelta(minutes=14)
    assert all(i.is_held for i in cart.items.all())
    assert not Reservation.objects.exists()


# --- Blocage : variante open / checkout ------------------------------------

def test_checkout_hold_survives_expiry_but_open_hold_does_not(services, papa, other):
    make_cart(papa, services, expires_in=-timedelta(minutes=30))
    willo = Barber.objects.get(name__istartswith='Willo ')
    assert is_slot_held(willo, DAY, time(11, 0))
    Cart.objects.filter(user=papa).update(status=Cart.STATUS_OPEN)
    assert not is_slot_held(willo, DAY, time(11, 0))


# --- expire_carts ----------------------------------------------------------

def test_expire_carts_expires_stale_open_carts_only(services, papa, other):
    stale = make_cart(papa, services, status=Cart.STATUS_OPEN, pi=None, expires_in=-timedelta(minutes=1))
    fresh = Cart.objects.create(user=other, expires_at=timezone.now() + timedelta(minutes=5))

    call_command('expire_carts')

    stale.refresh_from_db()
    fresh.refresh_from_db()
    assert stale.status == 'expired'
    assert not stale.items.filter(is_held=True).exists()
    assert fresh.status == 'open'


@patch('cart.management.commands.expire_carts.stripe.PaymentIntent.cancel')
@patch('cart.management.commands.expire_carts.stripe.PaymentIntent.retrieve',
       return_value=intent(status='requires_payment_method'))
def test_expire_carts_cancels_abandoned_checkout(retrieve, cancel, services, papa):
    cart = make_cart(papa, services, expires_in=-timedelta(minutes=1))

    call_command('expire_carts')

    retrieve.assert_called_once_with(PI)
    cancel.assert_called_once_with(PI)
    cart.refresh_from_db()
    assert cart.status == 'expired'
    assert not cart.items.filter(is_held=True).exists()


@patch('cart.management.commands.expire_carts.stripe.PaymentIntent.retrieve')
def test_expire_carts_leaves_recent_checkout_alone(retrieve, services, papa):
    cart = make_cart(papa, services, expires_in=timedelta(minutes=5))
    call_command('expire_carts')
    retrieve.assert_not_called()
    cart.refresh_from_db()
    assert cart.status == 'checkout'


@patch('cart.payments.queue_cart_confirmation_email')
@patch('cart.management.commands.expire_carts.stripe.PaymentIntent.cancel')
@patch('cart.management.commands.expire_carts.stripe.PaymentIntent.retrieve', return_value=intent(status='succeeded'))
def test_expire_carts_confirms_cart_whose_webhook_was_lost(_retrieve, cancel, _email, services, papa):
    cart = make_cart(papa, services, expires_in=-timedelta(minutes=1))
    call_command('expire_carts')
    cancel.assert_not_called()
    cart.refresh_from_db()
    assert cart.status == 'paid'
    assert Reservation.objects.count() == 3


@patch('cart.management.commands.expire_carts.stripe.PaymentIntent.retrieve', return_value=intent(status='processing'))
def test_expire_carts_waits_for_processing_payment(_retrieve, services, papa):
    cart = make_cart(papa, services, expires_in=-timedelta(minutes=1))
    call_command('expire_carts')
    cart.refresh_from_db()
    assert cart.status == 'checkout'


# --- Checkout avec carte enregistrée ---------------------------------------

def _open_cart_with_item(user, services):
    c = client_for(user)
    c.get('/api/cart/current/')
    add(c, services[0], '11:00')
    return c


@patch('cart.payments.queue_cart_confirmation_email')
@patch('cart.views.stripe.PaymentIntent.create', return_value=intent(status='succeeded'))
@patch('cart.views._customer_payment_method', return_value=SimpleNamespace(id='pm_saved'))
def test_saved_card_paid_immediately_confirms_cart(_pm, create, queue_email, services, papa):
    papa.stripe_customer_id = 'cus_1'
    papa.save()
    c = _open_cart_with_item(papa, services)

    r = c.post('/api/cart/checkout/', {'payment_method_id': 'pm_saved'}, format='json')

    assert r.status_code == 200
    assert r.data['status'] == 'succeeded'
    assert r.data['cart']['status'] == 'paid'
    kwargs = create.call_args.kwargs
    assert kwargs['payment_method'] == 'pm_saved' and kwargs['customer'] == 'cus_1'
    assert kwargs['off_session'] is True and kwargs['confirm'] is True
    assert kwargs['amount'] == 2500
    assert Reservation.objects.get().payment_intent_id == PI
    queue_email.assert_called_once()


@patch('cart.views._customer_payment_method', return_value=SimpleNamespace(id='pm_saved'))
def test_saved_card_requiring_3ds_returns_client_secret(_pm, services, papa):
    c = _open_cart_with_item(papa, services)
    error = stripe.error.CardError('Authentication required', None, 'authentication_required', json_body={
        'error': {'code': 'authentication_required', 'type': 'card_error',
                  'payment_intent': {'id': 'pi_3ds', 'object': 'payment_intent', 'client_secret': 'pi_3ds_secret'}},
    })
    with patch('cart.views.stripe.PaymentIntent.create', side_effect=error):
        r = c.post('/api/cart/checkout/', {'payment_method_id': 'pm_saved'}, format='json')

    assert r.status_code == 200
    assert r.data['status'] == 'requires_action'
    assert r.data['client_secret'] == r.data['clientSecret'] == 'pi_3ds_secret'
    cart = Cart.objects.get(user=papa)
    assert cart.status == 'checkout' and cart.stripe_payment_intent_id == 'pi_3ds'
    assert not Reservation.objects.exists()


@patch('cart.views._customer_payment_method', return_value=None)
def test_saved_card_of_someone_else_is_404(_pm, services, papa):
    c = _open_cart_with_item(papa, services)
    r = c.post('/api/cart/checkout/', {'payment_method_id': 'pm_pas_a_moi'}, format='json')
    assert r.status_code == 404
    assert Cart.objects.get(user=papa).status == 'open'


@patch('cart.views._customer_payment_method', return_value=SimpleNamespace(id='pm_saved'))
def test_saved_card_declined_reopens_cart(_pm, services, papa):
    c = _open_cart_with_item(papa, services)
    error = stripe.error.CardError('Your card was declined.', None, 'card_declined', json_body={
        'error': {'code': 'card_declined', 'type': 'card_error', 'message': 'Your card was declined.'},
    })
    with patch('cart.views.stripe.PaymentIntent.create', side_effect=error):
        r = c.post('/api/cart/checkout/', {'payment_method_id': 'pm_saved'}, format='json')
    assert r.status_code == 400
    cart = Cart.objects.get(user=papa)
    assert cart.status == 'open' and cart.items.get().is_held
