"""URLs du projet + /__e2e__/ (remise à zéro, lecture de la base et des envois)."""
import json
from datetime import time, timedelta
from types import SimpleNamespace

import sendgrid
from django.http import JsonResponse
from django.urls import path
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt

import core.sms
from config.urls import handler500, urlpatterns as project_urls  # noqa: F401
from core.models import Barbershop, Reservation, Service, User

OUTBOX = []
FAILING = set()  # {'email', 'sms'} : pannes simulées


class FakeSendGrid:
    def __init__(self, api_key=None):
        pass

    def send(self, message):
        if 'email' in FAILING:
            raise RuntimeError('SendGrid en panne (E2E)')
        data = message.get()
        OUTBOX.append({
            'channel': 'email', 'to': data['personalizations'][0]['to'][0]['email'],
            'subject': data['subject'], 'body': data['content'][0]['value'],
        })
        return SimpleNamespace(status_code=202)


class FakeTwilio:
    def __init__(self, *args):
        self.messages = self

    def create(self, body, from_, to):
        if 'sms' in FAILING:
            raise RuntimeError('Twilio en panne (E2E)')
        OUTBOX.append({'channel': 'sms', 'to': to, 'subject': '', 'body': body})
        return SimpleNamespace(sid='SM-e2e')


sendgrid.SendGridAPIClient = FakeSendGrid
core.sms.Client = FakeTwilio


def _json(request):
    return json.loads(request.body or '{}')


@csrf_exempt
def reset(request):
    """Salon minimal : le gérant « willo », une prestation, et sauf {"empty": true}
    un RDV de la veille (un planning sans aucun RDV affiche la démo)."""
    OUTBOX.clear()
    FAILING.clear()
    Reservation.objects.all().delete()
    Service.objects.all().delete()
    Barbershop.objects.all().delete()
    User.objects.all().delete()
    willo = User.objects.create_user(
        'willo', password='Willo-E2E-2026', first_name='Willo', role='admin', phone='0470 00 00 01')
    shop = Barbershop.objects.create(name='WilloBarber', address='Bruxelles', phone='x', owner=willo)
    service = Service.objects.create(name='Coupe', price=20, duration=30, barbershop=shop)
    if not _json(request).get('empty'):
        regular = User.objects.create_user('habitue@example.com', first_name='Karim', last_name='Habitué')
        Reservation.objects.create(
            user=regular, service=service, date=timezone.localdate() - timedelta(days=1), time=time(12),
            barber='Willo', status='completed')
    return JsonResponse({'service_id': service.id})


@csrf_exempt
def users(request):
    if request.method == 'POST':
        return JsonResponse({'id': User.objects.create_user(**_json(request)).id})
    return JsonResponse([{
        'id': u.id, 'username': u.username, 'email': u.email, 'first_name': u.first_name,
        'phone_e164': u.phone_e164, 'account_status': u.account_status,
        'has_activation_token': bool(u.activation_token), 'loyalty_points': u.loyalty_points,
    } for u in User.objects.filter(role='client').order_by('id')], safe=False)


@csrf_exempt
def set_phone(request):
    data = _json(request)
    user = User.objects.get(pk=data['user_id'])
    user.phone = data['phone']
    user.save()
    return JsonResponse({})


def reservations(request):
    return JsonResponse([{
        'id': r.id, 'user_id': r.user_id, 'service': r.service.name, 'barber': r.barber,
        'date': r.date.isoformat(), 'time': r.time.strftime('%H:%M'), 'status': r.status,
    } for r in Reservation.objects.order_by('id')], safe=False)


@csrf_exempt
def expire_token(request):
    updated = User.objects.filter(pk=_json(request)['user_id']).update(
        activation_token_expires_at=timezone.now() - timedelta(minutes=1))
    return JsonResponse({'updated': updated})


@csrf_exempt
def fail(request):
    FAILING.update(_json(request)['channels'])
    return JsonResponse({})


urlpatterns = [
    *project_urls,
    path('__e2e__/reset/', reset),
    path('__e2e__/users/', users),
    path('__e2e__/set-phone/', set_phone),
    path('__e2e__/reservations/', reservations),
    path('__e2e__/expire-token/', expire_token),
    path('__e2e__/fail/', fail),
    path('__e2e__/outbox/', lambda request: JsonResponse(OUTBOX, safe=False)),
]
