"""Chantier #16 Phase 3 Commit 3 — reads qui préfèrent `barber_fk`, filtre
helper partagé, et metrics de triage V1/V2.

Couvre :
- `BarberSerializer` : réponse de `GET /api/barbers/` contient bien `id`,
  `display_order`, `is_active` (prérequis mobile pour envoyer barber_id).
- `parse_barber_filter` + `filter_by_barber_q` : priorité à l'id, fallback
  string, no-op sans paramètre, erreur sur id inconnu.
- 4 endpoints qui filtrent par barbier : `?barber_id=` et `?barber=` donnent
  le même jeu de résultats pour le même Barber.
- `metrics.record_barber_input` incrémenté sur write string ET write id,
  plus sur read id ET read string.
"""
from datetime import date, datetime, time, timedelta
from decimal import Decimal

import pytest
from rest_framework.test import APIClient

from core import metrics
from core.barbers import (
    BARBER_FILTER_UNKNOWN, BarberFilterError, filter_by_barber_q, parse_barber_filter,
)
from core.models import (
    Barber, Barbershop, BarberLeave, OpeningHours, Reservation, Service, User, WaitlistEntry,
)
from core.recommendations import SALON_TZ, salon_now
from core.serializers import ReservationSerializer

pytestmark = pytest.mark.django_db


# ─── Fixtures ────────────────────────────────────────────────────────────────

@pytest.fixture(autouse=True)
def _reset_metrics():
    metrics.reset_for_tests()
    yield
    metrics.reset_for_tests()


@pytest.fixture
def owner(db):
    return User.objects.create_user(
        username='owner', email='owner@willobarber.fr',
        password='pw-very-strong-123', role='admin',
    )


@pytest.fixture
def staff_user(db):
    return User.objects.create_user(
        username='staff', email='staff@willobarber.fr',
        password='pw-very-strong-123', role='admin',
    )


@pytest.fixture
def client_user(db):
    return User.objects.create_user(
        username='alice', email='alice@example.com',
        password='pw-very-strong-123', role='client',
        first_name='Alice', last_name='Durand',
    )


@pytest.fixture
def seeded_barbers(db):
    Barber.objects.all().delete()
    return {
        'Willo': Barber.objects.create(
            name='Willo Diallo', role='Fondateur', status='Actif',
            display_order=10, is_active=True,
        ),
        'Malik': Barber.objects.create(
            name='Malik Haddad', role='Senior', status='Actif',
            display_order=20, is_active=True,
        ),
        'Idris': Barber.objects.create(
            name='Idris Bakayoko', role='Barbier', status='Actif',
            display_order=30, is_active=True,
        ),
    }


@pytest.fixture
def salon(owner, seeded_barbers):
    Service.objects.all().delete()
    shop = Barbershop.objects.create(
        name='WilloBarber', address='Rue Auguste Van Zande 78',
        phone='+32 2 000 00 00', owner=owner,
    )
    return {
        'shop': shop,
        'coupe': Service.objects.create(
            name='Coupe', price=Decimal('25'), duration=30, barbershop=shop,
        ),
    }


@pytest.fixture
def open_week(db):
    for weekday in range(7):
        OpeningHours.objects.update_or_create(
            weekday=weekday,
            defaults={'is_closed': False, 'open_time': time(9, 0), 'close_time': time(19, 0)},
        )


def _next_weekday(weekday, weeks_ahead=1):
    today = salon_now().date()
    start = today + timedelta(days=7 * weeks_ahead)
    return start + timedelta(days=(weekday - start.weekday()) % 7)


# ─── BarberSerializer response ──────────────────────────────────────────────

def test_get_barbers_exposes_id_display_order_is_active(seeded_barbers):
    client = APIClient()
    resp = client.get('/api/barbers/')
    assert resp.status_code == 200
    # Le filtre par défaut cache les inactifs : les 3 seeded sont actifs → tous présents.
    assert len(resp.data) == 3
    sample = resp.data[0]
    for key in ('id', 'name', 'display_order', 'is_active'):
        assert key in sample, f"BarberSerializer doit exposer {key}"
    # Les champs ont bien les valeurs de la DB.
    willo = next(b for b in resp.data if b['name'].startswith('Willo'))
    assert willo['id'] == seeded_barbers['Willo'].id
    assert willo['display_order'] == 10
    assert willo['is_active'] is True


# ─── parse_barber_filter ────────────────────────────────────────────────────

def test_parse_barber_filter_prefers_id_over_string(seeded_barbers):
    malik = seeded_barbers['Malik']
    parsed = parse_barber_filter({'barber_id': str(malik.id), 'barber': 'Willo'})
    assert parsed['resolved'] == malik
    assert parsed['input_type'] == 'id'
    # Compteur read.id incrémenté.
    assert metrics.snapshot().get('read.id') == 1


