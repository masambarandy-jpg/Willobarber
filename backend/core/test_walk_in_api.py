import re
from datetime import date, datetime, time, timedelta
from unittest import mock
from unittest.mock import Mock
from urllib.parse import parse_qs, urlparse

import pytest
from django.contrib.auth import authenticate
from django.db import IntegrityError
from django.test import Client as DjangoClient
from django.utils import timezone
from rest_framework.test import APIClient

from cart.models import Cart, CartItem
from core import walk_in
from core.models import Barbershop, Reservation, Service, User
from core.recommendations import SALON_TZ, salon_now

pytestmark = pytest.mark.django_db

QUICK = '/api/reservations/quick-create/'
ACTIVATE = '/api/auth/activate/'
PAGE = '/api/auth/activate/page/'
PASSWORD = 'Ciseaux-Dorés-2026'


def api_for(user=None):
    api = APIClient()
    if user:
        api.force_authenticate(user)
    return api


@pytest.fixture
def willo():
    return User.objects.create_user('willo', first_name='Willo', role='admin', phone='0470 00 00 01')


@pytest.fixture
def service(willo):
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=willo)
    return Service.objects.create(name='Coupe', price=20, duration=30, barbershop=shop)


@pytest.fixture
def payload(service):
    return {
        'first_name': 'Lucas', 'phone': '0470 11 22 33', 'service_id': service.id,
        'date': (salon_now().date() + timedelta(days=3)).isoformat(), 'time': '14:30',
    }


@pytest.fixture
def walk_in_client():
    return User.objects.create_user(
        'walkin-abc', first_name='Lucas', phone='0470 11 22 33', account_status='walk_in', loyalty_points=40,
    )


@pytest.fixture
def twilio(settings, monkeypatch):
    settings.TWILIO_ACCOUNT_SID = settings.TWILIO_AUTH_TOKEN = 'x'
    settings.TWILIO_PHONE_NUMBER = '+3200000000'
    client = Mock()
    monkeypatch.setattr('core.sms.Client', Mock(return_value=client))
    return client.messages.create


@pytest.fixture
def outbox(monkeypatch):
    send = Mock()
    monkeypatch.setattr(walk_in, 'send_html_email', send)
    return send


def quick(user, payload, **changes):
    return api_for(user).post(QUICK, {**payload, **changes}, format='json')


def assert_error(response, status, code):
    assert (response.status_code, response.json().get('code')) == (status, code), response.content


def assert_nothing_created():
    assert not User.objects.filter(username__startswith='walkin-').exists()
    assert not Reservation.objects.exists()


# ─── quick-create ────────────────────────────────────────────────────────────

def test_quick_create_publishes_walkin_added_sse(willo, payload, django_capture_on_commit_callbacks):
    with mock.patch('core.sse.publish') as publish:
        with django_capture_on_commit_callbacks(execute=True):
            response = quick(willo, payload)
    assert response.status_code == 201
    reservation = Reservation.objects.get()
    # Le signal post_save publie 'new_reservation' (notification « Nouveau
    # rendez-vous ») et la vue publie 'walkin_added' en sus : le dashboard
    # peut distinguer un RDV pris par un client en ligne d'un ajout manuel.
    events = [call.args[0] for call in publish.call_args_list]
    assert 'walkin_added' in events
    walkin_payload = next(call.args[1] for call in publish.call_args_list if call.args[0] == 'walkin_added')
    assert walkin_payload['reservation_id'] == reservation.id
    assert (walkin_payload['status'], walkin_payload['payment_status']) == ('confirmed', 'unpaid')
    assert walkin_payload['client_name'] == 'Lucas'


def test_quick_create_new_client(willo, payload):
    response = quick(willo, payload)
    assert response.status_code == 201
    reservation = Reservation.objects.get()
    client = reservation.user
    assert response.json() == {
        'reservation_id': reservation.id, 'user_id': client.id, 'user_first_name': 'Lucas',
        'user_was_existing': False, 'user_account_status': 'walk_in',
    }
    assert (client.phone, client.phone_e164) == ('0470 11 22 33', '+32470112233')
    assert (client.email, client.role) == ('', 'client')
    assert re.fullmatch(r'walkin-[0-9a-f]{12}', client.username)
    assert not client.has_usable_password()
    assert (reservation.status, reservation.payment_status, reservation.barber) == ('confirmed', 'unpaid', 'Willo')
    assert reservation.time == time(14, 30)


