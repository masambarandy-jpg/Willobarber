"""Upload photo de profil : `POST /api/auth/me/photo/`.

Mini-chantier #7bis — on renforce un endpoint qui existait déjà (migration 0019) :
- validation taille ≤5 Mo → 413 `image_too_large`,
- validation MIME JPEG/PNG → 415 `unsupported_media_type`,
- suppression de l'ancien `public_id` Cloudinary au remplacement (skip si vide).

Cloudinary est entièrement mocké : les tests tournent sans clé ni réseau.
"""
from io import BytesIO
from unittest import mock

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APIClient

from core.models import User

pytestmark = pytest.mark.django_db


def _auth(user):
    c = APIClient()
    c.force_authenticate(user=user)
    return c


@pytest.fixture
def client_user(db):
    return User.objects.create_user(
        username='alice',
        email='alice@example.com',
        password='pw-very-strong-123',
        first_name='Alice',
        last_name='Durand',
    )


def _png_bytes(size_bytes: int = 1024) -> bytes:
    # Les 8 premiers octets d'un PNG valide, puis du padding : Cloudinary est
    # mocké, la seule chose qui compte c'est la taille et le content_type.
    header = b'\x89PNG\r\n\x1a\n'
    return header + b'\x00' * (size_bytes - len(header))


def _upload(client, file_bytes: bytes, *, name: str = 'avatar.png', content_type: str = 'image/png',
            field: str = 'image'):
    upload = SimpleUploadedFile(name, file_bytes, content_type=content_type)
    return client.post('/api/auth/me/photo/', {field: upload}, format='multipart')


# ─── Auth ────────────────────────────────────────────────────────────────────


def test_upload_without_auth_returns_401():
    response = APIClient().post('/api/auth/me/photo/', {}, format='multipart')
    assert response.status_code == 401


def test_upload_missing_file_returns_400(client_user):
    response = _auth(client_user).post('/api/auth/me/photo/', {}, format='multipart')
    assert response.status_code == 400


# ─── Validation taille / MIME ───────────────────────────────────────────────


def test_upload_5mb_is_accepted(client_user):
    # Exactement 5 Mo (limite incluse).
    payload = _png_bytes(5 * 1024 * 1024)
    cloudinary_result = {
        'secure_url': 'https://res.cloudinary.com/x/image/upload/v1/willobarber/profiles/ok.png',
        'public_id': 'willobarber/profiles/ok',
    }
    with mock.patch('core.views.cloudinary.uploader.upload', return_value=cloudinary_result) as mocked:
        response = _upload(_auth(client_user), payload)
    assert response.status_code == 200
    assert mocked.called
    client_user.refresh_from_db()
    assert client_user.profile_picture == cloudinary_result['secure_url']
    assert client_user.profile_picture_cloudinary_id == 'willobarber/profiles/ok'


def test_upload_above_5mb_returns_413(client_user):
    payload = _png_bytes(5 * 1024 * 1024 + 1)
    with mock.patch('core.views.cloudinary.uploader.upload') as mocked:
        response = _upload(_auth(client_user), payload)
    assert response.status_code == 413
    assert response.data['error'] == 'image_too_large'
    # Le refus de taille se fait AVANT l'appel Cloudinary.
    assert not mocked.called


def test_upload_pdf_returns_415(client_user):
    payload = b'%PDF-1.4\n' + b'\x00' * 500
    with mock.patch('core.views.cloudinary.uploader.upload') as mocked:
        response = _upload(_auth(client_user), payload, name='doc.pdf', content_type='application/pdf')
    assert response.status_code == 415
    assert response.data['error'] == 'unsupported_media_type'
    assert not mocked.called


def test_upload_accepts_jpeg(client_user):
    payload = b'\xff\xd8\xff\xe0' + b'\x00' * 500
    cloudinary_result = {
        'secure_url': 'https://res.cloudinary.com/x/image/upload/v1/willobarber/profiles/ok.jpg',
        'public_id': 'willobarber/profiles/ok-jpg',
    }
    with mock.patch('core.views.cloudinary.uploader.upload', return_value=cloudinary_result):
        response = _upload(_auth(client_user), payload, name='avatar.jpg', content_type='image/jpeg')
    assert response.status_code == 200


