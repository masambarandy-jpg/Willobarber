import re
from datetime import timedelta
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import pytest
from django.core.cache import cache
from django.test import Client as DjangoClient
from django.utils import timezone
from django.utils.encoding import force_bytes
from django.utils.http import urlsafe_base64_encode
from rest_framework.test import APIClient

from core import emails, views
from core.models import User

pytestmark = pytest.mark.django_db

EMAIL = 'lucas@example.com'
PASSWORD = 'Ciseaux-Dorés-2026'
NEW_PASSWORD = 'Tondeuse-Argent-77'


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
    """Emails envoyés, sous forme (destinataire, sujet, html)."""
    sent = []
    monkeypatch.setattr(emails, 'send_html_email', lambda *args: sent.append(args))
    monkeypatch.setattr(emails, 'threading', SimpleNamespace(Thread=ImmediateThread))
    return sent


@pytest.fixture
def post(outbox, django_capture_on_commit_callbacks):
    def _post(path, body):
        # Les emails partent après le commit, qui n'a jamais lieu dans un test.
        with django_capture_on_commit_callbacks(execute=True):
            return APIClient().post(f'/api/auth/{path}/', body, format='json')
    return _post


def register(post, **overrides):
    return post('register', {
        'first_name': 'Lucas', 'last_name': 'Martin', 'username': 'lucas', 'email': EMAIL,
        'password': PASSWORD, 'password2': PASSWORD, 'consent_accepted': True, **overrides,
    })


def login(post, password=PASSWORD):
    return post('login', {'username': 'lucas', 'password': password})


def last_url(outbox):
    href = re.search(r'href="([^"]*/verify-email/page/[^"]*)"', outbox[-1][2])[1]
    return href.replace('&amp;', '&')


def last_link(outbox):
    query = parse_qs(urlparse(last_url(outbox)).query)
    return {'user_id': query['user_id'][0], 'token': query['token'][0]}


@pytest.fixture
def pending(post, outbox):
    """Compte inscrit ; .link contient user_id et token reçus par email."""
    assert register(post).status_code == 201
    return SimpleNamespace(user=User.objects.get(username='lucas'), link=last_link(outbox), url=last_url(outbox))


def assert_error(response, status_code, code):
    assert (response.status_code, response.json()['code']) == (status_code, code)


def assert_still_pending(user):
    user.refresh_from_db()
    assert user.account_status == 'pending_verification'


# ─── Inscription ─────────────────────────────────────────────────────────────

def test_register_creates_pending_user(post):
    assert register(post).status_code == 201
    user = User.objects.get(username='lucas')
    assert user.account_status == 'pending_verification'
    assert user.check_password(PASSWORD)
    remaining = user.activation_token_expires_at - timezone.now()
    assert timedelta(hours=23) < remaining <= timedelta(hours=24)


def test_register_sends_verification_email(post, outbox):
    register(post)
    user = User.objects.get(username='lucas')
    assert [to for to, _, _ in outbox] == [EMAIL]
    link = last_link(outbox)
    assert link['user_id'] == str(user.pk)
    # Seul le hash est en base.
    assert user.activation_token == User.hash_activation_token(link['token']) != link['token']


def test_register_survives_email_failure(post, monkeypatch):
    def refuse(*args):
        raise RuntimeError('SendGrid 403')
    monkeypatch.setattr(emails, 'send_html_email', refuse)
    assert register(post).status_code == 201


def test_register_does_not_return_jwt(post):
    assert register(post).json().keys() == {'message', 'email'}


def test_register_duplicate_email_rejected(post, pending, outbox):
    response = register(post, username='autre', email='Lucas@Example.com')
    assert response.status_code == 400
    assert response.json().keys() == {'email'}
    assert User.objects.count() == 1
    assert len(outbox) == 1


@pytest.mark.parametrize('email', ['', None])
def test_register_requires_email(post, email):
    response = register(post, email=email)
    assert response.status_code == 400
    assert response.json().keys() == {'email'}


# ─── Vérification ────────────────────────────────────────────────────────────