def test_parse_barber_filter_falls_back_to_string(seeded_barbers):
    parsed = parse_barber_filter({'barber': 'Willo'})
    assert parsed['resolved'] == seeded_barbers['Willo']
    assert parsed['legacy_string'] == 'Willo'
    assert parsed['input_type'] == 'string'
    assert metrics.snapshot().get('read.string') == 1


def test_parse_barber_filter_unknown_id_raises(seeded_barbers):
    with pytest.raises(BarberFilterError) as exc:
        parse_barber_filter({'barber_id': '999999'})
    assert exc.value.field == 'barber_id'
    assert exc.value.code == BARBER_FILTER_UNKNOWN


def test_parse_barber_filter_noop_when_absent(seeded_barbers):
    parsed = parse_barber_filter({})
    assert parsed['resolved'] is None
    assert parsed['legacy_string'] is None
    # Aucun compteur read.* ne doit avoir bougé sur une query vide.
    assert 'read.id' not in metrics.snapshot()
    assert 'read.string' not in metrics.snapshot()


def test_filter_by_barber_q_matches_fk_rows(seeded_barbers, salon, client_user):
    willo = seeded_barbers['Willo']
    malik = seeded_barbers['Malik']
    r_willo = Reservation.objects.create(
        user=client_user, service=salon['coupe'],
        date=date(2027, 5, 1), time=time(10, 0),
        status='pending', barber='Willo', barber_fk=willo,
    )
    Reservation.objects.create(
        user=client_user, service=salon['coupe'],
        date=date(2027, 5, 1), time=time(11, 0),
        status='pending', barber='Malik', barber_fk=malik,
    )
    q = filter_by_barber_q(willo, 'Willo')
    assert list(Reservation.objects.filter(q)) == [r_willo]


def test_filter_by_barber_q_falls_back_on_null_fk(seeded_barbers, salon, client_user):
    """Backfill Commit 1 a tout peuplé, mais si une ligne historique est passée
    entre les gouttes, elle doit encore sortir sur la string seule."""
    willo = seeded_barbers['Willo']
    r_legacy = Reservation.objects.create(
        user=client_user, service=salon['coupe'],
        date=date(2027, 5, 1), time=time(10, 0),
        status='pending', barber='Willo',
    )
    # barber_fk mis à NULL manuellement pour simuler une ligne d'avant Commit 1.
    Reservation.objects.filter(pk=r_legacy.pk).update(barber_fk=None)
    q = filter_by_barber_q(willo, 'Willo')
    assert r_legacy in Reservation.objects.filter(q)


# ─── Metrics instrumentation (write path) ────────────────────────────────────

def _make_request_context(user):
    class DummyRequest:
        def __init__(self, u):
            self.user = u
    return {'request': DummyRequest(user)}


def test_metrics_incremented_on_write_string(seeded_barbers, salon, client_user):
    serializer = ReservationSerializer(
        data={
            'service': salon['coupe'].id, 'barber': 'Willo',
            'date': '2027-05-01', 'time': '10:00',
        },
        context=_make_request_context(client_user),
    )
    assert serializer.is_valid(), serializer.errors
    serializer.save(user=client_user)
    assert metrics.snapshot().get('write.string') == 1


def test_metrics_incremented_on_write_id(seeded_barbers, salon, client_user):
    malik = seeded_barbers['Malik']
    serializer = ReservationSerializer(
        data={
            'service': salon['coupe'].id, 'barber_id': malik.id,
            'date': '2027-05-01', 'time': '11:00',
        },
        context=_make_request_context(client_user),
    )
    assert serializer.is_valid(), serializer.errors
    serializer.save(user=client_user)
    assert metrics.snapshot().get('write.id') == 1


# ─── Endpoints : filtre par id vs par string → même résultat ────────────────

def test_available_slots_same_result_with_id_or_string(
    seeded_barbers, salon, client_user, open_week,
):
    """`GET /slots/available/` doit renvoyer la même chose pour `?barber=Willo`
    et `?barber_id=<Willo.id>`."""
    willo = seeded_barbers['Willo']
    day = _next_weekday(1)  # mardi
    # On réserve 10:00 pour Willo pour se donner un slot pris à comparer.
    Reservation.objects.create(
        user=client_user, service=salon['coupe'], date=day, time=time(10, 0),
        status='pending', barber='Willo', barber_fk=willo,
    )
    client = APIClient()
    date_str = day.isoformat()
    by_string = client.get(f'/api/slots/available/?date={date_str}&barber=Willo')
    by_id = client.get(f'/api/slots/available/?date={date_str}&barber_id={willo.id}')
    assert by_string.status_code == 200
    assert by_id.status_code == 200
    # Même grille, mêmes slots « is_booked ».
    booked_string = {s['start_time'] for s in by_string.data['slots'] if s['is_booked']}
    booked_id = {s['start_time'] for s in by_id.data['slots'] if s['is_booked']}
    assert booked_string == booked_id
    assert '10:00' in booked_id


