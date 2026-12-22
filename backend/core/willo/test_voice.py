"""Tests de la transcription vocale Willo (Whisper via OpenAI).

OpenAI est systématiquement mocké : aucun appel réseau.
"""
from unittest import mock

import httpx
import openai
import pytest
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APIClient

from core.models import User
from core.willo import voice as voice_module

VOICE_URL = '/api/willo/voice-transcribe/'
TEST_KEY = 'sk-openai-test'
WAV_BYTES = b'RIFF\x00\x00\x00\x00WAVEfmt '  # entête WAV minimal, suffit aux mocks


@pytest.fixture(autouse=True)
def fresh_openai_client(settings):
    settings.OPENAI_API_KEY = TEST_KEY
    settings.WILLO_MAX_VOICE_MESSAGES_PER_HOUR = 30
    voice_module._client = voice_module._client_key = None
    cache.clear()
    yield
    voice_module._client = voice_module._client_key = None
    cache.clear()


@pytest.fixture
def client_user():
    return User.objects.create_user(
        'client@example.com', first_name='Lucas', password='Ciseaux-2026', role='client',
    )


@pytest.fixture
def api(client_user):
    api = APIClient()
    api.force_authenticate(client_user)
    return api


@pytest.fixture
def openai_sdk():
    """Patch openai.OpenAI : renvoie une instance mockée partagée."""
    with mock.patch.object(voice_module, '_client', None), \
         mock.patch('openai.OpenAI') as cls:
        instance = cls.return_value
        yield instance


def _audio_file(content=WAV_BYTES, name='voice.m4a', content_type='audio/m4a'):
    return SimpleUploadedFile(name, content, content_type=content_type)


def _http_response(status):
    return httpx.Response(status, request=httpx.Request('POST', 'https://api.openai.com'))


pytestmark = pytest.mark.django_db


def test_transcribe_returns_text(api, openai_sdk):
    openai_sdk.audio.transcriptions.create.return_value = 'Bonjour Willo'
    response = api.post(VOICE_URL, {'audio': _audio_file()}, format='multipart')
    assert response.status_code == 200
    assert response.json() == {'text': 'Bonjour Willo'}
    call = openai_sdk.audio.transcriptions.create.call_args
    assert call.kwargs['model'] == 'whisper-1'
    assert call.kwargs['language'] == 'fr'


def test_transcribe_requires_auth():
    api = APIClient()
    response = api.post(VOICE_URL, {'audio': _audio_file()}, format='multipart')
    assert response.status_code == 401


def test_transcribe_requires_file(api):
    response = api.post(VOICE_URL, {}, format='multipart')
    assert response.status_code == 400
    assert response.json()['code'] == 'missing_audio'


def test_transcribe_rejects_oversized_audio(api, openai_sdk):
    oversized = b'0' * (voice_module.MAX_AUDIO_BYTES + 1)
    response = api.post(VOICE_URL, {'audio': _audio_file(content=oversized)}, format='multipart')
    assert response.status_code == 413
    assert response.json()['code'] == 'audio_too_large'
    openai_sdk.audio.transcriptions.create.assert_not_called()


def test_transcribe_rejects_unknown_content_type(api, openai_sdk):
    response = api.post(
        VOICE_URL, {'audio': _audio_file(content_type='application/octet-stream')},
        format='multipart',
    )
    # Content-Type arbitraire → VoiceError invalid_audio_type.
    assert response.status_code == 400
    assert response.json()['code'] == 'invalid_audio_type'
    openai_sdk.audio.transcriptions.create.assert_not_called()


def test_transcribe_rejects_empty_transcription(api, openai_sdk):
    openai_sdk.audio.transcriptions.create.return_value = '   '
    response = api.post(VOICE_URL, {'audio': _audio_file()}, format='multipart')
    assert response.status_code == 400
    assert response.json()['code'] == 'empty_transcription'


def test_transcribe_handles_missing_key(api, settings):
    settings.OPENAI_API_KEY = ''
    response = api.post(VOICE_URL, {'audio': _audio_file()}, format='multipart')
    assert response.status_code == 503
    assert response.json()['code'] == 'missing_openai_key'


def test_transcribe_handles_rate_limit_from_openai(api, openai_sdk):
    openai_sdk.audio.transcriptions.create.side_effect = openai.RateLimitError(
        'quota', response=_http_response(429), body=None,
    )
    response = api.post(VOICE_URL, {'audio': _audio_file()}, format='multipart')
    assert response.status_code == 503
    assert response.json()['code'] == 'voice_rate_limited'


def test_transcribe_handles_bad_audio(api, openai_sdk):
    openai_sdk.audio.transcriptions.create.side_effect = openai.BadRequestError(
        'bad audio', response=_http_response(400), body=None,
    )
    response = api.post(VOICE_URL, {'audio': _audio_file()}, format='multipart')
    assert response.status_code == 400
    assert response.json()['code'] == 'voice_bad_audio'


def test_transcribe_enforces_hourly_rate_limit(api, openai_sdk, settings):
    # Limite basse pour que le test reste rapide ; l'implémentation partage le
    # pattern avec les autres compteurs Willo (_over_limit via django.cache).
    settings.WILLO_MAX_VOICE_MESSAGES_PER_HOUR = 2
    openai_sdk.audio.transcriptions.create.return_value = 'ok'
    for _ in range(2):
        assert api.post(VOICE_URL, {'audio': _audio_file()}, format='multipart').status_code == 200
    blocked = api.post(VOICE_URL, {'audio': _audio_file()}, format='multipart')
    assert blocked.status_code == 429
    assert blocked.json()['code'] == 'rate_limited'


def test_chat_response_exposes_tts_provider(api, settings, monkeypatch):
    settings.WILLO_TTS_PROVIDER = 'native'
    from core.willo import views as willo_views

    class _Turn:
        reply = 'OK'
        actions = []
        tool_calls = []
        tool_results = []

    monkeypatch.setattr(willo_views, 'run_turn', lambda user, history: _Turn())
    response = api.post('/api/willo/chat/', {'message': 'Bonjour'}, format='json')
    assert response.status_code == 200
    assert response.json()['tts_provider'] == 'native'
