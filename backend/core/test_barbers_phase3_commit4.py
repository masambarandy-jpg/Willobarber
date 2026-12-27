"""Chantier #16 Phase 3 Commit 4 — point de non-retour : drop du CharField
`barber`, `barber_fk` NOT NULL, contrainte unique sur FK, et serializers
`barber_id`-only en entrée.

Couvre :
- `Reservation._meta.get_field('barber')` lève `FieldDoesNotExist` (CharField droppé).
- `@property Reservation.barber` renvoie `barber_fk.agenda_key` (compat V1 côté lecture).
- La contrainte unique `unique_active_reservation_slot_per_barber_fk` bloque
  bien 2 RDV actifs sur le même `(barber_fk, date, time)`.
- `ReservationSerializer` exige `barber_id` à la création (400 sans).
- Un payload V1 avec seulement `barber: 'Willo'` (sans `barber_id`) est rejeté.
- `python manage.py check_barber_fk_duplicates` : exit 0 + « OK » quand rien
  ne colle, exit 1 + stderr nommant le groupe quand un doublon existe.
"""
from datetime import date, time
from decimal import Decimal
from io import StringIO

import pytest
from django.core.management import call_command
from django.core.exceptions import FieldDoesNotExist
from django.db import IntegrityError, transaction

from core.models import Barber, BarberLeave, Barbershop, Reservation, Service, User
from core.serializers import ReservationSerializer

pytestmark = pytest.mark.django_db


@pytest.fixture
def owner(db):
    return User.objects.create_user(
        username='owner', email='owner@willobarber.fr',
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


def _make_request_context(user):
    class DummyRequest:
        def __init__(self, u):
            self.user = u
    return {'request': DummyRequest(user)}


# ─── Modèle : CharField barber droppé, @property conservée ──────────────────

def test_charfield_barber_removed_from_reservation_model():
    with pytest.raises(FieldDoesNotExist):
        Reservation._meta.get_field('barber')


def test_property_barber_returns_agenda_key(seeded_barbers, salon, client_user):
    willo = seeded_barbers['Willo']
    r = Reservation.objects.create(
        user=client_user, service=salon['coupe'],
        date=date(2027, 5, 1), time=time(10, 0),
        status='pending', barber_fk=willo,
    )
    assert r.barber == 'Willo'


# ─── Contrainte unique sur FK ───────────────────────────────────────────────

def test_unique_constraint_on_barber_fk_blocks_duplicate_active_slot(
    seeded_barbers, salon, client_user,
):
    willo = seeded_barbers['Willo']
    Reservation.objects.create(
        user=client_user, service=salon['coupe'],
        date=date(2027, 5, 1), time=time(10, 0),
        status='pending', barber_fk=willo,
    )
    with pytest.raises(IntegrityError):
        with transaction.atomic():
            Reservation.objects.create(
                user=client_user, service=salon['coupe'],
                date=date(2027, 5, 1), time=time(10, 0),
                status='confirmed', barber_fk=willo,
            )


# ─── Serializer : barber_id requis à la création ────────────────────────────

def test_reservation_serializer_rejects_write_without_barber_id(
    seeded_barbers, salon, client_user,
):
    serializer = ReservationSerializer(
        data={
            'service': salon['coupe'].id,
            'date': '2027-05-01', 'time': '10:00',
        },
        context=_make_request_context(client_user),
    )
    assert not serializer.is_valid()
    assert 'barber_id' in serializer.errors


def test_reservation_serializer_rejects_legacy_barber_string(
    seeded_barbers, salon, client_user,
):
    """Un payload V1 avec seulement `barber: 'Willo'` (sans `barber_id`) doit
    être rejeté : le champ `barber` est désormais read-only côté serializer."""
    serializer = ReservationSerializer(
        data={
            'service': salon['coupe'].id, 'barber': 'Willo',
            'date': '2027-05-01', 'time': '10:00',
        },
        context=_make_request_context(client_user),
    )
    assert not serializer.is_valid()
    assert 'barber_id' in serializer.errors


# ─── Management command : check_barber_fk_duplicates ────────────────────────

def test_check_barber_fk_duplicates_ok_when_no_duplicate(seeded_barbers, salon, client_user):
    Reservation.objects.create(
        user=client_user, service=salon['coupe'],
        date=date(2027, 5, 1), time=time(10, 0),
        status='pending', barber_fk=seeded_barbers['Willo'],
    )
    out, err = StringIO(), StringIO()
    call_command('check_barber_fk_duplicates', stdout=out, stderr=err)
    assert 'OK' in out.getvalue()


def test_check_barber_fk_duplicates_fails_when_duplicate(seeded_barbers):
    """`BarberLeave` n'a pas de contrainte unique côté modèle : on peut créer
    deux lignes identiques pour simuler le genre de doublons hérités qu'une
    commande comme `check_barber_fk_duplicates` est faite pour détecter avant
    la migration 0057."""
    willo = seeded_barbers['Willo']
    lv1 = BarberLeave.objects.create(
        barber_fk=willo, start_date=date(2027, 7, 1), end_date=date(2027, 7, 15),
    )
    lv2 = BarberLeave.objects.create(
        barber_fk=willo, start_date=date(2027, 7, 1), end_date=date(2027, 7, 15),
    )
    out, err = StringIO(), StringIO()
    with pytest.raises(SystemExit) as exc:
        call_command('check_barber_fk_duplicates', stdout=out, stderr=err)
    assert exc.value.code == 1
    assert 'BarberLeave' in err.getvalue()
    assert str(lv1.pk) in err.getvalue() and str(lv2.pk) in err.getvalue()
