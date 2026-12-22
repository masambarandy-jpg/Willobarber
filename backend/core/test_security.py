import re

import pytest
from django.contrib.auth import authenticate
from django.core.cache import cache
from django.test import Client
from django.urls import reverse
from django.utils.http import urlsafe_base64_encode
from rest_framework.test import APIClient

from core.models import User
from core.views import CheckClientView, password_reset_token_generator

pytestmark = pytest.mark.django_db


@pytest.fixture
def clean_check_client_cache():
    cache.clear()
    yield
    cache.clear()


def assert_patch_me_ignores(field, value):
    user = User.objects.create_user('client', email='client@example.com', first_name='Avant')
    initial = getattr(user, field)
    api = APIClient()
    api.force_authenticate(user)

    response = api.patch('/api/auth/me/', {field: value, 'first_name': 'Après'}, format='json')

    # Le champ protégé est ignoré, le reste du profil est bien enregistré.
    assert response.status_code == 200
    user.refresh_from_db()
    assert getattr(user, field) == initial
    assert user.first_name == 'Après'


def test_patch_me_cannot_change_role():
    assert_patch_me_ignores('role', 'admin')


def test_patch_me_cannot_change_email():
    assert_patch_me_ignores('email', 'victime@example.com')


def test_patch_me_cannot_change_username():
    assert_patch_me_ignores('username', 'victime')


def test_password_reset_page_requires_csrf_token(settings):
    # Comme en production : navigateur en https, Django en http derrière le proxy.
    settings.CSRF_TRUSTED_ORIGINS = ['https://testserver']
    user = User.objects.create_user('client', email='client@example.com', password='Ancien-Secret-2026')
    url = reverse('password-reset-confirm-page', args=[
        urlsafe_base64_encode(str(user.pk).encode()), password_reset_token_generator.make_token(user),
    ])
    browser = Client(enforce_csrf_checks=True, headers={'origin': 'https://testserver'})
    form = {'new_password': 'Ciseaux-Dorés-2026', 'new_password2': 'Ciseaux-Dorés-2026'}
    page = browser.get(url)

    assert browser.post(url, form).status_code == 403
    assert authenticate(username='client', password='Ancien-Secret-2026')

    form['csrfmiddlewaretoken'] = re.search(r'name="csrfmiddlewaretoken" value="(\w+)"', page.content.decode())[1]
    done = browser.post(url, form)
    assert done.status_code == 200
    assert 'Mot de passe mis à jour' in done.content.decode()
    assert authenticate(username='client', password='Ciseaux-Dorés-2026')


def test_check_client_never_leaks_first_name(clean_check_client_cache):
    User.objects.create_user('randy', email='randy@example.com', first_name='Randy')
    api = APIClient()

    found = api.post('/api/appointments/check-client/', {'identifier': 'randy@example.com'}, format='json')
    assert found.status_code == 200
    assert found.data == {'status': 'exists'}  # pas de first_name, pas d'autre PII

    missing = api.post('/api/appointments/check-client/', {'identifier': 'inconnu@example.com'}, format='json')
    assert missing.data == {'status': 'new'}


def test_check_client_rate_limits_an_abusive_ip(clean_check_client_cache):
    api = APIClient()
    for _ in range(CheckClientView.CHECK_CLIENT_MAX_PER_HOUR):
        assert api.post('/api/appointments/check-client/', {'identifier': 'x@y.z'}, format='json').status_code == 200

    blocked = api.post('/api/appointments/check-client/', {'identifier': 'x@y.z'}, format='json')
    assert blocked.status_code == 429
    assert blocked.data['error'] == 'rate_limited'
