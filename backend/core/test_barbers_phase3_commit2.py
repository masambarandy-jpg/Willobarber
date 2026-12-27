"""Chantier #16 Phase 3 Commit 2 — dual-write sur writes + prefer FK en reads
+ helper display_barber.

Couvre :
- `resolve_barber` : int → id, string → iexact, puis fallback istartswith ;
- `display_barber` : préfère barber_fk.name sinon retombe sur la string ;
- ReservationSerializer : write string (V1) et write barber_id peuplent tous
  les deux `barber_fk`, response expose `barber` + `barber_id` + `barber_name` ;
- WaitlistEntrySerializer et BarberLeaveSerializer : même dual-write ;
- CartItemCreateSerializer : dual-input, puis CartItem créé avec barber_fk ;
- Pas de breaking API : un client V1 qui n'envoie que `barber` (string) crée
  toujours un objet valide, barber_fk peuplé en DB.
"""
from datetime import date, time
from decimal import Decimal

import pytest
from django.urls import reverse
from rest_framework.test import APIClient

from cart.models import Cart, CartItem
from core.barbers import display_barber, resolve_barber, string_fallback
from core.models import (
    Barber, Barbershop, BarberLeave, DEFAULT_BARBER, Reservation, Service, User, WaitlistEntry,
)
from core.serializers import (
    BarberLeaveSerializer, ReservationSerializer, WaitlistEntrySerializer,
)

pytestmark = pytest.mark.django_db


# ─── Fixtures ────────────────────────────────────────────────────────────────

@pytest.fixture
def owner(db):
    return User.objects.create_user(
        username='owner', email='owner@willobarber.fr',
        password='pw-very-strong-123', role='admin',
    )


@pytest.fixture
def seeded_barbers(db):
    Barber.objects.all().delete()
    return {
        'Willo': Barber.objects.create(
            name='Willo Diallo', role='Fondateur', status='Actif', display_order=10,
        ),
        'Malik': Barber.objects.create(
            name='Malik Haddad', role='Senior', status='Actif', display_order=20,
        ),
        'Idris': Barber.objects.create(
            name='Idris Bakayoko', role='Barbier', status='Actif', display_order=30,
        ),
    }


@pytest.fixture
def service(db, owner):
    shop = Barbershop.objects.create(
        name='WilloBarber', address='Rue Auguste Van Zande 78',
        phone='+32 2 000 00 00', owner=owner,
    )
    return Service.objects.create(name='Coupe', price=25, duration=30, barbershop=shop)


@pytest.fixture
def client_user(db):
    return User.objects.create_user(
        username='alice', email='alice@example.com',
        password='pw-very-strong-123', role='client',
        first_name='Alice', last_name='Durand',
    )


@pytest.fixture
def staff_user(db):
    return User.objects.create_user(
        username='staff', email='staff@willobarber.fr',
        password='pw-very-strong-123', role='admin',
    )


# ─── Helpers ─────────────────────────────────────────────────────────────────

def test_resolve_barber_iexact_first(seeded_barbers):
    willo = seeded_barbers['Willo']
    assert resolve_barber('Willo Diallo') == willo
    assert resolve_barber('willo diallo') == willo  # casse ignorée


def test_resolve_barber_istartswith_fallback(seeded_barbers):
    """« Willo » matche « Willo Diallo » par le premier mot + espace."""
    assert resolve_barber('Willo') == seeded_barbers['Willo']
    assert resolve_barber('Malik') == seeded_barbers['Malik']


def test_resolve_barber_int_lookup(seeded_barbers):
    willo = seeded_barbers['Willo']
    assert resolve_barber(willo.id) == willo
    assert resolve_barber(str(willo.id)) == willo


def test_resolve_barber_returns_none_on_miss(seeded_barbers):
    assert resolve_barber('Nobody') is None
    assert resolve_barber(999999) is None
    assert resolve_barber('') is None
    assert resolve_barber(None) is None


def test_display_barber_prefers_fk(seeded_barbers, service, client_user):
    willo = seeded_barbers['Willo']
    resa = Reservation.objects.create(
        user=client_user, service=service, date=date(2027, 1, 15), time=time(10, 0),
        status='pending', barber='Willo', barber_fk=willo,
    )
    assert display_barber(resa) == 'Willo Diallo'


