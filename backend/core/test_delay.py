from datetime import date, time, timedelta
from unittest import mock

import pytest
from rest_framework.test import APIClient

from core.models import Barber, Barbershop, Notification, Reservation, Service, User

pytestmark = pytest.mark.django_db


@pytest.fixture
def malik_fk():
    barber, _ = Barber.objects.get_or_create(
        name='Malik Haddad',
        defaults={'role': 'Barbier Senior', 'status': 'Actif', 'is_active': True},
    )
    return barber


def api_for(user):
    api = APIClient()
    api.force_authenticate(user)
    return api


@pytest.fixture
def willo():
    return User.objects.create_user('willo', role='admin', phone='0470 00 00 01')


@pytest.fixture
def client_user():
    return User.objects.create_user('lucas', email='lucas@example.com', role='client', phone='0470 11 22 33')


@pytest.fixture
def barber_user():
    return User.objects.create_user('malik_user', role='barber', phone='0470 22 33 44')


@pytest.fixture
def service(willo):
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=willo)
    return Service.objects.create(name='Coupe', price=20, duration=30, barbershop=shop)


@pytest.fixture
def reservation(client_user, service, malik_fk):
    future = date.today() + timedelta(days=3)
    return Reservation.objects.create(
        user=client_user, service=service, date=future, time=time(15, 0),
        status='confirmed', barber_fk=malik_fk,
    )


def url(pk):
    return f'/api/reservations/{pk}/delay/'


def test_barber_can_delay_reservation(reservation, barber_user):
    res = api_for(barber_user).post(url(reservation.id), {'minutes': 15}, format='json')
    assert res.status_code == 200, res.content
    data = res.json()
    assert data['old_time'] == '15:00'
    assert data['new_time'] == '15:15'
    assert data['minutes'] == 15
    assert data['has_collision'] is False
    assert data['colliding_ids'] == []
    reservation.refresh_from_db()
    assert reservation.time == time(15, 15)


def test_negative_minutes_advance_reservation(reservation, barber_user):
    res = api_for(barber_user).post(url(reservation.id), {'minutes': -10}, format='json')
    assert res.status_code == 200, res.content
    assert res.json()['new_time'] == '14:50'
    reservation.refresh_from_db()
    assert reservation.time == time(14, 50)


def test_client_cannot_delay(reservation, client_user):
    res = api_for(client_user).post(url(reservation.id), {'minutes': 10}, format='json')
    assert res.status_code == 403


def test_zero_and_out_of_range_rejected(reservation, barber_user):
    api = api_for(barber_user)
    for bad in (0, 121, -200):
        res = api.post(url(reservation.id), {'minutes': bad}, format='json')
        assert res.status_code == 400, (bad, res.content)


def test_collision_detected_but_not_blocking(reservation, barber_user, service, client_user, malik_fk):
    # Autre RDV même barbier à 15:30 (durée 30 min → plage [15:30, 16:00]).
    other = Reservation.objects.create(
        user=client_user, service=service, date=reservation.date, time=time(15, 30),
        status='confirmed', barber_fk=malik_fk,
    )
    # +45 min : 15:00 → 15:45. Plage [15:45, 16:15] overlap [15:30, 16:00].
    res = api_for(barber_user).post(url(reservation.id), {'minutes': 45}, format='json')
    assert res.status_code == 200, res.content
    data = res.json()
    assert data['has_collision'] is True
    assert data['colliding_ids'] == [other.id]
    reservation.refresh_from_db()
    assert reservation.time == time(15, 45)


def test_exact_slot_already_taken_returns_409(reservation, barber_user, service, client_user, malik_fk):
    # Autre RDV exactement à 15:15 : la contrainte unique rejette.
    Reservation.objects.create(
        user=client_user, service=service, date=reservation.date, time=time(15, 15),
        status='confirmed', barber_fk=malik_fk,
    )
    res = api_for(barber_user).post(url(reservation.id), {'minutes': 15}, format='json')
    assert res.status_code == 409
    reservation.refresh_from_db()
    assert reservation.time == time(15, 0)


def test_cannot_delay_cancelled(reservation, barber_user):
    reservation.status = 'cancelled_client'
    reservation.save(update_fields=['status'])
    res = api_for(barber_user).post(url(reservation.id), {'minutes': 10}, format='json')
    assert res.status_code == 400


def test_delay_creates_client_notification(reservation, barber_user):
    api_for(barber_user).post(url(reservation.id), {'minutes': 15}, format='json')
    notif = Notification.objects.filter(user=reservation.user, type='rdv').last()
    assert notif is not None
    assert 'décalé' in notif.desc
    assert '15:15' in notif.desc
    assert notif.data['minutes'] == 15
    assert notif.data['reservation_id'] == reservation.id


@pytest.mark.django_db(transaction=True)
def test_delay_publishes_sse_event(barber_user, client_user, service, malik_fk):
    # Le signal post_save publie reservation_updated via transaction.on_commit :
    # il faut sortir de la transaction de test pour que le callback se déclenche.
    future = date.today() + timedelta(days=3)
    reservation = Reservation.objects.create(
        user=client_user, service=service, date=future, time=time(15, 0),
        status='confirmed', barber_fk=malik_fk,
    )
    with mock.patch('core.signals.sse.publish') as publish:
        res = api_for(barber_user).post(url(reservation.id), {'minutes': 15}, format='json')
    assert res.status_code == 200
    events = [call.args[0] for call in publish.call_args_list]
    assert 'reservation_updated' in events


def test_delay_refused_if_changes_day(service, client_user, barber_user, malik_fk):
    # RDV à 23:30, +60 min passerait à 00:30 le lendemain.
    future = date.today() + timedelta(days=3)
    r = Reservation.objects.create(
        user=client_user, service=service, date=future, time=time(23, 30),
        status='confirmed', barber_fk=malik_fk,
    )
    res = api_for(barber_user).post(url(r.id), {'minutes': 60}, format='json')
    assert res.status_code == 400
    r.refresh_from_db()
    assert r.time == time(23, 30)
