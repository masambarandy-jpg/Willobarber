"""Chantier #16 Phase 1 — CRUD barbiers dynamiques.

Couvre :
- le filtre `is_active=True` par défaut sur la liste publique ;
- `?include_inactive=1` honoré uniquement pour staff (admin/superuser) ;
- `DELETE /api/barbers/<id>/` → soft-delete (is_active=False, ligne conservée) ;
- `display_order` respecté par le `Meta.ordering`.
"""
import pytest
from rest_framework.test import APIClient

from core.models import Barber, User

pytestmark = pytest.mark.django_db


@pytest.fixture
def admin_user(db):
    return User.objects.create_user(
        username='admin',
        email='admin@willobarber.fr',
        password='pw-very-strong-123',
        role='admin',
    )


@pytest.fixture
def client_user(db):
    return User.objects.create_user(
        username='alice',
        email='alice@example.com',
        password='pw-very-strong-123',
        role='client',
    )


@pytest.fixture
def barbers(db):
    # On part d'une table propre : les seeds de migration 0018 sont présents
    # dans la base de test (migrations rejouées). On les range et on ajoute
    # un barbier désactivé pour le filtre.
    Barber.objects.all().delete()
    willo = Barber.objects.create(name='Willo', role='Master', display_order=10)
    malik = Barber.objects.create(name='Malik', role='Senior', display_order=20)
    idris = Barber.objects.create(name='Idris', role='Coloriste', display_order=30, is_active=False)
    return willo, malik, idris


def _auth(user):
    c = APIClient()
    c.force_authenticate(user=user)
    return c


def test_list_public_hides_inactive(barbers):
    c = APIClient()
    r = c.get('/api/barbers/')
    assert r.status_code == 200
    names = [b['name'] for b in r.json()]
    assert names == ['Willo', 'Malik']  # Idris (is_active=False) filtré, display_order respecté


def test_list_include_inactive_requires_admin(barbers, client_user):
    # Un client authentifié qui tente include_inactive ne voit toujours que
    # les actifs (permission non staff).
    c = _auth(client_user)
    r = c.get('/api/barbers/?include_inactive=1')
    assert r.status_code == 200
    names = [b['name'] for b in r.json()]
    assert 'Idris' not in names


def test_list_include_inactive_shows_all_for_admin(barbers, admin_user):
    c = _auth(admin_user)
    r = c.get('/api/barbers/?include_inactive=1')
    assert r.status_code == 200
    names = [b['name'] for b in r.json()]
    assert names == ['Willo', 'Malik', 'Idris']


def test_destroy_is_soft_delete(barbers, admin_user):
    _, malik, _ = barbers
    c = _auth(admin_user)
    r = c.delete(f'/api/barbers/{malik.id}/')
    assert r.status_code == 204
    malik.refresh_from_db()
    assert malik.is_active is False
    # La ligne existe toujours → pas de crash potentiel pour l'historique.
    assert Barber.objects.filter(id=malik.id).exists()


def test_create_defaults_is_active_true(admin_user):
    c = _auth(admin_user)
    r = c.post('/api/barbers/', {
        'name': 'Sami',
        'role': 'Apprenti',
        'status': 'Actif',
        'email': '',
        'phone': '',
        'specialties': [],
        'display_order': 40,
    }, format='json')
    assert r.status_code == 201, r.content
    assert r.json()['is_active'] is True


def test_display_order_controls_ordering(barbers, admin_user):
    willo, malik, _ = barbers
    # On inverse l'ordre : Malik passe avant Willo.
    c = _auth(admin_user)
    r = c.patch(f'/api/barbers/{malik.id}/', {'display_order': 5}, format='json')
    assert r.status_code == 200
    r = c.get('/api/barbers/')
    names = [b['name'] for b in r.json()]
    assert names == ['Malik', 'Willo']
