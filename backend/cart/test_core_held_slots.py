"""Ajouts dans core/views.py marqués « # cart: exclude held slots »."""
from datetime import date, timedelta
from decimal import Decimal

import pytest
from rest_framework.test import APIClient

from core.models import Barber, Barbershop, Reservation, Service, User


def future_saturday():
    d = date.today() + timedelta(days=14)
    return d + timedelta(days=(5 - d.weekday()) % 7)


@pytest.mark.django_db
def test_slot_held_in_cart_a_is_unavailable_and_unbookable_for_user_b():
    day = future_saturday()
    owner = User.objects.create_user(username='owner', email='owner@test.local', password='x', role='admin')
    shop = Barbershop.objects.create(name='WilloBarber', address='Bruxelles', phone='0000', owner=owner)
    service = Service.objects.create(name='Coupe', price=Decimal('25.00'), duration=30, barbershop=shop)
    willo = Barber.objects.create(name='Willo Diallo', role='Fondateur', status='Actif', is_active=True)
    user_a = User.objects.create_user(username='a', email='a@test.local', password='x')
    user_b = User.objects.create_user(username='b', email='b@test.local', password='x')

    a = APIClient()
    a.force_authenticate(user_a)
    a.get('/api/cart/current/')
    assert a.post('/api/cart/items/', {'service_id': service.id, 'barber_id': willo.id,
                                       'date': day.isoformat(), 'time': '11:00'}, format='json').status_code == 201

    b = APIClient()
    b.force_authenticate(user_b)
    slots = {s['start_time']: s for s in b.get(f'/api/slots/available/?date={day}&barber_id={willo.id}').data['slots']}
    assert slots['11:00']['is_available'] is False
    assert slots['11:00']['is_booked'] is False      # pas de « Me prévenir » sur un blocage panier
    assert slots['11:30']['is_available'] is True

    r = b.post('/api/reservations/', {'service': service.id, 'barber_id': willo.id,
                                      'date': day.isoformat(), 'time': '11:00'}, format='json')
    assert r.status_code == 409
    assert not Reservation.objects.exists()

    # Le titulaire du panier, lui, voit toujours son créneau comme disponible.
    slots_a = {s['start_time']: s for s in a.get(f'/api/slots/available/?date={day}&barber_id={willo.id}').data['slots']}
    assert slots_a['11:00']['is_available'] is True
