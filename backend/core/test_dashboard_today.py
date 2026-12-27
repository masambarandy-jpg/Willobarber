"""Dashboard « Clients du jour » et lifecycle start/complete."""
from datetime import datetime, time, timedelta
from types import SimpleNamespace
from unittest import mock
from zoneinfo import ZoneInfo

import pytest
from django.utils import timezone
from freezegun import freeze_time
from rest_framework.test import APIClient

from core.dashboard_today import derive_lifecycle_status
from core.models import Barber, Barbershop, Reservation, Service, User
from core.recommendations import SALON_TZ

pytestmark = pytest.mark.django_db


def _auth(user):
    c = APIClient()
    c.force_authenticate(user=user)
    return c


@pytest.fixture
def salon():
    owner = User.objects.create_user('owner', role='admin')
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=owner)
    service = Service.objects.create(name='Coupe', price=25, duration=30, barbershop=shop)
    barber = User.objects.create_user('malik', role='barber', first_name='Malik')
    client = User.objects.create_user('randy', role='client', first_name='Randy', email='r@x')
    # Chantier #16 Phase 3 Commit 4 : les Reservation ont besoin d'un Barber en FK.
    malik_fk, _ = Barber.objects.get_or_create(
        name='Malik Haddad',
        defaults={'role': 'Senior', 'status': 'Actif', 'is_active': True, 'display_order': 20},
    )
    willo_fk, _ = Barber.objects.get_or_create(
        name='Willo Diallo',
        defaults={'role': 'Fondateur', 'status': 'Actif', 'is_active': True, 'display_order': 10},
    )
    yassine_fk, _ = Barber.objects.get_or_create(
        name='Yassine Khalil',
        defaults={'role': 'Barbier', 'status': 'Actif', 'is_active': True, 'display_order': 40},
    )
    return SimpleNamespace(
        service=service, barber=barber, client=client, owner=owner,
        barbers_fk={'Malik': malik_fk, 'Willo': willo_fk, 'Yassine': yassine_fk},
    )


def _today_salon():
    return timezone.now().astimezone(SALON_TZ).date()


def _make(salon, **kwargs):
    # Résout l'éventuel prénom `barber` kwarg en FK pour la compat du helper.
    barber_name = kwargs.pop('barber', 'Malik')
    defaults = dict(user=salon.client, service=salon.service, date=_today_salon(),
                    time=time(15, 0), status='confirmed',
                    barber_fk=salon.barbers_fk[barber_name])
    defaults.update(kwargs)
    return Reservation.objects.create(**defaults)


def test_derive_lifecycle_status_completed_wins_over_started(salon):
    r = _make(salon, started_at=timezone.now(), completed_at=timezone.now())
    assert derive_lifecycle_status(r) == 'termine'


def test_derive_lifecycle_status_started_wins_over_checked_in(salon):
    r = _make(salon, checked_in=True, started_at=timezone.now())
    assert derive_lifecycle_status(r) == 'en_service'


def test_derive_lifecycle_status_checked_in(salon):
    r = _make(salon, checked_in=True)
    assert derive_lifecycle_status(r) == 'en_salle'


def test_derive_lifecycle_status_late_only_pending(salon):
    """Un RDV pending, 16 min après son heure, sans check-in → en_retard.
    Un RDV confirmed dans les mêmes conditions reste `attendu` (prépayé)."""
    salon_tz = ZoneInfo('Europe/Brussels')
    with freeze_time(datetime(2026, 12, 23, 14, 0, tzinfo=salon_tz)):
        # RDV à 13h43 → 17 min de retard.
        r_pending = _make(salon, status='pending', time=time(13, 43))
        r_confirmed = _make(salon, status='confirmed', time=time(13, 43),
                            barber='Willo')  # autre barbier → pas de collision unique
        assert derive_lifecycle_status(r_pending) == 'en_retard'
        assert derive_lifecycle_status(r_confirmed) == 'attendu'


def test_derive_lifecycle_status_attendu_before_slot(salon):
    salon_tz = ZoneInfo('Europe/Brussels')
    with freeze_time(datetime(2026, 12, 23, 10, 0, tzinfo=salon_tz)):
        r = _make(salon, status='pending', time=time(15, 0))
        assert derive_lifecycle_status(r) == 'attendu'


