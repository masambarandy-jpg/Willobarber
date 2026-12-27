"""Waitlist V2 : cap client, offre TTL, rotation, endpoints accept/decline."""
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from unittest import mock

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from core import waitlist
from core.models import (
    Barber, Barbershop, Notification, Reservation, Service, User, WaitlistEntry,
)
from core.recommendations import SALON_TZ, salon_now

pytestmark = pytest.mark.django_db


def _future(days=3):
    return (salon_now() + timedelta(days=days)).date()


@pytest.fixture(autouse=True)
def quiet_email():
    with mock.patch('core.waitlist.queue_waitlist_email'):
        yield


@pytest.fixture
def owner():
    return User.objects.create_user('owner', role='admin')


@pytest.fixture
def salon(owner):
    Barber.objects.all().delete()
    Service.objects.all().delete()
    shop = Barbershop.objects.create(name='WB', address='x', phone='0', owner=owner)
    willo = Barber.objects.create(name='Willo Diallo', role='Fondateur', status='Actif')
    return {
        'shop': shop,
        'coupe': Service.objects.create(name='Coupe', price=Decimal('25'), duration=30, barbershop=shop),
        'willo': willo,
    }


@pytest.fixture
def alice():
    return User.objects.create_user('alice', first_name='Alice', role='client')


@pytest.fixture
def bob():
    return User.objects.create_user('bob', first_name='Bob', role='client')


@pytest.fixture
def carol():
    return User.objects.create_user('carol', first_name='Carol', role='client')


@pytest.fixture
def slot(salon, owner):
    """Créneau occupé par un RDV d'un tiers (`owner` sert de propriétaire)."""
    day = _future(5)
    at = time(15, 0)
    Reservation.objects.create(
        user=owner, service=salon['coupe'], barber_fk=salon['willo'], date=day, time=at, status='confirmed',
    )
    return day, at


def _add(client, slot_, service_name='Coupe'):
    day, at = slot_
    willo = Barber.objects.get(name__istartswith='Willo ')
    return WaitlistEntry.objects.create(
        client=client, barber_fk=willo, date=day, time=at, service_name=service_name,
    )


# ─── Helpers waitlist V2 ─────────────────────────────────────────────────────

def test_rotate_to_next_sends_offer_to_first_candidate(salon, alice, bob, slot):
    a = _add(alice, slot)
    _add(bob, slot)
    winner = waitlist.rotate_to_next(salon['willo'], *slot)
    assert winner.id == a.id
    a.refresh_from_db()
    assert a.offer_sent_at is not None
    assert a.offer_expires_at > timezone.now()
    assert a.position_snapshot == 1
    assert Notification.objects.filter(user=alice, type='waitlist_available').exists()


def test_rotate_to_next_skips_when_offer_already_active(salon, alice, bob, slot):
    _add(alice, slot)
    _add(bob, slot)
    waitlist.rotate_to_next(salon['willo'], *slot)
    again = waitlist.rotate_to_next(salon['willo'], *slot)
    assert again is None  # une seule offre active à la fois


def test_expire_stale_offers_rotates_to_next(salon, alice, bob, slot):
    _add(alice, slot)
    b = _add(bob, slot)
    waitlist.rotate_to_next(salon['willo'], *slot)

    # Force l'expiration de l'offre d'Alice.
    WaitlistEntry.objects.filter(client=alice).update(offer_expires_at=timezone.now() - timedelta(seconds=1))
    rotated = waitlist.expire_stale_offers()
    assert rotated == 1
    b.refresh_from_db()
    assert b.offer_sent_at is not None
    assert b.position_snapshot == 2


def test_cancellation_signal_triggers_rotation(salon, alice, slot, owner):
    _add(alice, slot)
    day, at = slot
    reservation = Reservation.objects.get(barber_fk=salon['willo'], date=day, time=at)
    reservation.status = 'cancelled'  # libère le créneau (CANCELLED_STATUSES)
    reservation.save()
    assert waitlist.has_active_offer(alice.waitlist_entries.get())


# ─── Endpoints ───────────────────────────────────────────────────────────────

def api_for(user):
    api = APIClient()
    api.force_authenticate(user)
    return api


