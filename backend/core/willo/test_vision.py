"""Tests de l'analyse morphologique photo Willo (étape 4/5).

L'API Anthropic et Cloudinary sont TOUJOURS mockées : jamais d'appel réseau.
"""
import io
import json
from decimal import Decimal
from unittest import mock

import pytest
from anthropic.types import Message, TextBlock, Usage
from django.core.cache import cache
from PIL import Image
from rest_framework.test import APIClient

from core.models import (
    Barber, Barbershop, ClientMedia, PhotoAnalysis, Reservation, Service, User,
    WilloConversation, WilloMessage,
)
from core.willo import vision as vision_module

VISION_URL = '/api/willo/photo-analysis/'
TEST_KEY = 'sk-ant-test-not-a-real-key'


# ─── Fixtures ────────────────────────────────────────────────────────────────

@pytest.fixture(autouse=True)
def fresh_client(settings):
    settings.ANTHROPIC_API_KEY = TEST_KEY
    vision_module.get_client.__globals__['_client'] = None
    vision_module.get_client.__globals__['_client_key'] = None


@pytest.fixture(autouse=True)
def clear_rate_limit():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def salon(db):
    Barber.objects.all().delete()
    Service.objects.all().delete()
    owner = User.objects.create_user(username='owner-v', password='x', role='admin')
    shop = Barbershop.objects.create(name='WilloBarber', address='Bruxelles', phone='0', owner=owner)
    Barber.objects.create(name='Willo Diallo', role='Fondateur', status='Actif')
    return {
        'coupe': Service.objects.create(name='Coupe', category='coupe_homme',
                                        price=Decimal('25'), duration=30, barbershop=shop),
        'fade': Service.objects.create(name='Taper fade', category='coupe_homme',
                                       price=Decimal('30'), duration=45, barbershop=shop),
        'degrade': Service.objects.create(name='Coupe dégradée', category='coupe_homme',
                                          price=Decimal('28'), duration=40, barbershop=shop),
    }


@pytest.fixture
def client_user(db):
    return User.objects.create_user(
        username='randy-v', password='x', first_name='Randy', email='r@example.com',
    )


@pytest.fixture
def api(client_user):
    api = APIClient()
    api.force_authenticate(client_user)
    return api


def _jpeg_bytes(size=(200, 200), color=(120, 90, 60)):
    buf = io.BytesIO()
    Image.new('RGB', size, color).save(buf, format='JPEG')
    return buf.getvalue()


def _image_file(name='photo.jpg', payload=None):
    from django.core.files.uploadedfile import SimpleUploadedFile
    return SimpleUploadedFile(name, payload or _jpeg_bytes(), content_type='image/jpeg')


def _message(text):
    return Message(
        id='msg_v', type='message', role='assistant', model='claude-haiku-4-5-20251001',
        content=[TextBlock(type='text', text=text)],
        stop_reason='end_turn', stop_sequence=None,
        usage=Usage(input_tokens=10, output_tokens=12),
    )


def _good_payload(fade_id, degrade_id, coupe_id):
    return {
        'face_shape': 'ovale',
        'hair_type': 'bouclés',
        'density': 'épaisse',
        'recommendations': [
            {'service_id': fade_id, 'service_name': 'Taper fade',
             'justification': 'Le fondu épouse la densité épaisse et allonge la ligne de mâchoire.'},
            {'service_id': degrade_id, 'service_name': 'Coupe dégradée',
             'justification': 'Un dégradé souple met en valeur les boucles sans alourdir.'},
            {'service_id': coupe_id, 'service_name': 'Coupe',
             'justification': 'Option équilibrée pour un style net au quotidien.'},
        ],
    }


@pytest.fixture
def anthropic_ok(salon):
    """Par défaut, Claude renvoie un JSON valide."""
    payload = _good_payload(salon['fade'].pk, salon['degrade'].pk, salon['coupe'].pk)
    with mock.patch.object(vision_module, '_call_vision',
                           return_value=_message(json.dumps(payload))) as fake:
        yield fake