# ─── Remplacement : destroy ancien public_id ────────────────────────────────


def test_replacement_destroys_old_public_id(client_user):
    # L'utilisateur a déjà uploadé une photo : son cloudinary_id est en base.
    client_user.profile_picture = 'https://res.cloudinary.com/x/image/upload/v1/willobarber/profiles/old.png'
    client_user.profile_picture_cloudinary_id = 'willobarber/profiles/old'
    client_user.save(update_fields=['profile_picture', 'profile_picture_cloudinary_id'])

    cloudinary_result = {
        'secure_url': 'https://res.cloudinary.com/x/image/upload/v1/willobarber/profiles/new.png',
        'public_id': 'willobarber/profiles/new',
    }
    with mock.patch('core.views.cloudinary.uploader.upload', return_value=cloudinary_result), \
         mock.patch('core.views.cloudinary.uploader.destroy', return_value={'result': 'ok'}) as destroy:
        response = _upload(_auth(client_user), _png_bytes(2048))

    assert response.status_code == 200
    destroy.assert_called_once()
    args, kwargs = destroy.call_args
    assert args[0] == 'willobarber/profiles/old'
    assert kwargs.get('resource_type') == 'image'

    client_user.refresh_from_db()
    assert client_user.profile_picture_cloudinary_id == 'willobarber/profiles/new'


def test_first_upload_without_cloudinary_id_skips_destroy(client_user):
    # Compte historique : avait un profile_picture (ex. OAuth Google) mais pas de
    # cloudinary_id → on NE DOIT PAS appeler destroy (sinon KeyError/exception
    # Cloudinary sur public_id vide). On set juste le nouveau cloudinary_id.
    client_user.profile_picture = 'https://lh3.googleusercontent.com/old-avatar.jpg'
    client_user.profile_picture_cloudinary_id = ''
    client_user.save(update_fields=['profile_picture', 'profile_picture_cloudinary_id'])

    cloudinary_result = {
        'secure_url': 'https://res.cloudinary.com/x/image/upload/v1/willobarber/profiles/first.png',
        'public_id': 'willobarber/profiles/first',
    }
    with mock.patch('core.views.cloudinary.uploader.upload', return_value=cloudinary_result), \
         mock.patch('core.views.cloudinary.uploader.destroy') as destroy:
        response = _upload(_auth(client_user), _png_bytes(2048))

    assert response.status_code == 200
    destroy.assert_not_called()

    client_user.refresh_from_db()
    assert client_user.profile_picture == cloudinary_result['secure_url']
    assert client_user.profile_picture_cloudinary_id == 'willobarber/profiles/first'


def test_destroy_failure_does_not_block_upload(client_user):
    # Si Cloudinary refuse de supprimer l'ancien (déjà purgé, 404, timeout…),
    # l'utilisateur doit quand même pouvoir mettre à jour sa photo.
    client_user.profile_picture_cloudinary_id = 'willobarber/profiles/old'
    client_user.save(update_fields=['profile_picture_cloudinary_id'])

    cloudinary_result = {
        'secure_url': 'https://res.cloudinary.com/x/image/upload/v1/willobarber/profiles/new.png',
        'public_id': 'willobarber/profiles/new',
    }
    with mock.patch('core.views.cloudinary.uploader.upload', return_value=cloudinary_result), \
         mock.patch('core.views.cloudinary.uploader.destroy', side_effect=Exception('gone')):
        response = _upload(_auth(client_user), _png_bytes(2048))

    assert response.status_code == 200
    client_user.refresh_from_db()
    assert client_user.profile_picture_cloudinary_id == 'willobarber/profiles/new'


# ─── Serializer : exposition du champ ────────────────────────────────────────


def test_me_endpoint_exposes_profile_picture(client_user):
    client_user.profile_picture = 'https://res.cloudinary.com/x/image/upload/v1/willobarber/profiles/x.png'
    client_user.save(update_fields=['profile_picture'])
    response = _auth(client_user).get('/api/auth/me/')
    assert response.status_code == 200
    assert response.data['profile_picture'] == client_user.profile_picture
