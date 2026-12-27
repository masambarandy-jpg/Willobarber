"""Tests Willo. Aucun appel réel à l'API Anthropic : le SDK est toujours mocké."""
import inspect
import json
from datetime import datetime, time as time_cls, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest import mock

import anthropic
import httpx
import pytest
import stripe
from anthropic.types import Message, TextBlock, ToolUseBlock, Usage
from django.core.cache import cache
from django.core.management import call_command
from django.utils import timezone
from rest_framework.test import APIClient

from cart.models import Cart, CartItem
from core.models import (
    Barber, Barbershop, BarberLeave, ClosedPeriod, Notification, Reservation, Service, User, WaitlistEntry,
    WilloConversation, WilloMessage,
)
from core.recommendations import SALON_TZ, salon_now
from core.willo import chat, tools
from core.willo.chat import build_history
from core.willo import client as willo_client
from core.willo.client import WilloAPIError, WilloConfigError, call_willo
from core.willo.system_prompt import SYSTEM_PROMPT, build_system, format_date_fr
from core.willo.tools import TOOL_HANDLERS, TOOLS, run_tool

TEST_KEY = 'sk-ant-test-not-a-real-key'
SYSTEM = 'Tu es Willo.'
MESSAGES = [{'role': 'user', 'content': 'Bonjour'}]


@pytest.fixture(autouse=True)
def fresh_client(settings):
    """Chaque test repart sans client SDK en cache, avec une fausse clé."""
    settings.ANTHROPIC_API_KEY = TEST_KEY
    settings.WILLO_MODEL = 'claude-haiku-4-5-20251001'
    willo_client._client = willo_client._client_key = None
    yield
    willo_client._client = willo_client._client_key = None


@pytest.fixture
def sdk():
    """Remplace anthropic.Anthropic : renvoie l'instance mockée."""
    with mock.patch.object(willo_client.anthropic, 'Anthropic') as cls:
        yield cls.return_value


def _http_response(status):
    request = httpx.Request('POST', 'https://api.anthropic.com/v1/messages')
    return httpx.Response(status, request=request)


def _message(text='Bonjour Randy, que puis-je faire pour vous ?'):
    return Message(
        id='msg_test', type='message', role='assistant', model='claude-haiku-4-5-20251001',
        content=[TextBlock(type='text', text=text)],
        stop_reason='end_turn', stop_sequence=None,
        usage=Usage(input_tokens=10, output_tokens=12),
    )


# ─── Client ──────────────────────────────────────────────────────────────────

def test_client_raises_config_error_if_no_api_key(settings, sdk):
    settings.ANTHROPIC_API_KEY = None
    with pytest.raises(WilloConfigError) as exc:
        call_willo(MESSAGES, [], SYSTEM)
    assert exc.value.code == 'config_error'
    assert exc.value.user_message
    sdk.messages.create.assert_not_called()


def test_call_willo_returns_structured_response(sdk):
    sdk.messages.create.return_value = _message()
    tools = [{'name': 'list_services', 'description': 'x', 'input_schema': {'type': 'object', 'properties': {}}}]

    response = call_willo(MESSAGES, tools, SYSTEM)

    assert response.stop_reason == 'end_turn'
    assert response.content[0].type == 'text'
    assert response.content[0].text.startswith('Bonjour Randy')
    kwargs = sdk.messages.create.call_args.kwargs
    assert kwargs['model'] == 'claude-haiku-4-5-20251001'
    assert kwargs['messages'] == MESSAGES
    assert kwargs['tools'] == tools
    assert kwargs['system'] == SYSTEM


def test_client_is_built_with_timeout_and_light_retry():
    with mock.patch.object(willo_client.anthropic, 'Anthropic') as cls:
        cls.return_value.messages.create.return_value = _message()
        call_willo(MESSAGES, [], SYSTEM)
        call_willo(MESSAGES, [], SYSTEM)
    cls.assert_called_once_with(
        api_key=TEST_KEY, timeout=willo_client.REQUEST_TIMEOUT_SECONDS, max_retries=willo_client.MAX_RETRIES,
    )


def test_call_willo_handles_rate_limit(sdk):
    sdk.messages.create.side_effect = anthropic.RateLimitError(
        'rate limited', response=_http_response(429), body=None,
    )
    with pytest.raises(WilloAPIError) as exc:
        call_willo(MESSAGES, [], SYSTEM)
    assert exc.value.code == 'rate_limited'
    assert exc.value.status_code == 429
    assert exc.value.retryable is True
    assert 'minute' in exc.value.user_message


def test_call_willo_handles_timeout(sdk):
    sdk.messages.create.side_effect = anthropic.APITimeoutError(
        request=httpx.Request('POST', 'https://api.anthropic.com/v1/messages'),
    )
    with pytest.raises(WilloAPIError) as exc:
        call_willo(MESSAGES, [], SYSTEM)
    assert exc.value.code == 'timeout'


def test_call_willo_handles_network_error(sdk):
    sdk.messages.create.side_effect = anthropic.APIConnectionError(
        request=httpx.Request('POST', 'https://api.anthropic.com/v1/messages'),
    )
    with pytest.raises(WilloAPIError) as exc:
        call_willo(MESSAGES, [], SYSTEM)
    assert exc.value.code == 'network'


def test_call_willo_invalid_key_is_a_config_error(sdk):
    sdk.messages.create.side_effect = anthropic.AuthenticationError(
        'invalid x-api-key', response=_http_response(401), body=None,
    )
    with pytest.raises(WilloConfigError) as exc:
        call_willo(MESSAGES, [], SYSTEM)
    assert exc.value.code == 'invalid_api_key'


# ─── Prompt système ──────────────────────────────────────────────────────────

