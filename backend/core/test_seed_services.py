"""Tests de la management command `seed_initial_services`.

NB : la migration 0018_barber seede déjà « Willo Diallo », « Malik Haddad » et
« Idris Camara ». Donc à l'entrée d'un test en DB fraîche, Barber.objects a
déjà 3 lignes et la command doit les détecter via match par prénom (pour ne
pas dupliquer).
"""
from decimal import Decimal
from io import StringIO

import pytest
from django.core.management import call_command

from core.models import Barber, Barbershop, Service, User

pytestmark = pytest.mark.django_db


def _run():
    out = StringIO()
    err = StringIO()
    call_command('seed_initial_services', stdout=out, stderr=err)
    return out.getvalue(), err.getvalue()


@pytest.fixture
def randy_admin():
    return User.objects.create_user(
        username='randy',
        email='masamba.randy@gmail.com',
        password='x',
        role='admin',
    )


def test_seed_creates_barbershop_and_services(randy_admin):
    out, err = _run()

    assert 'Created Barbershop: WilloBarber' in out
    shop = Barbershop.objects.get(name='WilloBarber')
    assert shop.owner == randy_admin
    assert shop.address == 'Rue Auguste van Zande 78, 1082 Berchem-Sainte-Agathe'

    assert Service.objects.count() == 8
    assert 'Services: 8 created, 0 skipped on 8 total' in out
    # Migration 0018 a déjà seedé les 3 barbers → tous matchés, aucun créé.
    assert Barber.objects.count() == 3
    assert 'Barbers:  0 created, 3 skipped on 3 total' in out
    assert err == ''


def test_seed_respects_exact_prices_and_durations(randy_admin):
    _run()

    signature = Service.objects.get(name='Signature WilloBarber')
    assert signature.price == Decimal('45.00')
    assert signature.duration == 45
    assert signature.category == 'coupe_homme'

    rituel = Service.objects.get(name='Le Rituel')
    assert rituel.price == Decimal('50.00')
    assert rituel.duration == 75
    assert rituel.category == 'package'

    enfant_minus = Service.objects.get(name='Coupe enfant \u221215 ans')
    assert enfant_minus.price == Decimal('15.00')
    assert enfant_minus.duration == 25
    assert enfant_minus.category == 'enfant'


def test_seed_creates_barbers_when_table_is_empty(randy_admin):
    Barber.objects.all().delete()

    out, _ = _run()

    assert Barber.objects.count() == 3
    willo = Barber.objects.get(name='Willo')
    assert willo.role == 'Fondateur & Master Barber'
    assert willo.status == 'Actif'
    assert willo.specialties == ['Fade', 'Texturé', 'Rasoir']
    assert 'Barbers:  3 created, 0 skipped on 3 total' in out


def test_seed_is_idempotent(randy_admin):
    _run()
    initial_barber_count = Barber.objects.count()
    out2, _ = _run()

    assert Service.objects.count() == 8
    assert Barber.objects.count() == initial_barber_count
    assert Barbershop.objects.filter(name='WilloBarber').count() == 1
    assert 'Services: 0 created, 8 skipped on 8 total' in out2
    assert 'Skipped (already exists): Barbershop WilloBarber' in out2


def test_seed_owner_fallback_to_admin_role_when_randy_absent():
    admin = User.objects.create_user(
        username='other-admin', email='admin@shop.test', password='x', role='admin'
    )
    out, _ = _run()
    assert Barbershop.objects.get(name='WilloBarber').owner == admin
    assert 'match role=admin' in out


def test_seed_owner_fallback_to_superuser():
    superuser = User.objects.create_superuser(
        username='root', email='root@shop.test', password='x'
    )
    out, _ = _run()
    assert Barbershop.objects.get(name='WilloBarber').owner == superuser
    assert 'match is_superuser' in out


def test_seed_exits_with_message_when_no_admin_exists():
    barbers_before = Barber.objects.count()

    out, err = _run()

    assert 'Aucun User admin trouvé' in err
    assert Barbershop.objects.count() == 0
    assert Service.objects.count() == 0
    # Les barbers de la migration 0018 restent, mais la command n'en a créé aucun.
    assert Barber.objects.count() == barbers_before