def test_points_go_to_client_and_cancellation_is_neutral(willo, payload):
    reservation_id = quick(willo, payload).json()['reservation_id']
    client = Reservation.objects.get().user
    willo.refresh_from_db()
    assert (client.loyalty_points, willo.loyalty_points) == (40, 0)

    response = api_for(willo).post(
        f'/api/reservations/{reservation_id}/cancel-by-barber/', {'reason': 'client_requested'}, format='json')
    assert response.status_code == 200
    client.refresh_from_db()
    assert client.loyalty_points == 0


def test_quick_create_reuses_client_whatever_phone_format(willo, payload):
    client = User.objects.create_user('lucas@example.com', first_name='Lucas', phone='+32470112233')
    response = quick(willo, payload, first_name=' LUCAS ')
    assert response.status_code == 201
    body = response.json()
    assert (body['user_id'], body['user_was_existing'], body['user_account_status']) == (client.id, True, 'active')


def test_name_mismatch_requires_confirmation(willo, payload):
    client = User.objects.create_user('sam', first_name='Sam', last_name='Diop', phone='0470112233')
    response = quick(willo, payload)
    assert_error(response, 409, 'name_mismatch')
    assert (response.json()['existing_first_name'], response.json()['existing_last_name']) == ('Sam', 'Diop')
    assert not Reservation.objects.exists()

    response = quick(willo, payload, confirm_existing=True)
    assert response.status_code == 201
    assert response.json()['user_id'] == client.id
    client.refresh_from_db()
    assert client.first_name == 'Sam'


@pytest.mark.parametrize('known, typed', [('Jean-Noël', 'jean noel'), ('Zoé', 'ZOE')])
def test_accents_and_hyphens_are_not_a_mismatch(willo, payload, known, typed):
    User.objects.create_user('c', first_name=known, phone='0470112233')
    assert quick(willo, payload, first_name=typed).status_code == 201


@pytest.mark.parametrize('fields', [{'role': 'admin'}, {'role': 'barber'}, {'is_superuser': True}, {'is_staff': True}])
def test_staff_phone_is_refused_even_when_confirmed(willo, payload, fields):
    User.objects.create_user('membre', first_name='Lucas', phone='0470112233', **fields)
    assert_error(quick(willo, payload, confirm_existing=True), 400, 'staff_phone')
    assert not Reservation.objects.exists()


def test_client_deleted_by_salon_is_restored(willo, payload):
    client = User.objects.create_user('lucas', first_name='Lucas', phone='0470112233')
    assert api_for(willo).delete(f'/api/clients/{client.pk}/').status_code == 204
    assert quick(willo, payload).json()['user_id'] == client.id
    client.refresh_from_db()
    assert (client.is_deleted, client.deleted_at) == (False, None)


def test_refused_booking_does_not_restore_client(willo, payload):
    client = User.objects.create_user('sam', first_name='Sam', phone='0470112233', is_deleted=True)
    assert_error(quick(willo, payload), 409, 'name_mismatch')
    client.refresh_from_db()
    assert client.is_deleted


def test_slot_taken(willo, payload, service):
    Reservation.objects.create(
        user=willo, service=service, date=date.fromisoformat(payload['date']), time=time(14, 30),
        barber='Willo', status='confirmed')
    assert_error(quick(willo, payload), 409, 'slot_taken')
    assert_error(quick(willo, payload, time='14:30:20'), 409, 'slot_taken')
    assert not User.objects.filter(account_status='walk_in').exists()
    assert quick(willo, payload, barber='Malik').status_code == 201