def test_system_prompt_injects_user_context():
    user = User(username='randy', first_name='Randy', email='randy@example.com')
    now = datetime(2026, 12, 20, 15, 30, tzinfo=SALON_TZ)

    blocks = build_system(user, now=now)

    # Bloc fixe inchangé (préfixe stable), contexte dans le second bloc.
    assert blocks[0]['text'] == SYSTEM_PROMPT
    context = blocks[1]['text']
    assert 'Randy' in context
    assert 'randy@example.com' in context
    assert 'dimanche 20 décembre 2026' in context
    assert '2026-12-20' in context
    assert 'français' in context


def test_system_prompt_falls_back_to_username_and_handles_missing_email():
    user = User(username='client42', first_name='', email='')
    context = build_system(user, now=datetime(2026, 3, 2, 11, 0, tzinfo=SALON_TZ))[1]['text']
    assert 'client42' in context
    assert 'non renseigné' in context
    assert 'lundi 2 mars 2026' in context


def test_format_date_fr_is_locale_independent():
    assert format_date_fr(datetime(2026, 8, 15).date()) == 'samedi 15 août 2026'


# ─── Outils ──────────────────────────────────────────────────────────────────

def next_weekday(weekday, weeks_ahead=1):
    """Prochain jour donné (lundi = 0), au moins `weeks_ahead` semaines plus tard."""
    today = salon_now().date()
    start = today + timedelta(days=7 * weeks_ahead)
    return start + timedelta(days=(weekday - start.weekday()) % 7)



@pytest.fixture
def salon(db):
    """Équipe et catalogue maîtrisés (les migrations en créent déjà)."""
    Barber.objects.all().delete()
    Service.objects.all().delete()
    owner = User.objects.create_user(username='owner', password='x', role='admin')
    shop = Barbershop.objects.create(name='WilloBarber', address='Bruxelles', phone='0', owner=owner)
    Barber.objects.create(name='Willo Diallo', role='Fondateur & Master Barber', status='Actif')
    Barber.objects.create(name='Malik Haddad', role='Barbier Senior', status='Actif')
    Barber.objects.create(name='Idris Camara', role='Barbier & Coloriste', status='Absent')
    return {
        'coupe': Service.objects.create(name='Coupe', category='coupe_homme', price=Decimal('25'), duration=30, barbershop=shop),
        'degrade': Service.objects.create(name='Dégradé', category='coupe_homme', price=Decimal('30'), duration=45, barbershop=shop),
        'barbe': Service.objects.create(name='Taille de barbe', category='barbe', price=Decimal('15'), duration=30, barbershop=shop),
        'long': Service.objects.create(name='Coupe + couleur', category='coloration', price=Decimal('80'), duration=120, barbershop=shop),
    }


@pytest.fixture
def client_user(db):
    return User.objects.create_user(username='randy', password='x', first_name='Randy', email='randy@example.com')


@pytest.fixture
def other_user(db):
    return User.objects.create_user(username='autre', password='x', first_name='Autre')


@pytest.fixture
def tuesday():
    return next_weekday(1)


def _barber_fk(name):
    """Chantier #16 Phase 3 Commit 4 : helper tests — résout un prénom en Barber."""
    return Barber.objects.get(name__istartswith=f'{name} ')


def book(user, service, barber, day, hhmm, status='pending'):
    h, m = map(int, hhmm.split(':'))
    return Reservation.objects.create(
        user=user, service=service, barber_fk=_barber_fk(barber),
        date=day, time=time_cls(h, m), status=status,
    )


def test_list_services_groups_by_category(salon, client_user):
    result = tools.execute_list_services(client_user)
    assert [c['category'] for c in result['categories']] == ['coupe_homme', 'barbe', 'coloration']
    coupes = result['categories'][0]
    assert coupes['label'] == 'Coupe Homme'
    assert [s['name'] for s in coupes['services']] == ['Coupe', 'Dégradé']
    assert coupes['services'][0] == {'id': salon['coupe'].id, 'name': 'Coupe', 'price_eur': '25.00', 'duration_minutes': 30}
    assert result['count'] == 4


def test_list_barbers_filters_inactive(salon, client_user):
    result = tools.execute_list_barbers(client_user)
    assert [b['name'] for b in result['barbers']] == ['Willo Diallo', 'Malik Haddad']
    assert result['barbers'][1]['booking_name'] == 'Malik'


def test_get_opening_hours_returns_schedule_and_closures(db, client_user):
    today = salon_now().date()
    ClosedPeriod.objects.create(start_date=today - timedelta(days=10), end_date=today - timedelta(days=5), reason='Passé')
    upcoming = ClosedPeriod.objects.create(start_date=today + timedelta(days=3), end_date=today + timedelta(days=5), reason='Congés')

    result = tools.execute_get_opening_hours(client_user)

    monday, tuesday = result['weekly_hours'][0], result['weekly_hours'][1]
    assert monday == {'day': 'lundi', 'closed': True, 'open': None, 'close': None}
    assert tuesday == {'day': 'mardi', 'closed': False, 'open': '11:00', 'close': '21:00'}
    assert [c['reason'] for c in result['upcoming_closures']] == ['Congés']
    assert result['upcoming_closures'][0]['start_date'] == upcoming.start_date.isoformat()


def test_get_available_slots_returns_free_slots(salon, client_user, other_user, tuesday):
    book(other_user, salon['coupe'], 'Willo', tuesday, '11:00')
    result = tools.execute_get_available_slots(client_user, date=tuesday.isoformat(), barber='Willo', service_duration_minutes=30)
    times = [s['time'] for s in result['slots']]
    assert '11:00' not in times
    assert times[0] == '11:30' and times[-1] == '20:30'
    assert result['slots'][0]['barbers'] == ['Willo']