def test_clients_du_jour_returns_today_sorted_with_statuses(salon):
    r1 = _make(salon, time=time(10, 0))
    r2 = _make(salon, time=time(14, 0), checked_in=True, barber='Willo')
    # Pas aujourd'hui → exclu.
    _make(salon, time=time(10, 0), date=_today_salon() + timedelta(days=1), barber='Yassine')
    # Annulé → exclu.
    _make(salon, time=time(9, 0), status='cancelled_client', barber='Yassine')

    res = _auth(salon.barber).get('/api/dashboard/clients-du-jour/')
    assert res.status_code == 200, res.content
    data = res.json()
    assert data['count'] == 2
    ids = [r['reservation_id'] for r in data['reservations']]
    assert ids == [r1.id, r2.id]
    statuses = [r['lifecycle_status'] for r in data['reservations']]
    assert 'en_salle' in statuses


def test_clients_du_jour_requires_barber_or_admin(salon):
    res = _auth(salon.client).get('/api/dashboard/clients-du-jour/')
    assert res.status_code == 403


def test_start_reservation_sets_started_at(salon):
    r = _make(salon)
    res = _auth(salon.barber).post(f'/api/reservations/{r.id}/start/')
    assert res.status_code == 200, res.content
    r.refresh_from_db()
    assert r.started_at is not None
    assert res.json()['lifecycle_status'] == 'en_service'


def test_start_reservation_idempotent(salon):
    r = _make(salon)
    api = _auth(salon.barber)
    first = api.post(f'/api/reservations/{r.id}/start/').json()
    second = api.post(f'/api/reservations/{r.id}/start/').json()
    # started_at inchangé au second appel.
    assert first['started_at'] == second['started_at']


def test_complete_reservation_sets_completed_and_checked_in(salon):
    r = _make(salon)
    res = _auth(salon.barber).post(f'/api/reservations/{r.id}/complete/')
    assert res.status_code == 200, res.content
    r.refresh_from_db()
    assert r.completed_at is not None
    assert r.checked_in is True
    assert res.json()['lifecycle_status'] == 'termine'


def test_complete_reservation_is_idempotent(salon):
    r = _make(salon)
    api = _auth(salon.barber)
    first = api.post(f'/api/reservations/{r.id}/complete/').json()
    second = api.post(f'/api/reservations/{r.id}/complete/').json()
    assert first['completed_at'] == second['completed_at']
    assert second['already_completed'] is True


def test_complete_refuses_cancelled_reservation(salon):
    r = _make(salon, status='cancelled_client')
    res = _auth(salon.barber).post(f'/api/reservations/{r.id}/complete/')
    assert res.status_code == 400


def test_start_requires_barber_or_admin(salon):
    r = _make(salon)
    res = _auth(salon.client).post(f'/api/reservations/{r.id}/start/')
    assert res.status_code == 403


@pytest.mark.django_db(transaction=True)
def test_start_complete_publish_sse():
    """transaction.on_commit → `django_db(transaction=True)`."""
    owner = User.objects.create_user('owner2', role='admin')
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=owner)
    service = Service.objects.create(name='Coupe', price=25, duration=30, barbershop=shop)
    barber = User.objects.create_user('malik2', role='barber')
    client = User.objects.create_user('r2', role='client')
    malik_fk, _ = Barber.objects.get_or_create(
        name='Malik Haddad',
        defaults={'role': 'Senior', 'status': 'Actif', 'is_active': True, 'display_order': 20},
    )
    r = Reservation.objects.create(
        user=client, service=service, date=_today_salon(),
        time=time(15, 0), status='confirmed', barber_fk=malik_fk,
    )
    api = APIClient()
    api.force_authenticate(barber)

    with mock.patch('core.dashboard_today.sse.publish') as pub:
        api.post(f'/api/reservations/{r.id}/start/')
        api.post(f'/api/reservations/{r.id}/complete/')
    events = [c.args[0] for c in pub.call_args_list]
    assert 'reservation_started' in events
    assert 'reservation_completed' in events
