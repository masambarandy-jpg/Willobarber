"""QR check-in entrée du salon (cf. core/checkin.py)."""
from datetime import time
from types import SimpleNamespace
from unittest import mock

import pytest
from django.core.cache import cache
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from core.models import Barber, Barbershop, Notification, Reservation, Service, User
from core.recommendations import SALON_TZ

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def _reset_cache():
    cache.clear()
    yield
    cache.clear()

# Salon fictif pour les tests : Bruxelles.
SALON_LAT = 50.8292
SALON_LON = 4.3630
# ~50 m à l'ouest du salon (dans le rayon par défaut 100 m).
NEAR_LAT, NEAR_LON = 50.8292, 4.3623
# ~400 m plus au nord (hors rayon).
FAR_LAT, FAR_LON = 50.8330, 4.3630


def _auth(user):
    c = APIClient()
    c.force_authenticate(user=user)
    return c


@pytest.fixture
def salon():
    owner = User.objects.create_user('owner', role='admin')
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=owner)
    service = Service.objects.create(name='Coupe', price=25, duration=30, barbershop=shop)
    client = User.objects.create_user('randy', role='client', first_name='Randy', email='r@x')
    malik, _ = Barber.objects.get_or_create(
        name='Malik Haddad',
        defaults={'role': 'Barbier Senior', 'status': 'Actif', 'is_active': True},
    )
    return SimpleNamespace(service=service, client=client, owner=owner, malik=malik)


def _today_salon():
    return timezone.now().astimezone(SALON_TZ).date()


def _make_reservation(salon, **kwargs):
    defaults = dict(
        user=salon.client, service=salon.service,
        date=_today_salon(), time=time(15, 0), status='confirmed', barber_fk=salon.malik,
    )
    defaults.update(kwargs)
    return Reservation.objects.create(**defaults)


@override_settings(SALON_LATITUDE=SALON_LAT, SALON_LONGITUDE=SALON_LON,
                   SALON_CHECKIN_RADIUS_METERS=100)
def test_checkin_in_radius_with_reservation_marks_checked_in(salon):
    r = _make_reservation(salon)
    res = _auth(salon.client).post(
        '/api/checkin/', {'latitude': NEAR_LAT, 'longitude': NEAR_LON}, format='json',
    )
    assert res.status_code == 200, res.content
    body = res.json()
    assert body['status'] == 'checked_in'
    assert body['reservation_id'] == r.id
    assert body['already_checked_in'] is False
    r.refresh_from_db()
    assert r.checked_in is True
    assert r.checked_in_at is not None


@override_settings(SALON_LATITUDE=SALON_LAT, SALON_LONGITUDE=SALON_LON,
                   SALON_CHECKIN_RADIUS_METERS=100)
def test_checkin_out_of_radius_refused(salon):
    _make_reservation(salon)
    res = _auth(salon.client).post(
        '/api/checkin/', {'latitude': FAR_LAT, 'longitude': FAR_LON}, format='json',
    )
    assert res.status_code == 403
    assert res.json()['code'] == 'too_far'


@override_settings(SALON_LATITUDE=SALON_LAT, SALON_LONGITUDE=SALON_LON,
                   SALON_CHECKIN_RADIUS_METERS=100)
def test_checkin_without_reservation_creates_walkin(salon):
    assert Reservation.objects.filter(user=salon.client).count() == 0
    res = _auth(salon.client).post(
        '/api/checkin/',
        {'latitude': NEAR_LAT, 'longitude': NEAR_LON, 'note': 'je suis pressé'},
        format='json',
    )
    assert res.status_code == 200, res.content
    body = res.json()
    assert body['status'] == 'walkin_recorded'
    assert body['reservation_id'] is None
    # Pas de résa créée.
    assert Reservation.objects.filter(user=salon.client).count() == 0
    # Notif barbier walk-in créée.
    notif = Notification.objects.filter(type='walkin_scanned').first()
    assert notif is not None
    assert notif.user_id is None
    assert notif.data['scan_note'] == 'je suis pressé'


@override_settings(SALON_LATITUDE=SALON_LAT, SALON_LONGITUDE=SALON_LON,
                   SALON_CHECKIN_RADIUS_METERS=100)
def test_checkin_rdv_creates_barber_notification_with_rich_payload(salon):
    r = _make_reservation(salon)
    _auth(salon.client).post(
        '/api/checkin/', {'latitude': NEAR_LAT, 'longitude': NEAR_LON}, format='json',
    )
    notif = Notification.objects.filter(type='client_checked_in').first()
    assert notif is not None
    data = notif.data
    assert data['client_id'] == salon.client.id
    assert data['reservation']['id'] == r.id
    assert data['reservation']['service_name'] == 'Coupe'
    assert data['fidelity']['tier'] == 'bronze'
    assert data['scan_note'] == ''
    assert 'profile' not in data or 'client_profile' in data
    assert data['client_profile']['first_name'] == 'Randy'


