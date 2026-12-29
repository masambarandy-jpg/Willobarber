"""Chantier "admin variantes" — CRUD mobile sur `/api/service-variants/`.

Tests du ViewSet admin : lecture publique, écriture staff-only, upload
Cloudinary mocké (pattern test_profile_photo.py), filtres `?service=` et
`?include_inactive=1`, validations serializer, hard-delete.
"""
from io import BytesIO
from unittest import mock

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APIClient

from core.models import Barbershop, Reservation, Service, ServiceVariant, User

pytestmark = pytest.mark.django_db


# ─── Fixtures ────────────────────────────────────────────────────────────────


@pytest.fixture
def owner(db):
    return User.objects.create_user(
        username='willo', email='willo@example.com', password='pw-strong-123',
        role='admin',
    )


@pytest.fixture
def client_user(db):
    return User.objects.create_user(
        username='alice', email='alice@example.com', password='pw-strong-123',
        role='client',
    )


@pytest.fixture
def service(owner):
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=owner)
    return Service.objects.create(name='Signature', price=35, duration=45, barbershop=shop)


@pytest.fixture
def other_service(service):
    # Dépend de `service` pour partager le même Barbershop → pas besoin de
    # recréer un owner.
    return Service.objects.create(
        name='Barbe', price=20, duration=25, barbershop=service.barbershop,
    )


def _auth(user):
    c = APIClient()
    c.force_authenticate(user=user)
    return c


def _png_bytes(size_bytes: int = 1024) -> bytes:
    header = b'\x89PNG\r\n\x1a\n'
    return header + b'\x00' * max(0, size_bytes - len(header))


def _upload(client, method: str, url: str, data: dict):
    # multipart : les SimpleUploadedFile sont déjà dans `data` si présents.
    if method == 'post':
        return client.post(url, data, format='multipart')
    return client.patch(url, data, format='multipart')


# ─── LIST / filtre ────────────────────────────────────────────────────────────


def test_list_variants_is_public(service, client_user):
    ServiceVariant.objects.create(service=service, name='Taper bas', display_order=0)
    resp = APIClient().get('/api/service-variants/')
    assert resp.status_code == 200
    assert len(resp.json()) == 1


def test_list_filter_by_service(service, other_service, owner):
    ServiceVariant.objects.create(service=service, name='Taper bas', display_order=0)
    ServiceVariant.objects.create(service=other_service, name='Barbe courte', display_order=0)

    resp = _auth(owner).get(f'/api/service-variants/?service={service.id}')
    assert resp.status_code == 200
    names = [v['name'] for v in resp.json()]
    assert names == ['Taper bas']


def test_list_hides_inactive_by_default(service):
    ServiceVariant.objects.create(service=service, name='Actif', is_active=True, display_order=0)
    ServiceVariant.objects.create(service=service, name='Caché', is_active=False, display_order=1)

    resp = APIClient().get('/api/service-variants/')
    names = [v['name'] for v in resp.json()]
    assert names == ['Actif']


def test_list_include_inactive_requires_staff(service, owner, client_user):
    ServiceVariant.objects.create(service=service, name='Caché', is_active=False, display_order=0)

    # Client : flag ignoré, on cache toujours les inactives.
    resp = _auth(client_user).get('/api/service-variants/?include_inactive=1')
    assert resp.json() == []

    # Admin : on les voit.
    resp = _auth(owner).get('/api/service-variants/?include_inactive=1')
    names = [v['name'] for v in resp.json()]
    assert names == ['Caché']


# ─── CREATE ──────────────────────────────────────────────────────────────────


def test_create_variant_as_staff(service, owner):
    resp = _auth(owner).post(
        '/api/service-variants/',
        {'service': service.id, 'name': 'Taper bas', 'description': 'Fondu discret', 'display_order': 0},
        format='multipart',
    )
    assert resp.status_code == 201, resp.content
    assert resp.json()['name'] == 'Taper bas'
    assert ServiceVariant.objects.filter(service=service, name='Taper bas').exists()


def test_create_variant_as_client_returns_403(service, client_user):
    resp = _auth(client_user).post(
        '/api/service-variants/',
        {'service': service.id, 'name': 'Taper bas'},
        format='multipart',
    )
    assert resp.status_code == 403


def test_create_variant_unauthenticated_returns_401(service):
    resp = APIClient().post(
        '/api/service-variants/',
        {'service': service.id, 'name': 'Taper bas'},
        format='multipart',
    )
    assert resp.status_code == 401


def test_create_variant_with_image_uploads_to_cloudinary(service, owner):
    cloudinary_result = {
        'secure_url': 'https://res.cloudinary.com/x/image/upload/v1/willobarber/service-variants/taper.png',
        'public_id': 'willobarber/service-variants/taper',
    }
    image = SimpleUploadedFile('taper.png', _png_bytes(2048), content_type='image/png')

    with mock.patch(
        'core.service_variants_views.cloudinary.uploader.upload',
        return_value=cloudinary_result,
    ) as upload:
        resp = _auth(owner).post(
            '/api/service-variants/',
            {'service': service.id, 'name': 'Taper bas', 'image': image},
            format='multipart',
        )

    assert resp.status_code == 201, resp.content
    upload.assert_called_once()
    body = resp.json()
    assert body['image_url'] == cloudinary_result['secure_url']

    variant = ServiceVariant.objects.get(pk=body['id'])
    assert variant.image_cloudinary_id == 'willobarber/service-variants/taper'