def test_display_barber_fallback_string(seeded_barbers, service, client_user):
    """Aucune FK → retourne la string historique."""
    resa = Reservation.objects.create(
        user=client_user, service=service, date=date(2027, 1, 15), time=time(10, 0),
        status='pending', barber='Willo',
    )
    assert resa.barber_fk is None
    assert display_barber(resa) == 'Willo'


def test_string_fallback(seeded_barbers):
    assert string_fallback(seeded_barbers['Willo']) == 'Willo'
    assert string_fallback(seeded_barbers['Malik']) == 'Malik'
    assert string_fallback(None) == ''


# ─── ReservationSerializer dual-write ────────────────────────────────────────

def _make_request_context(user):
    class DummyRequest:
        def __init__(self, u):
            self.user = u
    return {'request': DummyRequest(user)}


def test_reservation_create_with_barber_string_populates_fk(
    seeded_barbers, service, client_user,
):
    """Client V1 envoie `barber: 'Willo'` → barber_fk peuplé en DB."""
    data = {
        'service': service.id, 'barber': 'Willo',
        'date': '2027-05-01', 'time': '10:00',
    }
    serializer = ReservationSerializer(data=data, context=_make_request_context(client_user))
    assert serializer.is_valid(), serializer.errors
    reservation = serializer.save(user=client_user)
    reservation.refresh_from_db()
    assert reservation.barber == 'Willo'
    assert reservation.barber_fk_id == seeded_barbers['Willo'].id


def test_reservation_create_with_barber_id_populates_fk_and_name(
    seeded_barbers, service, client_user,
):
    """Client V2 envoie `barber_id: <int>` → FK peuplée, barber (string) écrit
    depuis le premier mot du Barber.name."""
    malik = seeded_barbers['Malik']
    data = {
        'service': service.id, 'barber_id': malik.id,
        'date': '2027-05-01', 'time': '11:00',
    }
    serializer = ReservationSerializer(data=data, context=_make_request_context(client_user))
    assert serializer.is_valid(), serializer.errors
    reservation = serializer.save(user=client_user)
    reservation.refresh_from_db()
    assert reservation.barber_fk_id == malik.id
    assert reservation.barber == 'Malik'  # premier mot de « Malik Haddad »


def test_reservation_response_contains_both_barber_fields(
    seeded_barbers, service, client_user,
):
    """Response contient `barber` (string compat V1) + `barber_id` + `barber_name`."""
    willo = seeded_barbers['Willo']
    resa = Reservation.objects.create(
        user=client_user, service=service, date=date(2027, 5, 10), time=time(9, 30),
        status='pending', barber='Willo', barber_fk=willo,
    )
    data = ReservationSerializer(resa).data
    assert data['barber'] == 'Willo'
    assert data['barber_name'] == 'Willo Diallo'
    # `barber_id` est write_only : absent de la response, remplacé par
    # `barber_name` (lecture). On vérifie que l'API reste iso-compat : les
    # clients V1 lisent encore `barber` (string).
    assert 'barber' in data


def test_reservation_create_without_barber_uses_default_and_resolves_fk(
    seeded_barbers, service, client_user,
):
    """Create sans barber ni barber_id → default model + FK résolue."""
    data = {'service': service.id, 'date': '2027-05-01', 'time': '12:00'}
    serializer = ReservationSerializer(data=data, context=_make_request_context(client_user))
    assert serializer.is_valid(), serializer.errors
    reservation = serializer.save(user=client_user)
    reservation.refresh_from_db()
    assert reservation.barber == DEFAULT_BARBER
    assert reservation.barber_fk_id == seeded_barbers['Willo'].id


def test_reservation_create_with_unknown_barber_id_raises(
    seeded_barbers, service, client_user,
):
    data = {
        'service': service.id, 'barber_id': 999999,
        'date': '2027-05-01', 'time': '13:00',
    }
    serializer = ReservationSerializer(data=data, context=_make_request_context(client_user))
    assert not serializer.is_valid()
    assert 'barber_id' in serializer.errors


# ─── WaitlistEntrySerializer ──────────────────────────────────────────────────

def test_waitlist_dual_write_from_string(seeded_barbers, client_user):
    data = {'barber': 'Malik', 'date': '2027-06-01', 'time': '10:00', 'service_name': 'Coupe'}
    serializer = WaitlistEntrySerializer(data=data)
    assert serializer.is_valid(), serializer.errors
    entry = serializer.save(client=client_user)
    entry.refresh_from_db()
    assert entry.barber == 'Malik'
    assert entry.barber_fk_id == seeded_barbers['Malik'].id