def test_get_available_slots_monday_closed(salon, client_user):
    monday = next_weekday(0)
    result = tools.execute_get_available_slots(client_user, date=monday.isoformat(), service_duration_minutes=30)
    assert result['error'] == 'closed_day'
    assert 'lundi' in result['message']


def test_get_available_slots_exceptional_closure(salon, client_user, tuesday):
    ClosedPeriod.objects.create(start_date=tuesday, end_date=tuesday, reason='Travaux')
    result = tools.execute_get_available_slots(client_user, date=tuesday.isoformat(), service_duration_minutes=30)
    assert result['error'] == 'closed_day'
    assert 'Travaux' in result['message']


def test_get_available_slots_excludes_held_cart_slots(salon, client_user, other_user, tuesday):
    cart = Cart.objects.create(user=other_user, status=Cart.STATUS_CHECKOUT, expires_at=timezone.now() + timedelta(minutes=10))
    CartItem.objects.create(cart=cart, service=salon['coupe'], barber_fk=_barber_fk('Willo'), date=tuesday, time=time_cls(14, 0),
                            price_at_add=Decimal('25'), is_held=True)

    result = tools.execute_get_available_slots(client_user, date=tuesday.isoformat(), barber='Willo', service_duration_minutes=30)
    assert '14:00' not in [s['time'] for s in result['slots']]

    # Le panier du client lui-même ne lui bloque pas le créneau.
    own = tools.execute_get_available_slots(other_user, date=tuesday.isoformat(), barber='Willo', service_duration_minutes=30)
    assert '14:00' in [s['time'] for s in own['slots']]


def test_get_available_slots_excludes_past_dates(salon, client_user):
    yesterday = salon_now().date() - timedelta(days=1)
    result = tools.execute_get_available_slots(client_user, date=yesterday.isoformat(), service_duration_minutes=30)
    assert result['error'] == 'past_date'


def test_get_available_slots_respects_service_duration(salon, client_user, tuesday):
    result = tools.execute_get_available_slots(client_user, date=tuesday.isoformat(), barber='Willo', service_duration_minutes=120)
    times = [s['time'] for s in result['slots']]
    # Fermeture à 21:00 : une prestation de 2 h commence au plus tard à 19:00.
    assert times[-1] == '19:00'
    assert '19:30' not in times


def test_get_available_slots_any_barber_skips_inactive_and_on_leave(salon, client_user, other_user, tuesday):
    BarberLeave.objects.create(barber_fk=_barber_fk('Malik'), start_date=tuesday, end_date=tuesday)
    book(other_user, salon['coupe'], 'Willo', tuesday, '12:00', status='pending_payment')
    result = tools.execute_get_available_slots(client_user, date=tuesday.isoformat(), barber='any', service_duration_minutes=30)
    assert result['barbers_on_leave'] == ['Malik']
    assert all(s['barbers'] == ['Willo'] for s in result['slots'])  # Idris est Absent
    # Une pré-réservation non payée occupe le créneau.
    assert '12:00' not in [s['time'] for s in result['slots']]


def test_get_available_slots_unknown_barber(salon, client_user, tuesday):
    result = tools.execute_get_available_slots(client_user, date=tuesday.isoformat(), barber='Jean', service_duration_minutes=30)
    assert result['error'] == 'unknown_barber'


def test_get_my_upcoming_appointments_future_only(salon, client_user, other_user, tuesday):
    past = salon_now().date() - timedelta(days=3)
    book(client_user, salon['coupe'], 'Willo', past, '11:00')
    upcoming = book(client_user, salon['coupe'], 'Willo', tuesday, '15:00')
    book(client_user, salon['coupe'], 'Willo', tuesday, '16:00', status='cancelled_client')
    book(other_user, salon['coupe'], 'Malik', tuesday, '15:00')

    result = tools.execute_get_my_upcoming_appointments(client_user)

    assert [a['reservation_id'] for a in result['appointments']] == [upcoming.id]
    assert result['appointments'][0]['service'] == 'Coupe'


def test_get_my_upcoming_appointments_ordered_chronologically(salon, client_user, tuesday):
    later = book(client_user, salon['coupe'], 'Willo', tuesday + timedelta(days=7), '11:00')
    second = book(client_user, salon['coupe'], 'Willo', tuesday, '17:00', status='pending_payment')
    first = book(client_user, salon['coupe'], 'Malik', tuesday, '12:00')
    result = tools.execute_get_my_upcoming_appointments(client_user)
    assert [a['reservation_id'] for a in result['appointments']] == [first.id, second.id, later.id]
    assert result['appointments'][1]['status'] == 'pending_payment'


def test_get_my_upcoming_appointments_max_10(salon, client_user, tuesday):
    for i in range(12):
        book(client_user, salon['coupe'], 'Willo', tuesday, f"{11 + i // 2:02d}:{30 * (i % 2):02d}")
    assert tools.execute_get_my_upcoming_appointments(client_user)['count'] == 10


def _book_honored(user, service, day, hhmm, barber='Willo'):
    r = book(user, service, barber, day, hhmm, status='done')
    r.checked_in = True
    r.save()
    return r