def test_verify_email_with_correct_password_activates(post, pending):
    response = post('verify-email', {**pending.link, 'password': PASSWORD})
    assert response.status_code == 200
    assert 'access' not in response.json()
    pending.user.refresh_from_db()
    assert pending.user.account_status == 'active'
    assert pending.user.activation_token is None
    assert pending.user.activation_token_expires_at is None
    assert 'access' in login(post).json()


def test_verify_email_with_wrong_password_401(post, pending):
    assert_error(post('verify-email', {**pending.link, 'password': 'mauvais'}), 401, 'wrong_password')
    assert_still_pending(pending.user)


def test_verify_email_without_password_rejected(post, pending):
    assert_error(post('verify-email', pending.link), 400, 'invalid_data')
    assert_still_pending(pending.user)


def test_verify_email_rate_limited_after_5_attempts(post, pending):
    for _ in range(5):
        assert_error(post('verify-email', {**pending.link, 'password': 'mauvais'}), 401, 'wrong_password')
    # Même le bon mot de passe est refusé, par l'API comme par la page.
    assert_error(post('verify-email', {**pending.link, 'password': PASSWORD}), 429, 'too_many_attempts')
    assert DjangoClient().post(pending.url, {'password': PASSWORD}).status_code == 429
    assert_still_pending(pending.user)


def test_invalid_links_do_not_lock_the_account(post, pending):
    for _ in range(6):
        post('verify-email', {**pending.link, 'token': 'faux', 'password': 'mauvais'})
    assert post('verify-email', {**pending.link, 'password': PASSWORD}).status_code == 200


def test_verify_email_expired_token_410(post, pending):
    User.objects.update(activation_token_expires_at=timezone.now())
    assert_error(post('verify-email', {**pending.link, 'password': PASSWORD}), 410, 'expired_token')
    # Sans le bon token, on n'apprend pas que le lien a expiré.
    assert_error(post('verify-email', {**pending.link, 'token': 'faux', 'password': PASSWORD}), 404, 'invalid_token')
    assert_still_pending(pending.user)


def test_verify_email_invalid_token_404(post, pending):
    stored_hash = pending.user.activation_token
    for link in ({'token': 'faux'}, {'token': stored_hash}, {'user_id': 999999}):
        assert_error(post('verify-email', {**pending.link, **link, 'password': PASSWORD}), 404, 'invalid_token')
    assert_still_pending(pending.user)


def test_walk_in_and_verification_links_are_not_interchangeable(post, pending):
    walk_in = User.objects.create_user('walkin-abc', account_status='walk_in')
    walk_in_link = {'user_id': walk_in.pk, 'token': walk_in.generate_activation_token()}
    assert_error(post('verify-email', {**walk_in_link, 'password': PASSWORD}), 404, 'invalid_token')
    body = {**pending.link, 'email': 'pirate@example.com', 'password': NEW_PASSWORD}
    assert post('activate', body).status_code == 400
    assert_still_pending(pending.user)


def test_verify_email_already_active_rejected(post, pending):
    body = {**pending.link, 'password': PASSWORD}
    assert post('verify-email', body).status_code == 200
    assert_error(post('verify-email', body), 400, 'already_active')


def test_page_verifies_email_with_csrf_checks_on(pending):
    browser = DjangoClient(enforce_csrf_checks=True)
    page = browser.get(pending.url)
    assert page.status_code == 200
    assert page['Referrer-Policy'] == 'same-origin'
    assert 'no-store' in page['Cache-Control']
    assert_still_pending(pending.user)

    assert browser.post(pending.url, {'password': PASSWORD}).status_code == 403
    csrf = re.search(r'name="csrfmiddlewaretoken" value="(\w+)"', page.content.decode())[1]
    wrong = browser.post(pending.url, {'password': 'mauvais', 'csrfmiddlewaretoken': csrf})
    assert wrong.status_code == 401
    assert 'Mot de passe incorrect' in wrong.content.decode()
    done = browser.post(pending.url, {'password': PASSWORD, 'csrfmiddlewaretoken': csrf})
    assert 'Email vérifié' in done.content.decode()
    pending.user.refresh_from_db()
    assert pending.user.account_status == 'active'


