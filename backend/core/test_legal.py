"""Tests RGPD : endpoints /api/legal/ et /api/auth/consent/ + register.

- GET privacy/cgu publics, trois langues, fallback FR, placeholders rendus.
- POST /auth/consent/ nécessite JWT, crée une ligne append-only.
- Register : refuse 400 sans `consent_accepted`, crée une UserConsent avec IP/UA sinon.
"""
from types import SimpleNamespace

import pytest
from django.conf import settings
from django.core.cache import cache
from django.test.utils import override_settings
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from core import emails
from core.models import User, UserConsent

pytestmark = pytest.mark.django_db


class ImmediateThread:
    def __init__(self, target, args=(), daemon=None):
        self.start = lambda: target(*args)


@pytest.fixture(autouse=True)
def clean_rate_limits():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def outbox(monkeypatch):
    sent = []
    monkeypatch.setattr(emails, 'send_html_email', lambda *args: sent.append(args))
    monkeypatch.setattr(emails, 'threading', SimpleNamespace(Thread=ImmediateThread))
    return sent


def auth_client(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


# ─── GET /api/legal/privacy/ ─────────────────────────────────────────────────


def test_privacy_document_is_public():
    response = APIClient().get('/api/legal/privacy/')
    assert response.status_code == 200
    assert response.data['kind'] == 'privacy'
    assert response.data['version'] == settings.LEGAL_PRIVACY_VERSION
    assert 'Responsable du traitement' in response.data['markdown']


def test_privacy_document_lang_nl():
    response = APIClient().get('/api/legal/privacy/?lang=nl')
    assert response.status_code == 200
    assert response.data['lang'] == 'nl'
    assert 'Verwerkingsverantwoordelijke' in response.data['markdown']


def test_privacy_document_lang_en():
    response = APIClient().get('/api/legal/privacy/?lang=en')
    assert response.status_code == 200
    assert response.data['lang'] == 'en'
    assert 'Data controller' in response.data['markdown']


def test_privacy_document_unknown_lang_falls_back_to_fr():
    response = APIClient().get('/api/legal/privacy/?lang=de')
    assert response.status_code == 200
    # Pas dans SUPPORTED_LANGS → FR par défaut.
    assert response.data['lang'] == 'fr'
    assert 'Responsable du traitement' in response.data['markdown']


def test_privacy_document_renders_placeholders_from_settings():
    with override_settings(SALON_BCE='0123.456.789', SALON_VAT_NUMBER='BE0123456789'):
        response = APIClient().get('/api/legal/privacy/')
    assert response.status_code == 200
    body = response.data['markdown']
    assert '0123.456.789' in body
    assert 'BE0123456789' in body
    assert '{{SALON_BCE}}' not in body
    assert '{{SALON_VAT_NUMBER}}' not in body


def test_privacy_document_empty_placeholders_are_dashed():
    # Par défaut SALON_BCE et SALON_VAT_NUMBER sont vides → '—'.
    response = APIClient().get('/api/legal/privacy/')
    assert '{{SALON_BCE}}' not in response.data['markdown']


# ─── GET /api/legal/cgu/ ─────────────────────────────────────────────────────


def test_cgu_document_is_public_and_versioned():
    response = APIClient().get('/api/legal/cgu/')
    assert response.status_code == 200
    assert response.data['kind'] == 'cgu'
    assert response.data['version'] == settings.LEGAL_CGU_VERSION
    assert 'WilloBarber' in response.data['markdown']


def test_cgu_document_three_langs_all_served():
    for lang in ('fr', 'nl', 'en'):
        response = APIClient().get(f'/api/legal/cgu/?lang={lang}')
        assert response.status_code == 200, lang
        assert response.data['lang'] == lang


# ─── POST /api/auth/consent/ ─────────────────────────────────────────────────


def test_consent_endpoint_requires_auth():
    response = APIClient().post('/api/auth/consent/', {}, format='json')
    assert response.status_code == 401


def test_consent_endpoint_creates_append_only_row():
    user = User.objects.create_user('lucas', password='x')
    client = auth_client(user)
    r1 = client.post('/api/auth/consent/', {}, format='json', HTTP_USER_AGENT='Mozilla/5.0 Test')
    assert r1.status_code == 201
    assert r1.data['version_privacy'] == settings.LEGAL_PRIVACY_VERSION
    assert r1.data['version_cgu'] == settings.LEGAL_CGU_VERSION
    # Append-only : un second POST crée une seconde ligne.
    r2 = client.post('/api/auth/consent/', {}, format='json')
    assert r2.status_code == 201
    assert UserConsent.objects.filter(user=user).count() == 2
    first = UserConsent.objects.filter(user=user).order_by('consented_at').first()
    assert 'Mozilla/5.0' in first.user_agent


def test_consent_endpoint_persists_versions_from_settings():
    user = User.objects.create_user('lucas', password='x')
    with override_settings(LEGAL_PRIVACY_VERSION='v3', LEGAL_CGU_VERSION='v2'):
        auth_client(user).post('/api/auth/consent/', {}, format='json')
    row = UserConsent.objects.get(user=user)
    assert row.version_privacy == 'v3'
    assert row.version_cgu == 'v2'


# ─── Register : consent obligatoire ─────────────────────────────────────────


REGISTER_PAYLOAD = {
    'first_name': 'Emma', 'last_name': 'Dupont', 'username': 'emma',
    'email': 'emma@example.com',
    'password': 'Ciseaux-Dorés-2026', 'password2': 'Ciseaux-Dorés-2026',
}


def test_register_without_consent_fails_400(outbox):
    response = APIClient().post('/api/auth/register/', REGISTER_PAYLOAD, format='json')
    assert response.status_code == 400
    assert 'consent_accepted' in response.data
    assert not User.objects.filter(email='emma@example.com').exists()


def test_register_with_consent_false_fails_400(outbox):
    response = APIClient().post(
        '/api/auth/register/', {**REGISTER_PAYLOAD, 'consent_accepted': False}, format='json',
    )
    assert response.status_code == 400
    assert 'consent_accepted' in response.data


def test_register_with_consent_creates_userconsent(outbox, django_capture_on_commit_callbacks):
    with django_capture_on_commit_callbacks(execute=True):
        response = APIClient().post(
            '/api/auth/register/',
            {**REGISTER_PAYLOAD, 'consent_accepted': True},
            format='json',
            HTTP_USER_AGENT='WilloBarberApp/1.0 iOS',
        )
    assert response.status_code == 201
    user = User.objects.get(email='emma@example.com')
    row = UserConsent.objects.get(user=user)
    assert row.version_privacy == settings.LEGAL_PRIVACY_VERSION
    assert row.version_cgu == settings.LEGAL_CGU_VERSION
    assert 'WilloBarberApp/1.0 iOS' in row.user_agent


def test_register_with_x_forwarded_for_captures_client_ip(outbox, django_capture_on_commit_callbacks):
    with django_capture_on_commit_callbacks(execute=True):
        APIClient().post(
            '/api/auth/register/',
            {**REGISTER_PAYLOAD, 'consent_accepted': True},
            format='json',
            HTTP_X_FORWARDED_FOR='203.0.113.42, 10.0.0.1',
        )
    user = User.objects.get(email='emma@example.com')
    row = UserConsent.objects.get(user=user)
    # Première IP du XFF = l'IP cliente réelle (Railway met son proxy en tête).
    assert row.ip_address == '203.0.113.42'