def test_get_client_usual_service_returns_most_frequent(salon, client_user, other_user, tuesday):
    past_start = salon_now().date() - timedelta(days=60)
    # 6 Coupe + 4 Dégradé pour le client ; les RDV d'un autre client ne comptent pas.
    for i in range(6):
        _book_honored(client_user, salon['coupe'], past_start + timedelta(days=i), '15:00')
    for i in range(4):
        _book_honored(client_user, salon['degrade'], past_start + timedelta(days=10 + i), '16:00')
    _book_honored(other_user, salon['barbe'], past_start, '12:00')
    # Un RDV à venir non honoré ne doit pas compter.
    book(client_user, salon['barbe'], 'Willo', tuesday, '11:00', status='pending')

    result = tools.execute_get_client_usual_service(client_user)

    usual = result['usual_service']
    assert usual['id'] == salon['coupe'].id
    assert usual['name'] == 'Coupe'
    assert usual['price_eur'] == '25.00'
    assert usual['duration_minutes'] == 30
    assert usual['frequency'] == '6 des 10 derniers RDV'


def test_find_nearest_slots_tool_returns_sorted_alternatives(salon, client_user, other_user, tuesday):
    book(other_user, salon['coupe'], 'Willo', tuesday, '15:00')
    result = tools.execute_find_nearest_slots(
        client_user,
        service_id=salon['coupe'].id,
        datetime=f"{tuesday.isoformat()} 15:00",
        barber='Willo',
        count=3,
    )
    assert 'error' not in result
    assert len(result['slots']) == 3
    assert all(s['barber'] == 'Willo' for s in result['slots'])
    assert result['slots'][0]['delta_minutes'] == 30


def test_find_nearest_slots_tool_rejects_bad_datetime(salon, client_user):
    result = tools.execute_find_nearest_slots(
        client_user, service_id=salon['coupe'].id, datetime='bogus',
    )
    assert result['error'] == 'invalid_datetime'


def test_get_client_usual_service_returns_none_when_insufficient_history(salon, client_user):
    past = salon_now().date() - timedelta(days=30)
    assert tools.execute_get_client_usual_service(client_user) == {'usual_service': None}
    _book_honored(client_user, salon['coupe'], past, '15:00')
    assert tools.execute_get_client_usual_service(client_user) == {'usual_service': None}


def _create(user, service, barber='Willo', day=None, hhmm='15:00'):
    return tools.execute_create_pending_reservation(
        user, service_id=service.id, barber=barber, date=day.isoformat(), time=hhmm,
    )


def test_create_pending_reservation_refuses_banned_user(salon, client_user, tuesday):
    client_user.is_banned = True
    client_user.ban_reason = 'No-shows répétés'
    client_user.save()
    result = _create(client_user, salon['coupe'], day=tuesday)
    assert result['error'] == 'user_banned'
    assert 'No-shows' not in result['message']  # jamais le motif
    assert not Reservation.objects.exists()


def test_create_pending_reservation_refuses_taken_slot(salon, client_user, other_user, tuesday):
    book(other_user, salon['coupe'], 'Willo', tuesday, '15:00')
    result = _create(client_user, salon['coupe'], day=tuesday)
    assert result['error'] == 'slot_taken'
    assert Reservation.objects.filter(user=client_user).count() == 0


def test_create_pending_reservation_refuses_slot_held_by_other_cart(salon, client_user, other_user, tuesday):
    cart = Cart.objects.create(user=other_user, status=Cart.STATUS_CHECKOUT, expires_at=timezone.now() + timedelta(minutes=10))
    CartItem.objects.create(cart=cart, service=salon['coupe'], barber_fk=_barber_fk('Willo'), date=tuesday, time=time_cls(15, 0),
                            price_at_add=Decimal('25'), is_held=True)
    assert _create(client_user, salon['coupe'], day=tuesday)['error'] == 'slot_taken'


def test_create_pending_reservation_any_barber_falls_back_to_next_free(salon, client_user, other_user, tuesday):
    book(other_user, salon['coupe'], 'Willo', tuesday, '15:00')
    result = _create(client_user, salon['coupe'], barber='any', day=tuesday)
    assert result['barber'] == 'Malik'


def test_create_pending_reservation_refuses_past_date(salon, client_user):
    yesterday = salon_now().date() - timedelta(days=1)
    assert _create(client_user, salon['coupe'], day=yesterday)['error'] == 'past_date'


def test_create_pending_reservation_refuses_closed_day(salon, client_user):
    result = _create(client_user, salon['coupe'], day=next_weekday(0))
    assert result['error'] == 'closed_day'
    assert not Reservation.objects.exists()


def test_create_pending_reservation_refuses_time_outside_hours(salon, client_user, tuesday):
    assert _create(client_user, salon['long'], day=tuesday, hhmm='20:00')['error'] == 'outside_opening_hours'
    assert _create(client_user, salon['coupe'], day=tuesday, hhmm='15:10')['error'] == 'outside_opening_hours'


def test_create_pending_reservation_refuses_unknown_service(salon, client_user, tuesday):
    result = tools.execute_create_pending_reservation(
        client_user, service_id=99999, barber='Willo', date=tuesday.isoformat(), time='15:00',
    )
    assert result['error'] == 'unknown_service'


def test_create_pending_reservation_refuses_unknown_barber(salon, client_user, tuesday):
    assert _create(client_user, salon['coupe'], barber='Jean', day=tuesday)['error'] == 'unknown_barber'
    assert _create(client_user, salon['coupe'], barber='Idris', day=tuesday)['error'] == 'barber_inactive'


def test_create_pending_reservation_sets_pending_payment_status(salon, client_user, tuesday):
    points_before = client_user.loyalty_points
    result = _create(client_user, salon['degrade'], barber='Malik Haddad', day=tuesday, hhmm='15:30')

    reservation = Reservation.objects.get(pk=result['reservation_id'])
    assert reservation.status == 'pending_payment'
    assert reservation.payment_status == 'unpaid'
    assert (reservation.barber, reservation.date, reservation.time) == ('Malik', tuesday, time_cls(15, 30))
    assert result['status'] == 'pending_payment' and result['price_eur'] == '30.00'
    client_user.refresh_from_db()
    assert client_user.loyalty_points == points_before  # points au paiement, pas avant


