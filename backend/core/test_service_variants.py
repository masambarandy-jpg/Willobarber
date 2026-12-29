"""Chantier "service variantes V1.5" partie 1/2 — backend catalogue.

Tests du modèle `ServiceVariant`, de son exposition via `/api/services/` et
du filtre `is_active`.
"""
import pytest
from rest_framework.test import APIClient

from core.models import Barbershop, Service, ServiceVariant, User

pytestmark = pytest.mark.django_db


@pytest.fixture
def signature(db):
    owner = User.objects.create_user(
        username='willo', email='willo@example.com', password='pw-strong-123',
    )
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=owner)
    return Service.objects.create(
        name='Signature', price=35, duration=45, barbershop=shop,
    )


def test_service_variant_created(signature):
    v = ServiceVariant.objects.create(
        service=signature, name='Taper bas', description='Fondu discret',
        display_order=0,
    )
    assert v.pk is not None
    assert str(v) == 'Signature — Taper bas'
    assert v.is_active is True
    assert v.image is None or not v.image


def test_service_variants_exposed_in_services_endpoint(signature):
    ServiceVariant.objects.create(
        service=signature, name='Taper bas', description='Fondu discret',
        display_order=0,
    )
    ServiceVariant.objects.create(
        service=signature, name='Burst fade', description="Autour de l'oreille",
        display_order=3,
    )

    resp = APIClient().get('/api/services/')
    assert resp.status_code == 200
    payload = resp.json()
    # L'endpoint est public ; on retrouve notre Service Signature.
    sig = next(s for s in payload if s['name'] == 'Signature')
    assert 'variants' in sig
    names = [v['name'] for v in sig['variants']]
    assert names == ['Taper bas', 'Burst fade']
    first = sig['variants'][0]
    assert set(first.keys()) == {'id', 'name', 'description', 'image_url', 'display_order'}
    assert first['image_url'] is None
    assert first['description'] == 'Fondu discret'


def test_service_variants_ordered_by_display_order(signature):
    # Création dans un ordre volontairement mélangé — l'API doit trier.
    ServiceVariant.objects.create(service=signature, name='Drop fade', display_order=5)
    ServiceVariant.objects.create(service=signature, name='Taper bas', display_order=1)
    ServiceVariant.objects.create(service=signature, name='Taper mid', display_order=3)

    resp = APIClient().get('/api/services/')
    assert resp.status_code == 200
    sig = next(s for s in resp.json() if s['name'] == 'Signature')
    assert [v['name'] for v in sig['variants']] == ['Taper bas', 'Taper mid', 'Drop fade']


def test_inactive_variant_hidden_from_api_but_kept_in_db(signature):
    ServiceVariant.objects.create(
        service=signature, name='Taper bas', display_order=0, is_active=True,
    )
    hidden = ServiceVariant.objects.create(
        service=signature, name='Legacy', display_order=1, is_active=False,
    )

    resp = APIClient().get('/api/services/')
    sig = next(s for s in resp.json() if s['name'] == 'Signature')
    api_names = [v['name'] for v in sig['variants']]
    assert 'Taper bas' in api_names
    assert 'Legacy' not in api_names
    # Toujours présent en base : la désactivation est non-destructive.
    assert ServiceVariant.objects.filter(pk=hidden.pk).exists()
