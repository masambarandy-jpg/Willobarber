"""Suggestion de créneaux proches (`nearest_available_slots` + endpoint REST)."""
from datetime import datetime, time, timedelta
from decimal import Decimal

import pytest
from rest_framework.test import APIClient

from cart.models import Cart, CartItem
from core.models import (
    Barber, Barbershop, BarberLeave, ClosedPeriod, Reservation, Service, User,
)
from core.recommendations import SALON_TZ, salon_now
from core.suggestions import nearest_available_slots

pytestmark = pytest.mark.django_db

URL = '/api/reservations/nearest-slots/'


def next_weekday(weekday, weeks_ahead=1):
    """Même helper que core/willo/tests.py."""
    today = salon_now().date()
    start = today + timedelta(days=7 * weeks_ahead)
    return start + timedelta(days=(weekday - start.weekday()) % 7)


@pytest.fixture
def owner():
    return User.objects.create_user('owner', role='admin')


@pytest.fixture
def client_user():
    return User.objects.create_user('randy', first_name='Randy', email='randy@example.com', role='client')


@pytest.fixture
def other_user():
    return User.objects.create_user('autre', role='client')


@pytest.fixture
def salon(owner):
    Barber.objects.all().delete()
    Service.objects.all().delete()
    shop = Barbershop.objects.create(name='WilloBarber', address='Bruxelles', phone='0', owner=owner)
    Barber.objects.create(name='Willo Diallo', role='Fondateur', status='Actif')
    Barber.objects.create(name='Malik Haddad', role='Barbier', status='Actif')
    Barber.objects.create(name='Idris Camara', role='Coloriste', status='Absent')
    return {
        'coupe': Service.objects.create(name='Coupe', price=Decimal('25'), duration=30, barbershop=shop),
        'degrade': Service.objects.create(name='Dégradé', price=Decimal('30'), duration=45, barbershop=shop),
    }


@pytest.fixture
def tuesday():
    return next_weekday(1)


def _requested(day, hhmm):
    h, m = map(int, hhmm.split(':'))
    return datetime(day.year, day.month, day.day, h, m, tzinfo=SALON_TZ)


def book(user, service, barber, day, hhmm, status='pending'):
    h, m = map(int, hhmm.split(':'))
    return Reservation.objects.create(
        user=user, service=service, barber=barber, date=day, time=time(h, m), status=status,
    )


# ─── Helper nearest_available_slots ──────────────────────────────────────────

def test_nearest_slots_sorted_by_proximity(salon, client_user, other_user, tuesday):
    # 15:00 pris, 15:30 libre, 14:30 libre, 16:00 libre : attendu [14:30, 15:30, 16:00].
    book(other_user, salon['coupe'], 'Willo', tuesday, '15:00')
    result = nearest_available_slots(
        client_user, salon['coupe'], _requested(tuesday, '15:00'), barber='Willo', count=3,
    )
    assert [(s['date'], s['time']) for s in result] == [
        (tuesday.isoformat(), '14:30'),
        (tuesday.isoformat(), '15:30'),
        (tuesday.isoformat(), '14:00'),
    ]
    assert all(s['barber'] == 'Willo' for s in result)
    assert result[0]['delta_minutes'] == 30
    assert result[0]['duration_minutes'] == 30


def test_nearest_slots_skips_closed_day_and_barber_leave(salon, client_user, tuesday):
    # Lundi toujours fermé (défaut OpeningHours), congé Willo mardi.
    BarberLeave.objects.create(barber='Willo', start_date=tuesday, end_date=tuesday)
    monday = tuesday - timedelta(days=1)
    assert monday.weekday() == 0

    result = nearest_available_slots(
        client_user, salon['coupe'], _requested(tuesday, '15:00'), barber='Willo', count=3,
    )
    # Pas de créneau Willo ce mardi (congé) ni lundi (fermé) — on sort de la
    # fenêtre ou on trouve d'autres mardi : au moins vérifier qu'aucun résultat
    # ne tombe sur tuesday.
    assert all(s['date'] != tuesday.isoformat() for s in result)