def test_create_pending_reservation_limits_unpaid_holds(salon, client_user, tuesday, settings):
    settings.WILLO_MAX_PENDING_PER_USER = 2
    assert 'reservation_id' in _create(client_user, salon['coupe'], day=tuesday, hhmm='15:00')
    assert 'reservation_id' in _create(client_user, salon['coupe'], day=tuesday, hhmm='16:00')
    assert _create(client_user, salon['coupe'], day=tuesday, hhmm='17:00')['error'] == 'too_many_pending'


def test_tools_never_raise(salon, client_user):
    assert run_tool('get_available_slots', client_user, {'date': 'demain'})['error'] == 'invalid_arguments'
    assert run_tool('get_available_slots', client_user, {'date': 'demain', 'service_duration_minutes': 30})['error'] == 'invalid_date'
    assert run_tool('list_services', client_user, {'inattendu': 1})['error'] == 'invalid_arguments'
    assert run_tool('nope', client_user, {})['error'] == 'unknown_tool'
    with mock.patch.object(tools.Service.objects, 'order_by', side_effect=RuntimeError('db down')):
        assert run_tool('list_services', client_user, {})['error'] == 'internal_error'


def test_tool_schemas_match_execute_signatures():
    assert set(TOOL_HANDLERS) == {t['name'] for t in TOOLS}
    for schema in TOOLS:
        handler = TOOL_HANDLERS[schema['name']]
        assert handler.__name__ == f"execute_{schema['name']}"
        # Première ligne de la docstring = description envoyée au modèle.
        assert handler.__doc__.splitlines()[0] == schema['description']
        params = list(inspect.signature(handler).parameters.values())
        assert params[0].name == 'user'
        params = params[1:]
        props = schema['input_schema']['properties']
        assert {p.name for p in params} == set(props), schema['name']
        required = {p.name for p in params if p.default is inspect.Parameter.empty}
        assert required == set(schema['input_schema'].get('required', [])), schema['name']


# ─── Signal : pré-réservations et dashboard coiffeur ─────────────────────────

def test_pending_payment_creation_emits_pending_sse_without_notification(
    salon, client_user, tuesday, django_capture_on_commit_callbacks,
):
    with mock.patch('core.signals.sse.publish') as publish:
        with django_capture_on_commit_callbacks(execute=True):
            result = _create(client_user, salon['coupe'], day=tuesday)
    assert result['status'] == 'pending_payment'
    # Aucune Notification tant que le paiement n'est pas confirmé (la pré-résa
    # peut expirer) — en revanche le planning coiffeur reçoit un événement
    # 'reservation_pending_created' pour afficher le créneau comme bloqué.
    assert not Notification.objects.filter(type='rdv').exists()
    publish.assert_called_once()
    event, payload = publish.call_args.args
    assert event == 'reservation_pending_created'
    assert payload['reservation_id'] == result['reservation_id']
    assert (payload['status'], payload['payment_status']) == ('pending_payment', 'unpaid')


def test_pending_payment_notifies_barber_once_paid(salon, client_user, tuesday):
    reservation = Reservation.objects.get(pk=_create(client_user, salon['coupe'], day=tuesday)['reservation_id'])
    reservation.status = 'pending'
    reservation.save()
    notification = Notification.objects.get(type='rdv')
    assert notification.title == 'Nouveau rendez-vous'
    assert notification.data['reservation_id'] == reservation.pk


def test_pending_payment_cancellation_is_silent_but_frees_waitlist(salon, client_user, other_user, tuesday):
    reservation = Reservation.objects.get(pk=_create(client_user, salon['coupe'], day=tuesday)['reservation_id'])
    WaitlistEntry.objects.create(client=other_user, barber_fk=_barber_fk('Willo'), date=tuesday, time=time_cls(15, 0))
    with mock.patch('core.signals.waitlist.notify_slot_freed') as freed:
        reservation.status = 'cancelled_client'
        reservation.cancelled_by = 'client'
        reservation.save()
    assert not Notification.objects.filter(type__in=['rdv', 'annulation']).exists()
    freed.assert_called_once_with(_barber_fk('Willo'), tuesday, time_cls(15, 0))


# ─── Paiement et expiration des pré-réservations ─────────────────────────────

WEBHOOK_URL = '/api/payments/stripe-webhook/'


@pytest.fixture
def hold(salon, client_user, tuesday):
    """Pré-réservation Willo (25 €), avec un paiement ouvert."""
    reservation = Reservation.objects.get(pk=_create(client_user, salon['coupe'], day=tuesday)['reservation_id'])
    reservation.payment_intent_id = 'pi_1'
    reservation.save()
    return reservation


@pytest.fixture
def refund():
    with mock.patch('stripe.Refund.create', return_value=SimpleNamespace(id='re_1')) as create:
        yield create


@pytest.fixture
def stripe_paid(settings):
    """Envoie payment_intent.succeeded au webhook ; emails et facture sont mockés."""
    settings.STRIPE_WEBHOOK_SECRET = 'whsec_test'
    settings.STRIPE_SECRET_KEY = 'sk_test_dummy'

    def send(reservation_id, pi_id='pi_1', amount=500):
        metadata = {'reservation_id': str(reservation_id)} if reservation_id else {}
        event = stripe.Event.construct_from({
            'type': 'payment_intent.succeeded',
            'data': {'object': {
                'id': pi_id, 'object': 'payment_intent', 'amount_received': amount, 'metadata': metadata,
            }},
        }, 'sk_test_dummy')
        with mock.patch('core.views.stripe.Webhook.construct_event', return_value=event), \
                mock.patch('core.views._queue_online_payment_invoice') as send.invoice, \
                mock.patch('core.views.queue_reservation_email') as send.email:
            return APIClient().post(WEBHOOK_URL, {}, format='json')
    return send