def test_waitlist_create_caps_at_three_active(salon, alice, owner, settings):
    settings.WAITLIST_MAX_ACTIVE_PER_USER = 3
    # 3 créneaux à venir déjà occupés par RDV, pour pouvoir s'inscrire en attente.
    for i, hhmm in enumerate(['15:00', '16:00', '17:00', '18:00']):
        h, m = map(int, hhmm.split(':'))
        Reservation.objects.create(
            user=owner, service=salon['coupe'], barber_fk=salon['willo'],
            date=_future(10 + i), time=time(h, m), status='confirmed',
        )
    api = api_for(alice)
    for i, hhmm in enumerate(['15:00', '16:00', '17:00']):
        r = api.post('/api/waitlist/', {
            'barber_id': salon['willo'].id, 'date': _future(10 + i).isoformat(), 'time': hhmm,
        }, format='json')
        assert r.status_code == 201, r.content
    r = api.post('/api/waitlist/', {
        'barber_id': salon['willo'].id, 'date': _future(13).isoformat(), 'time': '18:00',
    }, format='json')
    assert r.status_code == 429
    assert r.json()['code'] == 'too_many_active'


def test_waitlist_mine_returns_position_and_offer(salon, alice, bob, carol, slot):
    _add(alice, slot)
    b = _add(bob, slot)
    _add(carol, slot)
    waitlist.rotate_to_next(salon['willo'], *slot)

    r = api_for(bob).get('/api/waitlist/mine/')
    assert r.status_code == 200
    data = r.json()
    assert len(data) == 1
    assert data[0]['position'] == 2
    assert data[0]['total'] == 3
    assert data[0]['offer_active'] is False  # Alice tient l'offre
    assert data[0]['id'] == b.id


def test_accept_offer_creates_pending_payment_reservation(salon, alice, slot):
    entry = _add(alice, slot)
    waitlist.rotate_to_next(salon['willo'], *slot)
    # Le créneau est libéré (annulation) : on simule par cancellation directe
    # du RDV occupant.
    day, at = slot
    Reservation.objects.filter(barber_fk=salon['willo'], date=day, time=at).update(status='cancelled')

    r = api_for(alice).post(f'/api/waitlist/{entry.id}/accept-offer/')
    assert r.status_code == 201, r.content
    body = r.json()
    assert body['status'] == 'pending_payment'
    reservation = Reservation.objects.get(pk=body['reservation_id'])
    assert (reservation.user, reservation.barber, reservation.date, reservation.time) == (
        alice, 'Willo', *slot,
    )
    # L'entrée est consommée par le signal `slot_booked` (comportement V1 inchangé).
    assert not WaitlistEntry.objects.filter(pk=entry.id).exists()


def test_accept_offer_rejects_when_expired(salon, alice, slot):
    entry = _add(alice, slot)
    waitlist.rotate_to_next(salon['willo'], *slot)
    WaitlistEntry.objects.filter(pk=entry.id).update(offer_expires_at=timezone.now() - timedelta(seconds=1))

    r = api_for(alice).post(f'/api/waitlist/{entry.id}/accept-offer/')
    assert r.status_code == 410
    assert r.json()['code'] == 'offer_expired'


def test_decline_offer_rotates_to_next(salon, alice, bob, slot):
    a = _add(alice, slot)
    b = _add(bob, slot)
    waitlist.rotate_to_next(salon['willo'], *slot)

    r = api_for(alice).post(f'/api/waitlist/{a.id}/decline-offer/')
    assert r.status_code == 204
    b.refresh_from_db()
    assert b.offer_sent_at is not None


def test_delete_entry_frees_offer_to_next(salon, alice, bob, slot):
    a = _add(alice, slot)
    b = _add(bob, slot)
    waitlist.rotate_to_next(salon['willo'], *slot)

    r = api_for(alice).delete(f'/api/waitlist/{a.id}/')
    assert r.status_code == 204
    b.refresh_from_db()
    assert b.offer_sent_at is not None  # retrait d'une entrée en offre → suivant


def test_expire_pending_payments_rotates_waitlist(salon, alice, slot):
    """Intégration cron + waitlist : une offre expirée est rotée par la commande."""
    from django.core.management import call_command

    _add(alice, slot)
    waitlist.rotate_to_next(salon['willo'], *slot)
    WaitlistEntry.objects.filter(client=alice).update(offer_expires_at=timezone.now() - timedelta(seconds=1))

    with mock.patch('stripe.PaymentIntent.cancel'):
        call_command('expire_pending_payments')
    alice.refresh_from_db()
    entry = alice.waitlist_entries.get()
    # Pas de suivant → plus d'offre, notified_at reste (premier arrivé premier servi).
    assert entry.offer_expires_at is None
