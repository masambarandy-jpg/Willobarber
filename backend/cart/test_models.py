from datetime import date, time
from decimal import Decimal

import pytest
from django.db import IntegrityError, transaction

from cart.models import Cart, CartItem
from core.models import Barber, Barbershop, Service, User


@pytest.fixture
def willo(db):
    return Barber.objects.create(name='Willo Diallo', role='Fondateur', status='Actif')


@pytest.fixture
def services(db):
    owner = User.objects.create_user(username='owner', email='owner@test.local', password='x', role='admin')
    shop = Barbershop.objects.create(name='WilloBarber', address='Bruxelles', phone='0000', owner=owner)
    adult = Service.objects.create(name='Coupe signature', category='coupe_homme', price=Decimal('25.00'), duration=30, barbershop=shop)
    child = Service.objects.create(name='Coupe enfant', category='enfant', price=Decimal('15.00'), duration=20, barbershop=shop)
    return adult, child


def test_cart_with_two_items(services, willo):
    adult, child = services
    payer = User.objects.create_user(username='papa', email='papa@test.local', password='x')
    cart = Cart.objects.create(user=payer)

    day = date(2027, 1, 9)
    CartItem.objects.create(cart=cart, service=adult, barber_fk=willo, date=day, time=time(11, 0), price_at_add=adult.price)
    CartItem.objects.create(cart=cart, service=child, barber_fk=willo, date=day, time=time(11, 30),
                            beneficiary_name='Lucas', price_at_add=child.price)

    assert cart.status == Cart.STATUS_OPEN
    assert cart.items.count() == 2
    assert cart.compute_total() == Decimal('40.00')
    assert [i.beneficiary_name for i in cart.items.all()] == [None, 'Lucas']
    assert all(i.reservation is None for i in cart.items.all())

    # Contraintes : un seul panier actif par user, pas de créneau en double.
    with pytest.raises(IntegrityError), transaction.atomic():
        Cart.objects.create(user=payer)
    with pytest.raises(IntegrityError), transaction.atomic():
        CartItem.objects.create(cart=cart, service=child, barber_fk=willo, date=day, time=time(11, 30), price_at_add=child.price)