def _age(reservation, minutes):
    Reservation.objects.filter(pk=reservation.pk).update(created_at=timezone.now() - timedelta(minutes=minutes))


@pytest.mark.parametrize('amount', [500, 2500])
def test_webhook_confirms_paid_hold(hold, client_user, refund, stripe_paid, amount):
    assert stripe_paid(hold.pk, amount=amount).status_code == 200

    hold.refresh_from_db()
    assert (hold.status, hold.payment_status, hold.amount_paid) == ('pending', 'paid_online', Decimal(amount) / 100)
    assert Notification.objects.filter(type='rdv').count() == 1
    client_user.refresh_from_db()
    assert client_user.loyalty_points == 50  # 2 points par euro
    stripe_paid.invoice.assert_called_once()
    stripe_paid.email.assert_called_once()
    refund.assert_not_called()


def test_webhook_replay_changes_nothing(hold, client_user, refund, stripe_paid):
    stripe_paid(hold.pk)
    stripe_paid(hold.pk)

    client_user.refresh_from_db()
    assert client_user.loyalty_points == 50
    assert Notification.objects.filter(type='rdv').count() == 1
    stripe_paid.email.assert_not_called()  # mock du 2e envoi
    refund.assert_not_called()


def test_webhook_refunds_second_payment_and_keeps_the_first(hold, refund, stripe_paid):
    # Acompte (pi_1) puis « Tout régler » (pi_2) : pi_2 est le dernier mémorisé.
    Reservation.objects.filter(pk=hold.pk).update(payment_intent_id='pi_2')
    stripe_paid(hold.pk, 'pi_1', 500)
    stripe_paid(hold.pk, 'pi_2', 2500)

    refund.assert_called_once_with(payment_intent='pi_2', idempotency_key='reservation-refund-pi_2')
    hold.refresh_from_db()
    assert (hold.payment_intent_id, hold.amount_paid, hold.status) == ('pi_1', 5, 'pending')


def test_webhook_refunds_payment_received_after_expiration(hold, refund, stripe_paid):
    Reservation.objects.filter(pk=hold.pk).update(status='cancelled')
    assert stripe_paid(hold.pk).status_code == 200

    refund.assert_called_once_with(payment_intent='pi_1', idempotency_key='reservation-refund-pi_1')
    hold.refresh_from_db()
    assert (hold.status, hold.payment_status) == ('cancelled', 'unpaid')


def test_webhook_asks_stripe_to_retry_when_refund_fails(hold, refund, stripe_paid):
    Reservation.objects.filter(pk=hold.pk).update(status='cancelled')
    refund.side_effect = stripe.error.APIConnectionError('down')
    assert stripe_paid(hold.pk).status_code == 503
    refund.side_effect = stripe.error.InvalidRequestError('done', None, code='charge_already_refunded')
    assert stripe_paid(hold.pk).status_code == 200


def test_webhook_ignores_payments_without_reservation(hold, refund, stripe_paid):
    # Panier, boutique et book.tsx : le même endpoint reçoit leurs paiements.
    assert stripe_paid(None).status_code == 200
    hold.refresh_from_db()
    assert hold.status == 'pending_payment'
    refund.assert_not_called()


def test_expire_pending_payments_cancels_old_holds(hold, salon, client_user, tuesday):
    _age(hold, 16)
    with mock.patch('stripe.PaymentIntent.cancel') as cancel:
        call_command('expire_pending_payments')

    hold.refresh_from_db()
    assert hold.status == 'cancelled'
    cancel.assert_called_once_with('pi_1')
    assert not Notification.objects.exists()  # le barbier n'a jamais vu ce RDV
    assert 'reservation_id' in _create(client_user, salon['coupe'], day=tuesday)  # créneau libéré


def test_expire_pending_payments_keeps_fresh_holds(hold, other_user, salon, tuesday):
    _age(hold, 14)
    paid = book(other_user, salon['coupe'], 'Malik', tuesday, '15:00', status='pending')
    _age(paid, 60)
    with mock.patch('stripe.PaymentIntent.cancel') as cancel:
        call_command('expire_pending_payments')

    hold.refresh_from_db()
    paid.refresh_from_db()
    assert (hold.status, paid.status) == ('pending_payment', 'pending')
    cancel.assert_not_called()


def test_expire_pending_payments_survives_stripe_errors(hold):
    _age(hold, 16)
    error = stripe.error.InvalidRequestError('already succeeded', None)
    with mock.patch('stripe.PaymentIntent.cancel', side_effect=error):
        call_command('expire_pending_payments')
    hold.refresh_from_db()
    assert hold.status == 'cancelled'


# ─── Endpoint /api/willo/ ────────────────────────────────────────────────────

CHAT_URL = '/api/willo/chat/'


@pytest.fixture(autouse=True)
def clear_rate_limit():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def api(client_user):
    api = APIClient()
    api.force_authenticate(client_user)
    return api


def _tool_use(name, tool_input, tool_id='toolu_1', text=''):
    content = [TextBlock(type='text', text=text)] if text else []
    content.append(ToolUseBlock(type='tool_use', id=tool_id, name=name, input=tool_input))
    return Message(
        id='msg_tool', type='message', role='assistant', model='claude-haiku-4-5-20251001',
        content=content, stop_reason='tool_use', stop_sequence=None,
        usage=Usage(input_tokens=10, output_tokens=12),
    )