@override_settings(SALON_LATITUDE=SALON_LAT, SALON_LONGITUDE=SALON_LON,
                   SALON_CHECKIN_RADIUS_METERS=100)
def test_checkin_is_idempotent_second_scan_returns_already(salon):
    r = _make_reservation(salon)
    api = _auth(salon.client)
    r1 = api.post('/api/checkin/', {'latitude': NEAR_LAT, 'longitude': NEAR_LON}, format='json')
    assert r1.status_code == 200
    r2 = api.post('/api/checkin/', {'latitude': NEAR_LAT, 'longitude': NEAR_LON}, format='json')
    assert r2.status_code == 200
    assert r2.json()['already_checked_in'] is True
    r.refresh_from_db()
    assert r.checked_in is True


@pytest.mark.django_db(transaction=True)
@override_settings(SALON_LATITUDE=SALON_LAT, SALON_LONGITUDE=SALON_LON,
                   SALON_CHECKIN_RADIUS_METERS=100)
def test_checkin_referral_bonus_credited_to_referrer():
    """Le signal `credit_referral_on_first_checkin` (fidelity V2) doit se
    déclencher via le save() du Reservation : check-in = 1er RDV honoré.
    Nécessite `django_db(transaction=True)` sinon `transaction.on_commit` ne
    tourne pas (cf. CLAUDE.md feat/fidelity-v2)."""
    owner = User.objects.create_user('owner2', role='admin')
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=owner)
    service = Service.objects.create(name='Coupe', price=25, duration=30, barbershop=shop)
    parrain = User.objects.create_user('parrain', role='client', first_name='Luc')
    filleul = User.objects.create_user('filleul', role='client', first_name='Randy', referred_by=parrain)
    malik, _ = Barber.objects.get_or_create(
        name='Malik Haddad',
        defaults={'role': 'Barbier Senior', 'status': 'Actif', 'is_active': True},
    )
    Reservation.objects.create(
        user=filleul, service=service, date=_today_salon(),
        time=time(15, 0), status='confirmed', barber_fk=malik,
    )

    with mock.patch('core.fidelity.credit_referral_bonus') as credit:
        api = APIClient()
        api.force_authenticate(filleul)
        res = api.post(
            '/api/checkin/', {'latitude': NEAR_LAT, 'longitude': NEAR_LON}, format='json',
        )
        assert res.status_code == 200
    credit.assert_called_once()
    assert credit.call_args[0][0].id == filleul.id


@override_settings(SALON_LATITUDE=SALON_LAT, SALON_LONGITUDE=SALON_LON,
                   SALON_CHECKIN_RADIUS_METERS=100, CHECKIN_MAX_PER_HOUR=2)
def test_checkin_rate_limited(salon):
    _make_reservation(salon)
    api = _auth(salon.client)
    for _ in range(2):
        r = api.post('/api/checkin/', {'latitude': NEAR_LAT, 'longitude': NEAR_LON}, format='json')
        assert r.status_code == 200
    r3 = api.post('/api/checkin/', {'latitude': NEAR_LAT, 'longitude': NEAR_LON}, format='json')
    assert r3.status_code == 429
    assert r3.json()['code'] == 'rate_limited'


@override_settings(SALON_LATITUDE=SALON_LAT, SALON_LONGITUDE=SALON_LON,
                   SALON_CHECKIN_RADIUS_METERS=100)
def test_checkin_invalid_coords_rejected(salon):
    res = _auth(salon.client).post('/api/checkin/', {'latitude': 'not-a-number'}, format='json')
    assert res.status_code == 400
    assert res.json()['code'] == 'invalid_coords'


@pytest.mark.django_db(transaction=True)
@override_settings(SALON_LATITUDE=SALON_LAT, SALON_LONGITUDE=SALON_LON,
                   SALON_CHECKIN_RADIUS_METERS=100)
def test_checkin_publishes_sse_event():
    """`transaction.on_commit` ne tourne pas sous `django_db` classique."""
    owner = User.objects.create_user('owner3', role='admin')
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=owner)
    service = Service.objects.create(name='Coupe', price=25, duration=30, barbershop=shop)
    client = User.objects.create_user('rc', role='client', first_name='R', email='rc@x')
    malik, _ = Barber.objects.get_or_create(
        name='Malik Haddad',
        defaults={'role': 'Barbier Senior', 'status': 'Actif', 'is_active': True},
    )
    Reservation.objects.create(
        user=client, service=service, date=_today_salon(),
        time=time(15, 0), status='confirmed', barber_fk=malik,
    )
    with mock.patch('core.checkin.sse.publish') as pub:
        api = APIClient()
        api.force_authenticate(client)
        res = api.post(
            '/api/checkin/', {'latitude': NEAR_LAT, 'longitude': NEAR_LON}, format='json',
        )
        assert res.status_code == 200
    events = [c.args[0] for c in pub.call_args_list]
    assert 'client_checked_in' in events
