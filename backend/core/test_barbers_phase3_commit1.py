"""Chantier #16 Phase 3 Commit 1 — FK nullable + data migration vers Barber.

Couvre :
- la data migration peuple `barber_fk` pour les lignes existantes dont la
  string correspond à un Barber (match istartswith sur premier mot) ;
- les orphelins (string ne matchant aucun Barber) donnent naissance à un
  Barber(is_active=False, status='Absent') marqué `__orphan_from_0056__` ;
- la dual constraint `unique_active_reservation_slot_per_barber_fk` bloque
  bien un second RDV actif sur même (barber_fk, date, time) ;
- la reverse migration remet barber_fk à NULL partout et supprime les
  orphelins marqués (sans toucher aux vrais Barber).
"""
from datetime import date, time

import pytest
from django.db import IntegrityError, transaction
from django.db import connection

from core.models import (
    Barber, Barbershop, BarberLeave, Reservation, Service, User, WaitlistEntry,
)

pytestmark = pytest.mark.django_db


@pytest.fixture
def owner(db):
    return User.objects.create_user(
        username='owner', email='owner@willobarber.fr',
        password='pw-very-strong-123', role='admin',
    )


@pytest.fixture
def seeded_barbers(db):
    """Base propre : 2 seed-style Barber (« Willo Diallo », « Malik Haddad »)."""
    Barber.objects.all().delete()
    willo = Barber.objects.create(
        name='Willo Diallo', role='Fondateur', status='Actif', is_active=True,
        display_order=10,
    )
    malik = Barber.objects.create(
        name='Malik Haddad', role='Senior', status='Actif', is_active=True,
        display_order=20,
    )
    return {'Willo': willo, 'Malik': malik}


@pytest.fixture
def service(db, owner):
    shop = Barbershop.objects.create(
        name='WilloBarber', address='Rue Auguste Van Zande 78',
        phone='+32 2 000 00 00', owner=owner,
    )
    return Service.objects.create(name='Coupe', price=25, duration=30, barbershop=shop)


@pytest.fixture
def user(db):
    return User.objects.create_user(
        username='alice', email='alice@example.com',
        password='pw-very-strong-123', role='client',
    )


def test_migration_populates_fk_for_existing_data(seeded_barbers, service, user):
    """Les RDV / Waitlist / Leave avec string « Willo » / « Malik » doivent
    pointer sur les Barber seedés après data migration."""
    # Crée des lignes avec barber (string) seul — barber_fk à NULL.
    resa = Reservation.objects.create(
        user=user, service=service, date=date(2027, 1, 15), time=time(10, 0),
        status='pending', barber='Willo',
    )
    wait = WaitlistEntry.objects.create(
        client=user, barber='Malik', date=date(2027, 1, 16), time=time(11, 0),
        service_name='Coupe',
    )
    leave = BarberLeave.objects.create(
        barber='Willo', start_date=date(2027, 2, 1), end_date=date(2027, 2, 5),
    )
    assert resa.barber_fk_id is None
    assert wait.barber_fk_id is None
    assert leave.barber_fk_id is None

    # Re-exécute le callable forward de la migration (la data migration a
    # tourné au setUp de la DB de test, mais ces rows ont été créés après —
    # on rejoue la fonction avec l'état courant).
    from importlib import import_module
    module = import_module('core.migrations.0056_add_barber_fk')
    from django.apps import apps as django_apps
    module.populate_barber_fk(django_apps, connection.schema_editor())

    resa.refresh_from_db()
    wait.refresh_from_db()
    leave.refresh_from_db()
    assert resa.barber_fk_id == seeded_barbers['Willo'].id
    assert wait.barber_fk_id == seeded_barbers['Malik'].id
    assert leave.barber_fk_id == seeded_barbers['Willo'].id


def test_migration_creates_barber_for_orphan_string(seeded_barbers, service, user):
    """Une string qui ne matche aucun Barber doit déclencher la création
    d'un Barber `is_active=False, status='Absent'` marqué orphelin."""
    assert not Barber.objects.filter(name='Idris').exists()

    # Reservation.barber a `choices=BARBER_CHOICES` (validation côté form),
    # mais au niveau DB la colonne est un CharField : on peut insérer la
    # string orpheline directement via create() (choices n'est pas enforced
    # par la DB).
    Reservation.objects.create(
        user=user, service=service, date=date(2027, 3, 1), time=time(14, 0),
        status='pending', barber='Idris',
    )

    from importlib import import_module
    module = import_module('core.migrations.0056_add_barber_fk')
    from django.apps import apps as django_apps
    module.populate_barber_fk(django_apps, connection.schema_editor())

    orphan = Barber.objects.get(name='Idris')
    assert orphan.is_active is False
    assert orphan.status == 'Absent'
    assert orphan.role == 'Barbier'
    assert module.ORPHAN_MARKER in orphan.specialties

    resa = Reservation.objects.get(barber='Idris')
    assert resa.barber_fk_id == orphan.id


def test_dual_constraint_prevents_double_booking(seeded_barbers, service, user):
    """Deux RDV actifs sur même (barber_fk, date, time) → IntegrityError.

    L'ancienne contrainte sur `barber` string n'est pas déclenchée ici (on
    laisse la string vide pour isoler la nouvelle contrainte FK).
    """
    willo = seeded_barbers['Willo']
    Reservation.objects.create(
        user=user, service=service, date=date(2027, 4, 1), time=time(9, 0),
        status='pending', barber='Willo', barber_fk=willo,
    )
    # Second RDV même (barber_fk, date, time) et statut actif → bloqué.
    other = User.objects.create_user(
        username='bob', email='bob@example.com', password='pw', role='client',
    )
    with pytest.raises(IntegrityError):
        with transaction.atomic():
            Reservation.objects.create(
                user=other, service=service, date=date(2027, 4, 1), time=time(9, 0),
                status='confirmed',
                # On met une string différente pour contourner l'ancienne
                # contrainte et ne déclencher QUE la nouvelle.
                barber='Malik', barber_fk=willo,
            )


def test_reverse_migration_safe(seeded_barbers, service, user):
    """Reverse supprime les Barber orphelins marqués et set barber_fk=NULL
    partout, sans toucher aux Barber réels."""
    willo = seeded_barbers['Willo']
    malik = seeded_barbers['Malik']

    # 1 RDV normal (match) + 1 RDV orphelin (string inconnue).
    Reservation.objects.create(
        user=user, service=service, date=date(2027, 5, 1), time=time(9, 0),
        status='pending', barber='Willo',
    )
    Reservation.objects.create(
        user=user, service=service, date=date(2027, 5, 2), time=time(10, 0),
        status='pending', barber='Ghost',
    )

    from importlib import import_module
    module = import_module('core.migrations.0056_add_barber_fk')
    from django.apps import apps as django_apps
    module.populate_barber_fk(django_apps, connection.schema_editor())

    assert Barber.objects.filter(name='Ghost').exists()
    assert Reservation.objects.filter(barber_fk__isnull=False).count() == 2

    # Reverse.
    module.reverse_populate_barber_fk(django_apps, connection.schema_editor())

    assert Reservation.objects.filter(barber_fk__isnull=False).count() == 0
    # Les Barber réels (seedés dans la fixture) restent.
    assert Barber.objects.filter(pk=willo.pk).exists()
    assert Barber.objects.filter(pk=malik.pk).exists()
    # L'orphelin a été nettoyé.
    assert not Barber.objects.filter(name='Ghost').exists()