@pytest.fixture
def cloudinary_ok():
    with mock.patch.object(vision_module.cloudinary.uploader, 'upload',
                           return_value={'secure_url': 'https://cdn/x.jpg',
                                         'public_id': 'willo_vision/x'}) as fake:
        yield fake


# ─── Auth & rate limit ───────────────────────────────────────────────────────

def test_requires_authentication(db):
    assert APIClient().post(VISION_URL).status_code == 401


def test_rejects_non_client_role(salon):
    staff = User.objects.create_user(username='b', password='x', role='barber')
    api = APIClient()
    api.force_authenticate(staff)
    assert api.post(VISION_URL, {'image': _image_file()}, format='multipart').status_code == 403


def test_missing_image_returns_400(api, salon):
    response = api.post(VISION_URL, {}, format='multipart')
    assert response.status_code == 400
    assert response.json()['code'] == 'missing_image'


def test_invalid_content_type_returns_400(api, salon):
    from django.core.files.uploadedfile import SimpleUploadedFile
    not_an_image = SimpleUploadedFile('a.txt', b'hello', content_type='text/plain')
    response = api.post(VISION_URL, {'image': not_an_image}, format='multipart')
    assert response.status_code == 400
    assert response.json()['code'] == 'invalid_image'


def test_unreadable_image_returns_400(api, salon, cloudinary_ok):
    from django.core.files.uploadedfile import SimpleUploadedFile
    broken = SimpleUploadedFile('a.jpg', b'not-really-a-jpeg', content_type='image/jpeg')
    response = api.post(VISION_URL, {'image': broken}, format='multipart')
    assert response.status_code == 400
    assert response.json()['code'] == 'invalid_image'
    cloudinary_ok.assert_not_called()


def test_rate_limit_after_quota(api, salon, anthropic_ok, cloudinary_ok, settings):
    settings.WILLO_MAX_ANALYSES_PER_USER_PER_DAY = 2
    assert api.post(VISION_URL, {'image': _image_file()}, format='multipart').status_code == 201
    assert api.post(VISION_URL, {'image': _image_file()}, format='multipart').status_code == 201
    third = api.post(VISION_URL, {'image': _image_file()}, format='multipart')
    assert third.status_code == 429
    assert third.json()['code'] == 'rate_limited'


# ─── Flow nominal ────────────────────────────────────────────────────────────

def test_analysis_creates_photo_and_client_media(api, client_user, salon, anthropic_ok, cloudinary_ok):
    response = api.post(VISION_URL, {'image': _image_file()}, format='multipart')
    assert response.status_code == 201
    body = response.json()
    assert body['result']['face_shape'] == 'ovale'
    assert len(body['result']['recommendations']) == 3

    analysis = PhotoAnalysis.objects.get(pk=body['analysis_id'])
    assert analysis.user == client_user
    assert analysis.cloudinary_url == 'https://cdn/x.jpg'
    assert analysis.media is not None
    assert analysis.media.media_type == 'photo'
    assert analysis.media.client == client_user
    assert analysis.media.reservation is None
    cloudinary_ok.assert_called_once()


def test_analysis_persists_willo_message_when_conversation_given(api, client_user, salon,
                                                                 anthropic_ok, cloudinary_ok):
    conversation = WilloConversation.objects.create(user=client_user)
    response = api.post(VISION_URL,
                        {'image': _image_file(), 'conversation_id': conversation.pk},
                        format='multipart')
    assert response.status_code == 201
    body = response.json()
    assert body['conversation_id'] == conversation.pk
    assert body['message']['role'] == 'assistant'

    message = WilloMessage.objects.get(pk=body['message']['id'])
    assert message.conversation == conversation
    assert 'ovale' in message.content and 'bouclés' in message.content
    assert len(message.actions) == 1
    action = message.actions[0]
    assert action['type'] == 'photo_analysis_result'
    assert action['analysis_id'] == body['analysis_id']
    assert action['photo_url'] == 'https://cdn/x.jpg'


def test_foreign_conversation_rejected(api, salon, anthropic_ok, cloudinary_ok):
    other = User.objects.create_user(username='autre', password='x')
    theirs = WilloConversation.objects.create(user=other)
    response = api.post(VISION_URL,
                        {'image': _image_file(), 'conversation_id': theirs.pk},
                        format='multipart')
    assert response.status_code == 403
    anthropic_ok.assert_not_called()