def test_slot_held_by_a_cart(willo, payload, service):
    buyer = User.objects.create_user('buyer')
    cart = Cart.objects.create(user=buyer, expires_at=timezone.now() + timedelta(minutes=10))
    CartItem.objects.create(
        cart=cart, service=service, barber='Willo', date=payload['date'], time='14:30', is_held=True,
        price_at_add=20)
    assert_error(quick(willo, payload), 409, 'slot_taken')
    assert_nothing_created()


def test_concurrent_booking_rolls_back_new_client(willo, payload, monkeypatch):
    # La course : le créneau est pris entre la vérification et l'insertion.
    monkeypatch.setattr(Reservation.objects, 'create', Mock(side_effect=IntegrityError))
    assert_error(quick(willo, payload), 409, 'slot_taken')
    assert_nothing_created()


def test_unexpected_failure_rolls_everything_back(willo, payload, monkeypatch):
    monkeypatch.setattr(walk_in.fidelity, 'award_reservation_points', Mock(side_effect=RuntimeError))
    with pytest.raises(RuntimeError):
        quick(willo, payload)
    assert_nothing_created()


def test_outside_opening_hours_is_allowed(willo, payload):
    assert quick(willo, payload, time='06:00').status_code == 201


def test_started_slot_today_is_allowed_but_past_date_is_not(willo, payload, monkeypatch):
    monkeypatch.setattr(walk_in, 'salon_now', lambda: datetime(2026, 12, 22, 14, 40, tzinfo=SALON_TZ))
    assert quick(willo, payload, date='2026-12-22').status_code == 201
    assert_error(quick(willo, payload, date='2026-12-21'), 400, 'past_date')


@pytest.mark.parametrize('changes, status, code', [
    ({'phone': '06 45 78 29 70'}, 400, 'invalid_phone'),
    ({'phone': 'abc'}, 400, 'invalid_phone'),
    ({'service_id': 999999}, 404, 'service_not_found'),
    ({'first_name': ''}, 400, 'invalid_data'),
    ({'barber': 'Inconnu'}, 400, 'invalid_data'),
    ({'date': 'demain'}, 400, 'invalid_data'),
])
def test_quick_create_errors(willo, payload, changes, status, code):
    assert_error(quick(willo, payload, **changes), status, code)
    assert_nothing_created()


def test_barber_role_must_name_an_agenda(payload):
    malik = User.objects.create_user('malik', role='barber')
    assert_error(quick(malik, payload), 400, 'barber_required')
    assert quick(malik, payload, barber='Malik').status_code == 201


def test_staff_endpoints_are_forbidden_to_others(payload, walk_in_client):
    link = f'/api/clients/{walk_in_client.pk}/send-activation-link/'
    for url in (QUICK, link):
        assert api_for().post(url, payload, format='json').status_code == 401
        assert api_for(User.objects.create_user(f'c{len(url)}')).post(url, payload, format='json').status_code == 403


def test_planning_shows_name_instead_of_username(willo, payload):
    quick(willo, payload)
    assert api_for(willo).get('/api/reservations/').json()[0]['client_display_name'] == 'Lucas'


# ─── send-activation-link ────────────────────────────────────────────────────

def send_link(willo, client, **body):
    return api_for(willo).post(f'/api/clients/{client.pk}/send-activation-link/', body, format='json')


def test_link_by_email_opens_the_activation_page(willo, walk_in_client, outbox, twilio):
    response = send_link(willo, walk_in_client, email='lucas@example.com')
    assert response.status_code == 200
    body = response.json()
    assert (body['activation_link_sent'], body['channel']) == (True, 'email')
    assert timedelta(days=6, hours=23) < datetime.fromisoformat(body['expires_at']) - timezone.now() <= timedelta(days=7)
    twilio.assert_not_called()

    to, subject, html = outbox.call_args.args
    assert (to, subject) == ('lucas@example.com', 'Activez votre compte WilloBarber')
    url = re.search(r'href="(https://[^"]+activate[^"]+)"', html).group(1).replace('&amp;', '&')
    parts = urlparse(url)
    assert parts.path == PAGE
    walk_in_client.refresh_from_db()
    assert User.hash_activation_token(parse_qs(parts.query)['token'][0]) == walk_in_client.activation_token
    assert walk_in_client.email == ''
    assert DjangoClient().get(f'{parts.path}?{parts.query}').status_code == 200