def test_create_variant_rejects_name_too_short(service, owner):
    resp = _auth(owner).post(
        '/api/service-variants/',
        {'service': service.id, 'name': 'A'},
        format='multipart',
    )
    assert resp.status_code == 400
    assert 'name' in resp.json()


def test_create_variant_rejects_oversize_image(service, owner):
    oversize = SimpleUploadedFile(
        'huge.png', _png_bytes(5 * 1024 * 1024 + 1), content_type='image/png',
    )
    with mock.patch('core.service_variants_views.cloudinary.uploader.upload') as upload:
        resp = _auth(owner).post(
            '/api/service-variants/',
            {'service': service.id, 'name': 'Taper bas', 'image': oversize},
            format='multipart',
        )

    assert resp.status_code == 413
    assert resp.json()['error'] == 'image_too_large'
    assert not upload.called


def test_create_variant_rejects_pdf_mime(service, owner):
    pdf = SimpleUploadedFile('doc.pdf', b'%PDF-1.4\n' + b'\x00' * 500, content_type='application/pdf')
    with mock.patch('core.service_variants_views.cloudinary.uploader.upload') as upload:
        resp = _auth(owner).post(
            '/api/service-variants/',
            {'service': service.id, 'name': 'Taper bas', 'image': pdf},
            format='multipart',
        )

    assert resp.status_code == 415
    assert resp.json()['error'] == 'unsupported_media_type'
    assert not upload.called


# ─── UPDATE ──────────────────────────────────────────────────────────────────


def test_patch_variant_fields(service, owner):
    v = ServiceVariant.objects.create(service=service, name='Taper bas', display_order=0)
    resp = _auth(owner).patch(
        f'/api/service-variants/{v.id}/',
        {'description': 'Fondu discret', 'is_active': False},
        format='multipart',
    )
    assert resp.status_code == 200, resp.content
    v.refresh_from_db()
    assert v.description == 'Fondu discret'
    assert v.is_active is False


def test_patch_replaces_image_and_destroys_old(service, owner):
    v = ServiceVariant.objects.create(
        service=service, name='Taper bas', display_order=0,
        image_cloudinary_id='willobarber/service-variants/old',
    )
    new_result = {
        'secure_url': 'https://res.cloudinary.com/x/image/upload/v1/willobarber/service-variants/new.png',
        'public_id': 'willobarber/service-variants/new',
    }
    image = SimpleUploadedFile('new.png', _png_bytes(2048), content_type='image/png')

    with mock.patch(
        'core.service_variants_views.cloudinary.uploader.upload', return_value=new_result,
    ), mock.patch(
        'core.service_variants_views.cloudinary.uploader.destroy',
        return_value={'result': 'ok'},
    ) as destroy:
        resp = _auth(owner).patch(
            f'/api/service-variants/{v.id}/', {'image': image}, format='multipart',
        )

    assert resp.status_code == 200, resp.content
    destroy.assert_called_once()
    args, kwargs = destroy.call_args
    assert args[0] == 'willobarber/service-variants/old'
    assert kwargs.get('resource_type') == 'image'

    v.refresh_from_db()
    assert v.image_cloudinary_id == 'willobarber/service-variants/new'


def test_patch_destroy_failure_does_not_block(service, owner):
    v = ServiceVariant.objects.create(
        service=service, name='Taper bas', display_order=0,
        image_cloudinary_id='willobarber/service-variants/old',
    )
    new_result = {
        'secure_url': 'https://res.cloudinary.com/x/image/upload/v1/willobarber/service-variants/new.png',
        'public_id': 'willobarber/service-variants/new',
    }
    image = SimpleUploadedFile('new.png', _png_bytes(2048), content_type='image/png')

    with mock.patch(
        'core.service_variants_views.cloudinary.uploader.upload', return_value=new_result,
    ), mock.patch(
        'core.service_variants_views.cloudinary.uploader.destroy', side_effect=Exception('gone'),
    ):
        resp = _auth(owner).patch(
            f'/api/service-variants/{v.id}/', {'image': image}, format='multipart',
        )

    assert resp.status_code == 200
    v.refresh_from_db()
    assert v.image_cloudinary_id == 'willobarber/service-variants/new'


# ─── DELETE ──────────────────────────────────────────────────────────────────


def test_delete_variant_as_staff(service, owner):
    v = ServiceVariant.objects.create(service=service, name='Taper bas', display_order=0)
    resp = _auth(owner).delete(f'/api/service-variants/{v.id}/')
    assert resp.status_code == 204
    assert not ServiceVariant.objects.filter(pk=v.id).exists()


def test_delete_variant_as_client_returns_403(service, client_user):
    v = ServiceVariant.objects.create(service=service, name='Taper bas', display_order=0)
    resp = _auth(client_user).delete(f'/api/service-variants/{v.id}/')
    assert resp.status_code == 403
    assert ServiceVariant.objects.filter(pk=v.id).exists()


def test_delete_variant_also_destroys_cloudinary_asset(service, owner):
    v = ServiceVariant.objects.create(
        service=service, name='Taper bas', display_order=0,
        image_cloudinary_id='willobarber/service-variants/taper',
    )
    with mock.patch(
        'core.service_variants_views.cloudinary.uploader.destroy', return_value={'result': 'ok'},
    ) as destroy:
        resp = _auth(owner).delete(f'/api/service-variants/{v.id}/')

    assert resp.status_code == 204
    destroy.assert_called_once_with(
        'willobarber/service-variants/taper', resource_type='image', invalidate=True,
    )