# ─── Parsing JSON et retry ──────────────────────────────────────────────────

def test_invalid_json_triggers_retry_then_succeeds(api, client_user, salon, cloudinary_ok):
    good = _good_payload(salon['fade'].pk, salon['degrade'].pk, salon['coupe'].pk)
    with mock.patch.object(vision_module, '_call_vision') as fake:
        fake.side_effect = [_message('pas du json'), _message(json.dumps(good))]
        response = api.post(VISION_URL, {'image': _image_file()}, format='multipart')
    assert response.status_code == 201
    assert fake.call_count == 2


def test_invalid_json_twice_returns_400(api, salon, cloudinary_ok):
    with mock.patch.object(vision_module, '_call_vision', return_value=_message('toujours pas')):
        response = api.post(VISION_URL, {'image': _image_file()}, format='multipart')
    assert response.status_code == 400
    assert response.json()['code'] == 'invalid_analysis'


def test_unknown_service_ids_are_filtered_out(api, salon, cloudinary_ok):
    bad = _good_payload(salon['fade'].pk, 99999, salon['coupe'].pk)  # 99999 n'existe pas
    with mock.patch.object(vision_module, '_call_vision', return_value=_message(json.dumps(bad))):
        response = api.post(VISION_URL, {'image': _image_file()}, format='multipart')
    # Il reste 2 reco valides, le min est 3 => on considère l'analyse invalide.
    assert response.status_code == 400
    assert response.json()['code'] == 'invalid_analysis'


def test_unusable_photo_payload_returns_400_without_saving(api, salon, cloudinary_ok):
    with mock.patch.object(vision_module, '_call_vision',
                           return_value=_message(json.dumps({'error': 'unusable_photo'}))):
        response = api.post(VISION_URL, {'image': _image_file()}, format='multipart')
    assert response.status_code == 400
    assert response.json()['code'] == 'unusable_photo'
    assert not PhotoAnalysis.objects.exists()
    assert not ClientMedia.objects.exists()


def test_parses_json_wrapped_in_text(api, salon, cloudinary_ok):
    good = _good_payload(salon['fade'].pk, salon['degrade'].pk, salon['coupe'].pk)
    noisy = f"Voici l'analyse :\n{json.dumps(good)}\nMerci."
    with mock.patch.object(vision_module, '_call_vision', return_value=_message(noisy)) as fake:
        response = api.post(VISION_URL, {'image': _image_file()}, format='multipart')
    assert response.status_code == 201
    assert fake.call_count == 1  # pas de retry : l'extraction a réussi


# ─── Normalisation image ────────────────────────────────────────────────────

def test_large_image_rejected(api, salon, cloudinary_ok, settings):
    oversize = b'x' * (settings.WILLO_MAX_IMAGE_BYTES + 1)
    from django.core.files.uploadedfile import SimpleUploadedFile
    uploaded = SimpleUploadedFile('big.jpg', oversize, content_type='image/jpeg')
    response = api.post(VISION_URL, {'image': uploaded}, format='multipart')
    assert response.status_code == 413
    assert response.json()['code'] == 'image_too_large'
    cloudinary_ok.assert_not_called()


def test_image_too_large_returns_413(api, salon, cloudinary_ok, settings):
    """Garde-fou de régression : si DATA_UPLOAD_MAX_MEMORY_SIZE repasse sous
    WILLO_MAX_IMAGE_BYTES, un 11 Mo déclenche RequestDataTooBig avant la vue
    et renvoie un 400 muet au lieu de notre 413 image_too_large. Ce test
    prouve que la limite Django couvre bien notre seuil métier.
    """
    assert settings.DATA_UPLOAD_MAX_MEMORY_SIZE > settings.WILLO_MAX_IMAGE_BYTES
    assert settings.FILE_UPLOAD_MAX_MEMORY_SIZE > settings.WILLO_MAX_IMAGE_BYTES
    from django.core.files.uploadedfile import SimpleUploadedFile
    payload = b'x' * (11 * 1024 * 1024)  # 11 Mo > WILLO_MAX_IMAGE_BYTES (10 Mo)
    uploaded = SimpleUploadedFile('huge.jpg', payload, content_type='image/jpeg')
    response = api.post(VISION_URL, {'image': uploaded}, format='multipart')
    # Si Django court-circuitait, on aurait un 400 sans body JSON de notre code.
    assert response.status_code == 413
    assert response.json()['code'] == 'image_too_large'