def test_link_by_sms_without_email(willo, walk_in_client, twilio, outbox):
    body = send_link(willo, walk_in_client).json()
    assert (body['activation_link_sent'], body['channel']) == (True, 'sms')
    assert twilio.call_args.kwargs['to'] == '+32470112233'
    assert 'https://' in twilio.call_args.kwargs['body']
    outbox.assert_not_called()


def test_nothing_sent_is_reported(willo, walk_in_client, settings, outbox, twilio):
    outbox.side_effect = RuntimeError
    twilio.side_effect = RuntimeError
    for body in ({'email': 'lucas@example.com'}, {}):
        response = send_link(willo, walk_in_client, **body)
        assert response.status_code == 200
        assert (response.json()['activation_link_sent'], response.json()['channel']) == (False, None)
    settings.TWILIO_ACCOUNT_SID = None
    assert send_link(willo, walk_in_client).json()['channel'] is None


def test_link_errors(willo, walk_in_client):
    active = User.objects.create_user('actif')
    deleted = User.objects.create_user('parti', account_status='walk_in', is_deleted=True)
    assert_error(send_link(willo, active), 400, 'already_active')
    assert_error(send_link(willo, deleted), 404, 'client_not_found')
    assert_error(send_link(willo, willo), 404, 'client_not_found')
    assert_error(send_link(willo, Mock(pk=999999)), 404, 'client_not_found')
    assert_error(send_link(willo, walk_in_client, email='pas-un-email'), 400, 'invalid_data')


# ─── activate ────────────────────────────────────────────────────────────────

def activate(client, token, **changes):
    body = {'user_id': client.pk, 'token': token, 'email': 'lucas@example.com', 'password': PASSWORD, **changes}
    return api_for().post(ACTIVATE, body, format='json')


def assert_still_walk_in(client):
    client.refresh_from_db()
    assert client.is_walk_in()
    assert client.email == ''
    assert client.username == 'walkin-abc'


def test_activate_then_login(walk_in_client):
    response = activate(walk_in_client, walk_in_client.generate_activation_token())
    assert response.status_code == 200
    assert response.json() == {
        'activated': True, 'user_id': walk_in_client.pk,
        'message': 'Compte activé. Vous pouvez maintenant vous connecter.',
    }
    walk_in_client.refresh_from_db()
    assert walk_in_client.account_status == 'active'
    assert walk_in_client.email == walk_in_client.username == 'lucas@example.com'
    assert walk_in_client.activation_token is None
    assert walk_in_client.loyalty_points == 40
    login = api_for().post('/api/auth/login/', {'username': 'lucas@example.com', 'password': PASSWORD}, format='json')
    assert login.status_code == 200


def test_login_ignores_email_case(walk_in_client):
    activate(walk_in_client, walk_in_client.generate_activation_token(), email='Lucas@Example.com')

    def login(username, password=PASSWORD):
        return api_for().post('/api/auth/login/', {'username': username, 'password': password}, format='json').status_code

    assert login('Lucas@Example.com') == login('lucas@example.com') == 200
    assert login('lucas@example.com', 'faux') == 401
    # Deux comptes historiques ne différant que par la casse : jamais de devinette.
    User.objects.create_user('LUCAS@example.com', password='Autre-Secret-2026')
    assert login('lucas@example.com') == 401
    assert login('Lucas@Example.com') == 200


def test_link_works_only_once(walk_in_client):
    token = walk_in_client.generate_activation_token()
    activate(walk_in_client, token)
    assert_error(activate(walk_in_client, token, password='Autre-Secret-2026'), 400, 'already_active')
    assert authenticate(username='lucas@example.com', password=PASSWORD)