def test_page_with_bad_link_shows_no_form():
    for query in ('', '?token=x&user_id=abc', f'?token=x&user_id={"9" * 40}'):
        page = DjangoClient().get(f'/api/auth/verify-email/page/{query}')
        assert page.status_code == 404
        assert '<form' not in page.content.decode()


# ─── Renvoi du lien ──────────────────────────────────────────────────────────

def test_resend_verification_sends_new_token(post, pending, outbox):
    assert post('resend-verification', {'email': EMAIL.upper()}).status_code == 200
    assert len(outbox) == 2
    new_link = last_link(outbox)
    assert_error(post('verify-email', {**pending.link, 'password': PASSWORD}), 404, 'invalid_token')
    assert post('verify-email', {**new_link, 'password': PASSWORD}).status_code == 200


def test_resend_verification_always_200_even_if_unknown_email(post, pending, outbox):
    User.objects.create_user('active', email='active@example.com')
    bodies = [{'email': EMAIL}, {'email': 'inconnu@example.com'}, {'email': 'active@example.com'}, {'email': 'x'}, {}]
    responses = [post('resend-verification', body) for body in bodies]
    assert {r.status_code for r in responses} == {200}
    assert len({r.content for r in responses}) == 1
    # Inscription + renvoi au seul compte en attente.
    assert [to for to, _, _ in outbox] == [EMAIL, EMAIL]


def test_resend_verification_rate_limited_5_per_hour(post, pending, outbox):
    responses = [post('resend-verification', {'email': EMAIL}) for _ in range(7)]
    # Toujours 200 : un 429 révélerait que le compte existe.
    assert {r.status_code for r in responses} == {200}
    assert len(outbox) == 1 + 5
    # Un renvoi refusé ne doit pas invalider le dernier lien reçu.
    assert post('verify-email', {**last_link(outbox), 'password': PASSWORD}).status_code == 200


# ─── Connexion, Google, mot de passe oublié ──────────────────────────────────

def test_login_rejects_pending_verification_403_with_code(post, pending):
    response = login(post)
    assert_error(response, 403, 'email_not_verified')
    assert response.json()['email'] == EMAIL
    assert 'access' not in response.json()
    # Un mauvais mot de passe ne révèle pas le statut du compte.
    assert login(post, 'mauvais').status_code == 401


def test_login_still_works_for_existing_active_user(post):
    User.objects.create_user('lucas', email=EMAIL, password=PASSWORD)
    assert 'access' in login(post).json()


def google_login(post, monkeypatch):
    monkeypatch.setattr(views, 'verify_google_id_token', lambda token: {'email': EMAIL})
    return post('oauth-login', {'id_token': 'x'})


def test_google_oauth_activates_pending_and_disables_password(post, pending, monkeypatch):
    assert 'access' in google_login(post, monkeypatch).json()
    pending.user.refresh_from_db()
    assert pending.user.account_status == 'active'
    assert not pending.user.has_usable_password()
    assert pending.user.activation_token is None
    assert login(post).status_code == 401
    assert User.objects.count() == 1


def test_google_oauth_keeps_password_of_active_user(post, monkeypatch):
    User.objects.create_user('lucas', email=EMAIL, password=PASSWORD)
    assert google_login(post, monkeypatch).status_code == 200
    assert login(post).status_code == 200


def test_password_reset_activates_pending(post, pending):
    response = post('password-reset/confirm', {
        'uid': urlsafe_base64_encode(force_bytes(pending.user.pk)),
        'token': views.password_reset_token_generator.make_token(pending.user),
        'new_password': NEW_PASSWORD,
    })
    assert response.status_code == 200
    pending.user.refresh_from_db()
    assert pending.user.account_status == 'active'
    assert pending.user.activation_token is None
    assert login(post, PASSWORD).status_code == 401
    assert login(post, NEW_PASSWORD).status_code == 200
