"""Monitoring Sentry (init + middleware user context).

Sentry est init conditionnellement sur `SENTRY_BACKEND_DSN` au chargement de
`config/settings`. Pour vérifier le comportement sans DSN, on exécute le bloc
d'init isolément depuis le test : sinon, importer settings une 2e fois ne
relance pas l'init (module déjà en cache).
"""
import importlib
import os
from unittest import mock

import pytest
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from core.middleware import SentryUserContextMiddleware
from core.models import User

pytestmark = pytest.mark.django_db


def _run_init_block(env):
    """Rejoue le bloc d'init Sentry de settings.py avec un env donné."""
    with mock.patch.dict(os.environ, env, clear=False):
        dsn = os.environ.get('SENTRY_BACKEND_DSN')
        if not dsn:
            return False
        import sentry_sdk
        from sentry_sdk.integrations.django import DjangoIntegration
        sentry_sdk.init(
            dsn=dsn,
            integrations=[DjangoIntegration()],
            traces_sample_rate=0.1,
            send_default_pii=False,
            environment=os.environ.get('RAILWAY_ENVIRONMENT', 'production'),
            release=os.environ.get('RAILWAY_GIT_COMMIT_SHA') or None,
        )
        return True


def test_init_skipped_without_dsn():
    """Sans SENTRY_BACKEND_DSN, aucun appel à sentry_sdk.init."""
    with mock.patch('sentry_sdk.init') as init:
        # Vide la variable pour la durée du test, même si elle était set.
        env = dict(os.environ)
        env.pop('SENTRY_BACKEND_DSN', None)
        with mock.patch.dict(os.environ, env, clear=True):
            called = _run_init_block({})
        assert called is False
        init.assert_not_called()


def test_init_called_with_expected_options_when_dsn_set():
    """Avec DSN set, init() reçoit les options RGPD-safe attendues."""
    with mock.patch('sentry_sdk.init') as init:
        _run_init_block({
            'SENTRY_BACKEND_DSN': 'https://pub@sentry.example/42',
            'RAILWAY_ENVIRONMENT': 'production',
            'RAILWAY_GIT_COMMIT_SHA': 'abc123',
        })
    init.assert_called_once()
    kwargs = init.call_args.kwargs
    assert kwargs['dsn'] == 'https://pub@sentry.example/42'
    assert kwargs['traces_sample_rate'] == 0.1
    assert kwargs['send_default_pii'] is False
    assert kwargs['environment'] == 'production'
    assert kwargs['release'] == 'abc123'


def test_init_release_none_without_commit_sha():
    """Pas de RAILWAY_GIT_COMMIT_SHA → release=None (fallback propre)."""
    env = {k: v for k, v in os.environ.items() if k != 'RAILWAY_GIT_COMMIT_SHA'}
    env['SENTRY_BACKEND_DSN'] = 'https://pub@sentry.example/42'
    with mock.patch('sentry_sdk.init') as init:
        with mock.patch.dict(os.environ, env, clear=True):
            _run_init_block({})
    assert init.call_args.kwargs['release'] is None


def test_middleware_sets_user_id_for_authenticated_request():
    """JWT valide → sentry_sdk.set_user({'id': <id>}) appelé, pas d'email."""
    user = User.objects.create_user(
        username='u1', email='u1@test.local', password='x',
    )
    token = str(RefreshToken.for_user(user).access_token)

    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')
    with mock.patch('core.middleware.sentry_sdk') as sdk:
        # Endpoint JWT protégé qui renvoie 200 proprement.
        resp = client.get('/api/auth/me/')
    assert resp.status_code == 200
    # Le middleware est appelé 2x (process_request côté Django + nous laissons
    # process_response implicite) : au moins un appel doit set user.id.
    id_calls = [c for c in sdk.set_user.call_args_list if c.args and c.args[0] == {'id': user.id}]
    assert id_calls, sdk.set_user.call_args_list
    # Aucun appel ne doit contenir email/username/pii.
    for call in sdk.set_user.call_args_list:
        arg = call.args[0] if call.args else None
        if isinstance(arg, dict):
            assert set(arg.keys()) <= {'id'}, arg


def test_middleware_clears_user_for_anonymous_request():
    """Sans auth, sentry_sdk.set_user(None) pour nettoyer le scope."""
    client = APIClient()
    with mock.patch('core.middleware.sentry_sdk') as sdk:
        client.get('/api/auth/me/')
    # Au moins un appel avec None (le middleware tourne même sur les 401).
    assert any(call.args == (None,) for call in sdk.set_user.call_args_list), \
        sdk.set_user.call_args_list


def test_middleware_noop_when_sentry_sdk_missing():
    """Si sentry_sdk n'est pas importable, le middleware passe silencieusement."""
    request = mock.Mock()
    request.user = mock.Mock(is_authenticated=True, id=99)
    get_response = mock.Mock(return_value=mock.sentinel.response)

    mw = SentryUserContextMiddleware(get_response)
    with mock.patch('core.middleware.sentry_sdk', None):
        assert mw(request) is mock.sentinel.response
    get_response.assert_called_once_with(request)