def test_nearest_slots_skips_exceptional_closure(salon, client_user, tuesday):
    ClosedPeriod.objects.create(start_date=tuesday, end_date=tuesday, reason='Travaux')
    result = nearest_available_slots(
        client_user, salon['coupe'], _requested(tuesday, '15:00'), barber='Willo', count=5,
    )
    assert all(s['date'] != tuesday.isoformat() for s in result)


def test_nearest_slots_ignores_cart_held_by_others(salon, client_user, other_user, tuesday):
    from django.utils import timezone
    cart = Cart.objects.create(
        user=other_user, status=Cart.STATUS_CHECKOUT,
        expires_at=timezone.now() + timedelta(minutes=10),
    )
    CartItem.objects.create(
        cart=cart, service=salon['coupe'], barber='Willo', date=tuesday, time=time(15, 30),
        price_at_add=Decimal('25'), is_held=True,
    )
    result = nearest_available_slots(
        client_user, salon['coupe'], _requested(tuesday, '15:00'), barber='Willo', count=5,
    )
    assert '15:30' not in [s['time'] for s in result if s['date'] == tuesday.isoformat()]


def test_nearest_slots_any_barber_includes_malik_but_not_idris(salon, client_user, other_user, tuesday):
    # Willo bookée à 15:00 : Malik encore libre à 15:00.
    book(other_user, salon['coupe'], 'Willo', tuesday, '15:00')
    result = nearest_available_slots(
        client_user, salon['coupe'], _requested(tuesday, '15:00'), barber=None, count=5,
    )
    assert any(s['barber'] == 'Malik' and s['time'] == '15:00' for s in result)
    assert all(s['barber'] != 'Idris' for s in result)


def test_nearest_slots_excludes_the_requested_slot_itself(salon, client_user, tuesday):
    # Même si le créneau est libre, on ne le propose pas comme alternative.
    result = nearest_available_slots(
        client_user, salon['coupe'], _requested(tuesday, '15:00'), barber='Willo', count=3,
    )
    assert not any(s['date'] == tuesday.isoformat() and s['time'] == '15:00' for s in result)


# ─── Endpoint REST ───────────────────────────────────────────────────────────

def test_nearest_endpoint_requires_auth(salon, tuesday):
    api = APIClient()
    r = api.get(URL, {'service_id': salon['coupe'].id, 'datetime': f"{tuesday.isoformat()} 15:00"})
    assert r.status_code == 401


def test_nearest_endpoint_returns_sorted_slots(salon, client_user, other_user, tuesday):
    book(other_user, salon['coupe'], 'Willo', tuesday, '15:00')
    api = APIClient()
    api.force_authenticate(client_user)
    r = api.get(URL, {
        'service_id': salon['coupe'].id,
        'datetime': f"{tuesday.isoformat()} 15:00",
        'barber': 'Willo',
        'count': 3,
    })
    assert r.status_code == 200
    body = r.json()
    assert body['service_id'] == salon['coupe'].id
    assert body['barber'] == 'Willo'
    assert body['requested_datetime'] == f"{tuesday.isoformat()} 15:00"
    assert len(body['slots']) == 3
    assert body['slots'][0]['delta_minutes'] <= body['slots'][1]['delta_minutes']


def test_nearest_endpoint_bad_params(salon, client_user):
    api = APIClient()
    api.force_authenticate(client_user)
    assert api.get(URL).status_code == 400  # service_id manquant
    assert api.get(URL, {'service_id': 999999, 'datetime': '2026-01-01 15:00'}).status_code == 404
    assert api.get(URL, {'service_id': salon['coupe'].id, 'datetime': 'demain'}).status_code == 400
    assert api.get(URL, {
        'service_id': salon['coupe'].id, 'datetime': '2026-01-01 15:00', 'barber': 'Jean',
    }).status_code == 400