@pytest.fixture
def willo():
    """Mock de call_willo : réponse texte par défaut, side_effect pour un scénario."""
    with mock.patch.object(chat, 'call_willo', return_value=_message('Bonjour Randy !')) as fake:
        yield fake


def test_chat_requires_authentication(db):
    assert APIClient().post(CHAT_URL, {'message': 'Bonjour'}, format='json').status_code == 401


def test_chat_refuses_non_client_role(db, willo):
    for role in ('barber', 'admin'):
        staff = User.objects.create_user(username=f'staff-{role}', password='x', role=role)
        api = APIClient()
        api.force_authenticate(staff)
        assert api.post(CHAT_URL, {'message': 'Bonjour'}, format='json').status_code == 403
    willo.assert_not_called()


def test_chat_creates_new_conversation_when_id_null(api, client_user, willo):
    response = api.post(CHAT_URL, {'conversation_id': None, 'message': 'Bonjour'}, format='json')

    assert response.status_code == 200
    body = response.json()
    assert body['reply'] == 'Bonjour Randy !'
    assert body['actions'] == []
    conversation = WilloConversation.objects.get(pk=body['conversation_id'])
    assert conversation.user == client_user
    assert list(conversation.messages.values_list('role', 'content')) == [('user', 'Bonjour'), ('assistant', 'Bonjour Randy !')]
    # Prompt enrichi du contexte client à chaque appel.
    system = willo.call_args.args[2]
    assert 'Randy' in system[1]['text']


def test_chat_reuses_existing_conversation_when_id_valid(api, willo):
    first = api.post(CHAT_URL, {'message': 'Bonjour'}, format='json').json()
    willo.return_value = _message('Avec plaisir.')
    second = api.post(CHAT_URL, {'conversation_id': first['conversation_id'], 'message': 'Merci'}, format='json').json()

    assert second['conversation_id'] == first['conversation_id']
    assert WilloConversation.objects.count() == 1
    # L'historique complet est renvoyé au modèle.
    sent = willo.call_args.args[0]
    assert [m['content'] for m in sent] == ['Bonjour', 'Bonjour Randy !', 'Merci']


def test_chat_refuses_other_users_conversation_403(api, other_user, willo):
    theirs = WilloConversation.objects.create(user=other_user)
    response = api.post(CHAT_URL, {'conversation_id': theirs.pk, 'message': 'Bonjour'}, format='json')
    assert response.status_code == 403
    assert not theirs.messages.exists()
    willo.assert_not_called()


def test_chat_unknown_conversation_404(api, willo):
    assert api.post(CHAT_URL, {'conversation_id': 999999, 'message': 'Bonjour'}, format='json').status_code == 404


def test_chat_refuses_empty_message_400(api, willo):
    for payload in ({'message': ''}, {'message': '   '}, {}):
        response = api.post(CHAT_URL, payload, format='json')
        assert response.status_code == 400
        assert response.json()['code'] == 'empty_message'
    willo.assert_not_called()


def test_chat_refuses_message_too_long_400(api, willo):
    response = api.post(CHAT_URL, {'message': 'a' * 2001}, format='json')
    assert response.status_code == 400
    assert response.json()['code'] == 'message_too_long'
    assert api.post(CHAT_URL, {'message': 'a' * 2000}, format='json').status_code == 200


def test_chat_executes_tool_and_integrates_result(api, salon, willo):
    willo.side_effect = [
        _tool_use('list_services', {}, text='Je regarde nos prestations.'),
        _message('Nous proposons une coupe à 25 €.'),
    ]
    response = api.post(CHAT_URL, {'message': 'Vos tarifs ?'}, format='json')

    assert response.status_code == 200
    assert response.json()['reply'] == 'Nous proposons une coupe à 25 €.'
    # 2e appel : tool_use de l'assistant puis tool_result du catalogue.
    sent = willo.call_args_list[1].args[0]
    assert sent[-2]['role'] == 'assistant'
    assert sent[-2]['content'][-1] == {'type': 'tool_use', 'id': 'toolu_1', 'name': 'list_services', 'input': {}}
    tool_result = sent[-1]['content'][0]
    assert tool_result['type'] == 'tool_result' and tool_result['tool_use_id'] == 'toolu_1'
    assert tool_result['is_error'] is False
    assert json.loads(tool_result['content'])['count'] == 4

    saved = WilloMessage.objects.get(role='assistant')
    assert saved.tool_calls == [{'iteration': 0, 'id': 'toolu_1', 'name': 'list_services', 'input': {}}]
    assert saved.tool_results[0]['result']['count'] == 4


def test_chat_history_replays_previous_tool_calls(api, salon, willo):
    willo.side_effect = [_tool_use('list_services', {}), _message('Coupe à 25 €.')]
    conversation_id = api.post(CHAT_URL, {'message': 'Vos tarifs ?'}, format='json').json()['conversation_id']

    history = build_history(WilloConversation.objects.get(pk=conversation_id))
    assert [m['role'] for m in history] == ['user', 'assistant', 'user', 'assistant']
    assert history[1]['content'][0]['type'] == 'tool_use'
    assert history[2]['content'][0]['type'] == 'tool_result'
    assert history[3]['content'] == 'Coupe à 25 €.'


def test_chat_history_is_limited_to_20_messages(api, client_user, willo):
    conversation = WilloConversation.objects.create(user=client_user)
    for i in range(15):
        WilloMessage.objects.create(conversation=conversation, role='user', content=f'q{i}')
        WilloMessage.objects.create(conversation=conversation, role='assistant', content=f'r{i}')
    api.post(CHAT_URL, {'conversation_id': conversation.pk, 'message': 'dernier'}, format='json')
    sent = willo.call_args.args[0]
    assert len(sent) <= 20
    assert sent[0]['role'] == 'user'
    assert sent[-1]['content'] == 'dernier'