def test_available_slots_rejects_unknown_barber_id(seeded_barbers, salon, open_week):
    client = APIClient()
    day = _next_weekday(1).isoformat()
    resp = client.get(f'/api/slots/available/?date={day}&barber_id=999999')
    assert resp.status_code == 400
    assert resp.data.get('code') == BARBER_FILTER_UNKNOWN


def test_reservations_list_filter_by_barber_id_matches_string(
    seeded_barbers, salon, staff_user, client_user,
):
    willo = seeded_barbers['Willo']
    malik = seeded_barbers['Malik']
    r_willo = Reservation.objects.create(
        user=client_user, service=salon['coupe'], date=date(2027, 5, 1), time=time(10, 0),
        status='pending', barber='Willo', barber_fk=willo,
    )
    Reservation.objects.create(
        user=client_user, service=salon['coupe'], date=date(2027, 5, 1), time=time(11, 0),
        status='pending', barber='Malik', barber_fk=malik,
    )
    client = APIClient()
    client.force_authenticate(user=staff_user)
    by_string = client.get('/api/reservations/?barber=Willo')
    by_id = client.get(f'/api/reservations/?barber_id={willo.id}')
    assert by_string.status_code == 200
    assert by_id.status_code == 200
    ids_s = {r['id'] for r in by_string.data}
    ids_i = {r['id'] for r in by_id.data}
    assert ids_s == ids_i == {r_willo.id}


def test_barber_leaves_list_filter_by_barber_id_matches_string(seeded_barbers):
    willo = seeded_barbers['Willo']
    malik = seeded_barbers['Malik']
    l_willo = BarberLeave.objects.create(
        barber='Willo', barber_fk=willo,
        start_date=date(2027, 7, 1), end_date=date(2027, 7, 3), reason='Congé',
    )
    BarberLeave.objects.create(
        barber='Malik', barber_fk=malik,
        start_date=date(2027, 7, 1), end_date=date(2027, 7, 3), reason='Congé',
    )
    client = APIClient()
    by_string = client.get('/api/barber-leaves/?barber=Willo')
    by_id = client.get(f'/api/barber-leaves/?barber_id={willo.id}')
    assert by_string.status_code == 200
    assert by_id.status_code == 200
    ids_s = {l['id'] for l in by_string.data}
    ids_i = {l['id'] for l in by_id.data}
    assert ids_s == ids_i == {l_willo.id}


def test_waitlist_for_slot_filter_by_barber_id_matches_string(
    seeded_barbers, salon, staff_user, client_user,
):
    willo = seeded_barbers['Willo']
    malik = seeded_barbers['Malik']
    day = date(2027, 8, 10)
    w_willo = WaitlistEntry.objects.create(
        client=client_user, barber='Willo', barber_fk=willo,
        date=day, time=time(10, 0),
    )
    WaitlistEntry.objects.create(
        client=client_user, barber='Malik', barber_fk=malik,
        date=day, time=time(10, 0),
    )
    client = APIClient()
    client.force_authenticate(user=staff_user)
    date_str = day.isoformat()
    by_string = client.get(f'/api/waitlist/for-slot/?date={date_str}&barber=Willo')
    by_id = client.get(f'/api/waitlist/for-slot/?date={date_str}&barber_id={willo.id}')
    assert by_string.status_code == 200
    assert by_id.status_code == 200
    ids_s = {e['id'] for e in by_string.data['entries']}
    ids_i = {e['id'] for e in by_id.data['entries']}
    assert ids_s == ids_i == {w_willo.id}


def test_nearest_slots_accepts_barber_id(
    seeded_barbers, salon, client_user, open_week,
):
    """`GET /api/reservations/nearest-slots/?barber_id=` est accepté et renvoie
    au moins un créneau pour Willo (actif dans salon)."""
    willo = seeded_barbers['Willo']
    day = _next_weekday(1)
    client = APIClient()
    client.force_authenticate(user=client_user)
    resp = client.get(
        f'/api/reservations/nearest-slots/?service_id={salon["coupe"].id}'
        f'&datetime={day.isoformat()} 10:00&barber_id={willo.id}&count=3'
    )
    assert resp.status_code == 200, resp.data
    # Les slots renvoyés sont tous sur Willo, puisque le filtre id résout vers lui.
    for slot in resp.data['slots']:
        assert slot['barber'] == 'Willo'
