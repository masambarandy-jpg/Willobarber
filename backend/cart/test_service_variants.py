"""Chantier "service variantes V1.5" partie 2/2 — propagation panier.

Un `CartItem` peut porter une variante ; au checkout, elle est recopiée sur
la `Reservation` enfant pour que l'email, le dashboard et la fiche client
voient la même info. L'email panier reprend la variante sur la ligne de
l'item.
"""
from datetime import date, time, timedelta
from decimal import Decimal
from unittest.mock import patch

import pytest
from rest_framework.test import APIClient

from cart.emails import render_cart_confirmation_email
from cart.models import Cart, CartItem
from core.models import Barber, Barbershop, Reservation, Service, ServiceVariant, User

pytestmark = pytest.mark.django_db


def future_saturday():
    d = date.today() + timedelta(days=14)
    return d + timedelta(days=(5 - d.weekday()) % 7)


DAY = future_saturday()


@pytest.fixture
def willo(db):
    Barber.objects.all().delete()
    return Barber.objects.create(name='Willo Diallo', role='Fondateur', status='Actif', is_active=True)


@pytest.fixture
def services(db, willo):
    owner = User.objects.create_user(username='owner', email='o@t.l', password='x', role='admin')
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=owner)
    signature = Service.objects.create(name='Signature', category='coupe_homme', price=Decimal('45'), duration=30, barbershop=shop)
    barbe = Service.objects.create(name='Barbe', category='barbe', price=Decimal('25'), duration=30, barbershop=shop)
    return signature, barbe


@pytest.fixture
def variants(services):
    signature, _ = services
    v1 = ServiceVariant.objects.create(service=signature, name='Taper bas', display_order=0)
    v2 = ServiceVariant.objects.create(service=signature, name='Burst fade', display_order=1)
    return v1, v2


@pytest.fixture
def papa(db):
    return User.objects.create_user(username='papa', email='papa@t.l', password='x', first_name='Paul')


def _auth(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def _add(c, service_id, barber_id, at, **extra):
    return c.post('/api/cart/items/', {
        'service_id': service_id, 'barber_id': barber_id,
        'date': DAY.isoformat(), 'time': at, **extra,
    }, format='json')


def test_cart_item_accepts_variant_id(services, variants, willo, papa):
    signature, _ = services
    taper, _ = variants
    c = _auth(papa)
    c.get('/api/cart/current/')
    r = _add(c, signature.id, willo.id, '11:00', variant_id=taper.id)
    assert r.status_code == 201, r.data
    assert r.data['item']['variant_id'] == taper.id
    assert r.data['item']['variant_name'] == 'Taper bas'
    assert CartItem.objects.get().variant_id == taper.id


def test_cart_item_without_variant_is_null(services, willo, papa):
    _, barbe = services
    c = _auth(papa)
    c.get('/api/cart/current/')
    r = _add(c, barbe.id, willo.id, '11:00')
    assert r.status_code == 201
    assert r.data['item']['variant_id'] is None
    assert r.data['item']['variant_name'] == ''


def test_cart_item_rejects_variant_of_another_service(services, variants, willo, papa):
    _, barbe = services
    taper, _ = variants  # Appartient à Signature
    c = _auth(papa)
    c.get('/api/cart/current/')
    r = _add(c, barbe.id, willo.id, '11:00', variant_id=taper.id)
    assert r.status_code == 400
    assert 'variant_id' in str(r.data)


def test_checkout_propagates_variant_to_reservation(services, variants, willo, papa):
    """Au paiement, la variante choisie dans le panier atterrit sur le RDV."""
    from cart.payments import _create_group

    signature, _ = services
    taper, _ = variants
    cart = Cart.objects.create(user=papa, status=Cart.STATUS_CHECKOUT, total_amount=Decimal('45'))
    CartItem.objects.create(
        cart=cart, service=signature, variant=taper, barber_fk=willo,
        date=DAY, time=time(11, 0), price_at_add=Decimal('45'),
    )
    _create_group(cart, 'pi_test_variant')
    resa = Reservation.objects.get(user=papa)
    assert resa.variant_id == taper.id
    assert resa.service_id == signature.id


def test_cart_confirmation_email_shows_variant(services, variants, willo, papa):
    signature, _ = services
    taper, _ = variants
    cart = Cart.objects.create(user=papa, status=Cart.STATUS_PAID, total_amount=Decimal('45'))
    CartItem.objects.create(
        cart=cart, service=signature, variant=taper, barber_fk=willo,
        date=DAY, time=time(11, 0), price_at_add=Decimal('45'),
    )
    _, html = render_cart_confirmation_email(cart, 'https://willobarber.example')
    assert 'Signature · Taper bas' in html