def test_invalid_expired_replaced_or_unknown_link(walk_in_client):
    old = walk_in_client.generate_activation_token()
    token = walk_in_client.generate_activation_token()
    assert_error(activate(walk_in_client, 'faux'), 400, 'invalid_token')
    assert_error(activate(walk_in_client, old), 400, 'invalid_token')
    assert_error(activate(walk_in_client, walk_in_client.activation_token), 400, 'invalid_token')
    assert_error(activate(walk_in_client, token, user_id=999999), 400, 'invalid_token')
    User.objects.filter(pk=walk_in_client.pk).update(activation_token_expires_at=timezone.now())
    assert_error(activate(walk_in_client, token), 400, 'invalid_token')
    assert_still_walk_in(walk_in_client)


def test_account_without_link_cannot_be_activated(walk_in_client):
    assert_error(activate(walk_in_client, 'x'), 400, 'invalid_token')


def test_activation_errors_keep_the_link_usable(walk_in_client):
    User.objects.create_user('Pris@example.com', email='Pris@example.com')
    token = walk_in_client.generate_activation_token()
    assert_error(activate(walk_in_client, token, email='pris@example.com'), 400, 'email_taken')
    weak = activate(walk_in_client, token, password='12345678')
    assert_error(weak, 400, 'weak_password')
    assert 'mot de passe' in weak.json()['error']
    assert_error(activate(walk_in_client, token, password='lucas@example.com'), 400, 'weak_password')
    assert_error(activate(walk_in_client, token, email='x'), 400, 'invalid_data')
    assert_still_walk_in(walk_in_client)
    assert activate(walk_in_client, token).status_code == 200


def test_activation_rolls_back_email_if_last_step_fails(walk_in_client, monkeypatch):
    token = walk_in_client.generate_activation_token()
    monkeypatch.setattr(User, 'activate', Mock(side_effect=RuntimeError))
    with pytest.raises(RuntimeError):
        activate(walk_in_client, token)
    assert_still_walk_in(walk_in_client)


# ─── page HTML ───────────────────────────────────────────────────────────────

def page_url(client, token):
    return f'{PAGE}?token={token}&user_id={client.pk}'


def test_page_activates_account_with_csrf_checks_on(walk_in_client):
    browser = DjangoClient(enforce_csrf_checks=True)
    url = page_url(walk_in_client, walk_in_client.generate_activation_token())
    page = browser.get(url)
    assert page.status_code == 200
    assert 'Bonjour Lucas' in page.content.decode()
    # 'no-referrer' donnerait « Origin: null » dans un vrai navigateur, donc un 403.
    assert page['Referrer-Policy'] == 'same-origin'
    assert 'no-store' in page['Cache-Control']
    assert_still_walk_in(walk_in_client)

    form = {'email': 'lucas@example.com', 'password': PASSWORD, 'password2': PASSWORD}
    assert browser.post(url, form).status_code == 403
    assert_still_walk_in(walk_in_client)

    form['csrfmiddlewaretoken'] = re.search(r'name="csrfmiddlewaretoken" value="(\w+)"', page.content.decode())[1]
    wrong = browser.post(url, {**form, 'password2': 'autre'})
    assert wrong.status_code == 400
    assert 'ne correspondent pas' in wrong.content.decode()
    assert 'value="lucas@example.com"' in wrong.content.decode()
    assert browser.post(url, {**form, 'email': 'x'}).status_code == 400

    done = browser.post(url, form)
    assert done.status_code == 200
    assert 'Compte activé' in done.content.decode()
    assert authenticate(username='lucas@example.com', password=PASSWORD)
    assert 'déjà actif' in browser.get(url).content.decode()


def test_page_with_bad_link_shows_no_form(walk_in_client):
    for url in (PAGE, page_url(walk_in_client, 'faux'), f'{PAGE}?token=x&user_id=abc', f'{PAGE}?token=x&user_id={"9" * 40}'):
        page = DjangoClient().get(url)
        assert page.status_code == 400
        assert 'Lien invalide ou expiré' in page.content.decode()
        assert '<form' not in page.content.decode()


def test_page_escapes_client_name(walk_in_client):
    User.objects.filter(pk=walk_in_client.pk).update(first_name='<script>x</script>')
    walk_in_client.refresh_from_db()
    page = DjangoClient().get(page_url(walk_in_client, walk_in_client.generate_activation_token()))
    assert '<script>' not in page.content.decode()
