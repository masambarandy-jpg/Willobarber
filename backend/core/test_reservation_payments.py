"""confirm_reservation_payment : webhook `payment_intent.succeeded` qui bascule
pending_payment → pending pour une réservation (et son groupe d'enfants)."""
from datetime import date, time
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from core.models import Barbershop, Reservation, Service, User
from core.reservation_payments import confirm_reservation_payment

pytestmark = pytest.mark.django_db


def _intent(reservation_id, amount_cents=500):
    return SimpleNamespace(
        id='pi_test_123',
        amount_received=amount_cents,
        metadata=SimpleNamespace(to_dict=lambda: {'reservation_id': str(reservation_id)}),
    )


@pytest.fixture
def salon():
    owner = User.objects.create_user('owner', role='admin')
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=owner)
    service = Service.objects.create(name='Coupe enfant', price=15, duration=30, barbershop=shop, category='enfant')
    client = User.objects.create_user('randy', role='client')
    return SimpleNamespace(owner=owner, service=service, client=client)


def _book(salon, hhmm, status='pending_payment', parent=None):
    return Reservation.objects.create(
        user=salon.client, service=salon.service, barber='Willo',
        date=date(2027, 1, 15), time=time.fromisoformat(hhmm), status=status, parent_reservation=parent,
    )


def test_payment_confirms_the_whole_child_group(salon):
    parent = _book(salon, '15:00')
    kid2 = _book(salon, '15:30', parent=parent)
    kid3 = _book(salon, '16:00', parent=parent)

    confirmed = confirm_reservation_payment(_intent(parent.id))

    assert confirmed.id == parent.id
    for resa in (parent, kid2, kid3):
        resa.refresh_from_db()
        assert resa.status == 'pending'

    salon.client.refresh_from_db()
    # 3 coupes enfants : 10 points chacune (CHILD_CUT_POINTS).
    assert salon.client.loyalty_points == 30


def test_payment_ignores_already_cancelled_siblings(salon):
    parent = _book(salon, '15:00')
    cancelled = _book(salon, '15:30', status='cancelled_client', parent=parent)

    confirm_reservation_payment(_intent(parent.id))

    cancelled.refresh_from_db()
    assert cancelled.status == 'cancelled_client'  # pas touché


@patch('core.reservation_payments.stripe.Refund.create')
def test_payment_refunds_when_parent_no_longer_pending(refund, salon):
    expired = _book(salon, '15:00', status='cancelled_client')

    assert confirm_reservation_payment(_intent(expired.id)) is None
    assert refund.call_args.kwargs['payment_intent'] == 'pi_test_123'