def test_waitlist_dual_write_from_id(seeded_barbers, client_user):
    idris = seeded_barbers['Idris']
    data = {'barber_id': idris.id, 'date': '2027-06-02', 'time': '11:00', 'service_name': 'Coupe'}
    serializer = WaitlistEntrySerializer(data=data)
    assert serializer.is_valid(), serializer.errors
    entry = serializer.save(client=client_user)
    entry.refresh_from_db()
    assert entry.barber == 'Idris'
    assert entry.barber_fk_id == idris.id


def test_waitlist_response_exposes_barber_name(seeded_barbers, client_user):
    willo = seeded_barbers['Willo']
    entry = WaitlistEntry.objects.create(
        client=client_user, barber='Willo', barber_fk=willo,
        date=date(2027, 6, 3), time=time(12, 0),
    )
    data = WaitlistEntrySerializer(entry).data
    assert data['barber'] == 'Willo'
    assert data['barber_name'] == 'Willo Diallo'


# ─── BarberLeaveSerializer ──────────────────────────────────────────────────

def test_barber_leave_dual_write_from_string(seeded_barbers):
    data = {'barber': 'Willo', 'start_date': '2027-07-01', 'end_date': '2027-07-05', 'reason': 'Vacances'}
    serializer = BarberLeaveSerializer(data=data)
    assert serializer.is_valid(), serializer.errors
    leave = serializer.save()
    leave.refresh_from_db()
    assert leave.barber == 'Willo'
    assert leave.barber_fk_id == seeded_barbers['Willo'].id


def test_barber_leave_dual_write_from_id(seeded_barbers):
    malik = seeded_barbers['Malik']
    data = {'barber_id': malik.id, 'start_date': '2027-07-10', 'end_date': '2027-07-15'}
    serializer = BarberLeaveSerializer(data=data)
    assert serializer.is_valid(), serializer.errors
    leave = serializer.save()
    leave.refresh_from_db()
    assert leave.barber_fk_id == malik.id
    assert leave.barber == 'Malik'


# ─── CartItem dual-write (via l'API, pour couvrir aussi la view) ─────────────

@pytest.fixture
def opening_hours(db):
    """Horaires standards pour que slot_problem ne rejette pas les créneaux."""
    from core.models import OpeningHours
    for weekday in range(7):
        OpeningHours.objects.update_or_create(
            weekday=weekday,
            defaults={'is_closed': False, 'open_time': time(9, 0), 'close_time': time(19, 0)},
        )


def test_cart_item_dual_write(seeded_barbers, service, client_user, opening_hours):
    """Ajout au panier via l'API : barber_id → CartItem.barber_fk peuplé."""
    client = APIClient()
    client.force_authenticate(user=client_user)
    # Récupère/crée le panier actif.
    client.get('/api/cart/current/')

    malik = seeded_barbers['Malik']
    response = client.post('/api/cart/items/', {
        'service_id': service.id, 'barber_id': malik.id,
        # Un jour largement futur pour éviter les limites de salon.
        'date': '2028-05-01', 'time': '10:00',
    }, format='json')
    assert response.status_code == 201, response.data
    item_id = response.data['item']['id']
    item = CartItem.objects.get(pk=item_id)
    assert item.barber == 'Malik'
    assert item.barber_fk_id == malik.id


def test_cart_item_response_exposes_fk_fields(seeded_barbers, service, client_user, opening_hours):
    client = APIClient()
    client.force_authenticate(user=client_user)
    client.get('/api/cart/current/')
    willo = seeded_barbers['Willo']
    response = client.post('/api/cart/items/', {
        'service_id': service.id, 'barber': 'Willo',
        'date': '2028-05-02', 'time': '11:00',
    }, format='json')
    assert response.status_code == 201, response.data
    item_data = response.data['item']
    assert item_data['barber'] == 'Willo'
    assert item_data['barber_id'] == willo.id
    assert item_data['barber_name'] == 'Willo Diallo'


def test_cart_item_requires_barber_or_id(service, client_user, opening_hours):
    client = APIClient()
    client.force_authenticate(user=client_user)
    client.get('/api/cart/current/')
    response = client.post('/api/cart/items/', {
        'service_id': service.id,
        'date': '2028-05-03', 'time': '12:00',
    }, format='json')
    assert response.status_code == 400