def test_chat_stops_after_max_iterations_503(api, salon, willo, settings):
    settings.WILLO_MAX_ITERATIONS = 5
    willo.side_effect = None
    willo.return_value = _tool_use('list_services', {})

    response = api.post(CHAT_URL, {'message': 'Boucle'}, format='json')

    assert response.status_code == 503
    assert response.json()['error'] == 'Willo a pris trop de temps, réessayez.'
    assert willo.call_count == 5
    assert not WilloMessage.objects.filter(role='assistant').exists()


def test_chat_rate_limit_60_per_hour_429(api, willo, settings):
    settings.WILLO_MAX_MESSAGES_PER_HOUR = 60
    for _ in range(60):
        assert api.post(CHAT_URL, {'message': 'Bonjour'}, format='json').status_code == 200
    response = api.post(CHAT_URL, {'message': 'Encore'}, format='json')
    assert response.status_code == 429
    assert response.json()['code'] == 'rate_limited'
    assert willo.call_count == 60


def test_chat_returns_actions_when_reservation_created(api, salon, client_user, willo, tuesday):
    willo.side_effect = [
        _tool_use('create_pending_reservation', {
            'service_id': salon['coupe'].id, 'barber': 'Willo', 'date': tuesday.isoformat(), 'time': '15:00',
        }),
        _message("C'est pré-réservé !"),
    ]
    body = api.post(CHAT_URL, {'message': 'Oui, je confirme'}, format='json').json()

    reservation = Reservation.objects.get(user=client_user)
    assert reservation.status == 'pending_payment'
    assert body['actions'] == [{'type': 'reservation_created', 'reservation_id': reservation.pk}]


def test_chat_failed_reservation_has_no_action(api, salon, client_user, willo):
    yesterday = salon_now().date() - timedelta(days=1)
    willo.side_effect = [
        _tool_use('create_pending_reservation', {
            'service_id': salon['coupe'].id, 'barber': 'Willo', 'date': yesterday.isoformat(), 'time': '15:00',
        }),
        _message('Cette date est passée.'),
    ]
    body = api.post(CHAT_URL, {'message': 'Oui'}, format='json').json()
    assert body['actions'] == []
    tool_result = willo.call_args.args[0][-1]['content'][0]
    assert tool_result['is_error'] is True


def test_chat_handles_willo_config_error_503(api, willo):
    willo.side_effect = WilloConfigError('ANTHROPIC_API_KEY absente des settings.')
    response = api.post(CHAT_URL, {'message': 'Bonjour'}, format='json')
    assert response.status_code == 503
    assert response.json()['error'] == 'Chatbot indisponible, contactez le salon.'
    assert response.json()['code'] == 'config_error'


def test_chat_handles_rate_limit_from_api_503(api, willo):
    willo.side_effect = WilloAPIError('Quota', code='rate_limited', status_code=429)
    response = api.post(CHAT_URL, {'message': 'Bonjour'}, format='json')
    assert response.status_code == 503
    assert response.json() == {
        'error': 'Service temporairement surchargé, réessayez.', 'code': 'rate_limited',
        'conversation_id': WilloConversation.objects.get().pk,
    }


def test_chat_handles_non_retryable_api_error_400(api, willo):
    willo.side_effect = WilloAPIError('Requête invalide', code='bad_request', retryable=False, status_code=400)
    response = api.post(CHAT_URL, {'message': 'Bonjour'}, format='json')
    assert response.status_code == 400
    assert response.json()['code'] == 'bad_request'


CONVERSATIONS_URL = '/api/willo/conversations/'


def _conversation(user, *contents):
    conversation = WilloConversation.objects.create(user=user)
    for i, content in enumerate(contents):
        WilloMessage.objects.create(conversation=conversation, role='user' if i % 2 == 0 else 'assistant', content=content)
    return conversation


def test_conversations_list_returns_only_mine(api, client_user, other_user):
    mine = _conversation(client_user, 'Bonjour ' + 'x' * 100, 'Bonjour !')
    _conversation(other_user, 'Pas à moi')

    body = api.get(CONVERSATIONS_URL).json()

    assert [c['id'] for c in body] == [mine.pk]
    assert body[0]['message_count'] == 2
    assert body[0]['first_message'] == ('Bonjour ' + 'x' * 100)[:80]


def test_conversations_list_sorted_by_updated_at_desc(api, client_user):
    old = _conversation(client_user, 'Ancienne')
    recent = _conversation(client_user, 'Récente')
    WilloConversation.objects.filter(pk=old.pk).update(updated_at=timezone.now() - timedelta(days=2))
    WilloConversation.objects.filter(pk=recent.pk).update(updated_at=timezone.now() - timedelta(days=1))
    newest = _conversation(client_user, 'Toute neuve')

    assert [c['id'] for c in api.get(CONVERSATIONS_URL).json()] == [newest.pk, recent.pk, old.pk]


def test_conversation_detail_shows_all_messages_in_order(api, client_user, other_user):
    conversation = _conversation(client_user, 'Bonjour', 'Bonjour Randy !', 'Un RDV mardi ?', 'Quelle heure ?')

    body = api.get(f'{CONVERSATIONS_URL}{conversation.pk}/').json()

    assert body['id'] == conversation.pk
    assert [(m['role'], m['content']) for m in body['messages']] == [
        ('user', 'Bonjour'), ('assistant', 'Bonjour Randy !'), ('user', 'Un RDV mardi ?'), ('assistant', 'Quelle heure ?'),
    ]
    theirs = _conversation(other_user, 'Privé')
    assert api.get(f'{CONVERSATIONS_URL}{theirs.pk}/').status_code == 403