def test_normalize_image_downsizes():
    raw = _jpeg_bytes(size=(3000, 2000))
    out = vision_module.normalize_image(raw)
    width, height = Image.open(io.BytesIO(out)).size
    assert max(width, height) <= vision_module.MAX_DIMENSION


# ─── Lien ClientMedia -> Reservation après create_pending_reservation ────────

def test_create_pending_reservation_attaches_recent_photo_analysis(client_user, salon,
                                                                   anthropic_ok, cloudinary_ok, api):
    """Flow : analyse photo -> pending reservation. Le ClientMedia doit être lié."""
    # 1) analyse photo
    api.post(VISION_URL, {'image': _image_file()}, format='multipart')
    analysis = PhotoAnalysis.objects.get()
    assert analysis.media.reservation is None

    # 2) création directe d'une pending reservation (on contourne le tool pour l'isolation
    #    des horaires/créneaux ; la logique testée est uniquement l'attache du media).
    from core.willo.tools import _attach_recent_photo_analysis
    from datetime import date, time as time_cls, timedelta
    from django.utils import timezone
    reservation = Reservation.objects.create(
        user=client_user, service=salon['fade'], barber='Willo Diallo',
        date=(timezone.now().date() + timedelta(days=1)),
        time=time_cls(14, 0), status='pending_payment',
    )
    _attach_recent_photo_analysis(client_user, reservation)

    analysis.media.refresh_from_db()
    assert analysis.media.reservation == reservation


def test_attach_photo_skips_old_analyses(client_user, salon):
    from core.willo.tools import _attach_recent_photo_analysis, PHOTO_ANALYSIS_LINK_WINDOW_MINUTES
    from datetime import time as time_cls, timedelta
    from django.utils import timezone
    old_media = ClientMedia.objects.create(
        client=client_user, media_type='photo',
        cloudinary_url='https://cdn/old.jpg', cloudinary_public_id='old',
    )
    old_analysis = PhotoAnalysis.objects.create(
        user=client_user, media=old_media,
        cloudinary_url='https://cdn/old.jpg', cloudinary_public_id='old',
        result={'face_shape': 'ovale'},
    )
    PhotoAnalysis.objects.filter(pk=old_analysis.pk).update(
        created_at=timezone.now() - timedelta(minutes=PHOTO_ANALYSIS_LINK_WINDOW_MINUTES + 5),
    )
    reservation = Reservation.objects.create(
        user=client_user, service=salon['coupe'], barber='Willo Diallo',
        date=(timezone.now().date() + timedelta(days=1)),
        time=time_cls(15, 0), status='pending_payment',
    )
    _attach_recent_photo_analysis(client_user, reservation)
    old_media.refresh_from_db()
    assert old_media.reservation is None


# ─── Erreurs API Anthropic / Cloudinary ──────────────────────────────────────

def test_cloudinary_failure_returns_502(api, salon):
    with mock.patch.object(vision_module.cloudinary.uploader, 'upload',
                           side_effect=RuntimeError('boom')):
        response = api.post(VISION_URL, {'image': _image_file()}, format='multipart')
    assert response.status_code == 502
    assert response.json()['code'] == 'cloudinary_error'
    assert not PhotoAnalysis.objects.exists()


def test_anthropic_overloaded_returns_503(api, salon, cloudinary_ok):
    from core.willo.client import WilloAPIError
    with mock.patch.object(vision_module, '_call_vision',
                           side_effect=WilloAPIError('overload', code='overloaded', status_code=529)):
        response = api.post(VISION_URL, {'image': _image_file()}, format='multipart')
    assert response.status_code == 503
    assert not PhotoAnalysis.objects.exists()
