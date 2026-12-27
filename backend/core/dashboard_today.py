"""Dashboard « Clients du jour » et transitions de lifecycle d'un RDV.

Statuts dérivés (pas de champ `status` dédié, on les calcule depuis `started_at`,
`completed_at`, `checked_in`, l'heure courante et le statut d'annulation) :

- `termine`    : `completed_at` renseigné.
- `en_service` : `started_at` renseigné et `completed_at` null.
- `en_salle`   : `checked_in=True` et pas encore `started_at`.
- `en_retard`  : statut pending, `now - datetime(date,time)` > 15 min,
                 et `checked_in=False`.
- `attendu`    : tout le reste (pending/confirmed à l'heure).

Les transitions `start` / `complete` publient un événement SSE pour que la vue
mobile se rafraîchisse en temps réel (broker in-process déjà en place).
"""
from datetime import datetime, timedelta

from django.db import transaction
from django.utils import timezone
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework.decorators import api_view, permission_classes

from . import sse
from .barbers import display_barber
from .models import Reservation, SLOT_BLOCKING_STATUSES
from .permissions import IsAdmin, IsBarber
from .recommendations import SALON_TZ

LATE_THRESHOLD = timedelta(minutes=15)


def _today_salon():
    return timezone.now().astimezone(SALON_TZ).date()


def _reservation_dt_aware(reservation):
    """Combine date+time du RDV dans le fuseau salon pour comparer à now()."""
    naive = datetime.combine(reservation.date, reservation.time)
    return naive.replace(tzinfo=SALON_TZ)


def derive_lifecycle_status(reservation, now=None):
    """Statut live affiché dans le dashboard — pas un champ persisté.

    Un RDV annulé renvoie son statut d'annulation brut : le dashboard l'ignore
    pour les cartes du jour, mais la fonction reste utilisable ailleurs.
    """
    if reservation.completed_at is not None:
        return 'termine'
    if reservation.started_at is not None:
        return 'en_service'
    if reservation.checked_in:
        return 'en_salle'
    now = now or timezone.now()
    if reservation.status == 'pending':
        delta = now - _reservation_dt_aware(reservation)
        if delta > LATE_THRESHOLD:
            return 'en_retard'
    return 'attendu'


def _reservation_card(reservation, now=None):
    user = reservation.user
    return {
        'reservation_id': reservation.id,
        'client_id': user.id,
        'client_name': f"{user.first_name} {user.last_name}".strip() or user.username,
        'client_phone': user.phone or '',
        'profile_picture': user.profile_picture or None,
        'service_name': reservation.service.name,
        'barber': display_barber(reservation),
        'date': reservation.date.isoformat(),
        'time': reservation.time.strftime('%H:%M'),
        'price': float(reservation.service.price),
        'status': reservation.status,
        'lifecycle_status': derive_lifecycle_status(reservation, now=now),
        'checked_in': reservation.checked_in,
        'checked_in_at': reservation.checked_in_at.isoformat() if reservation.checked_in_at else None,
        'started_at': reservation.started_at.isoformat() if reservation.started_at else None,
        'completed_at': reservation.completed_at.isoformat() if reservation.completed_at else None,
        'payment_status': reservation.payment_status,
        'amount_paid': float(reservation.amount_paid or 0),
    }


@api_view(['GET'])
@permission_classes([IsAuthenticated & (IsBarber | IsAdmin)])
def clients_du_jour(request):
    """Liste des RDV du jour, enrichie du statut lifecycle (polling-friendly).

    Le dashboard refresh en SSE sur `reservation_started`, `_completed` et
    `client_checked_in` ; cet endpoint sert au premier chargement et au
    pull-to-refresh.
    """
    today = _today_salon()
    now = timezone.now()
    # Walk-ins (pas de group enfant), pré-paiements et RDV confirmés inclus ;
    # les annulés du jour sont exclus pour ne pas polluer la vue.
    qs = (
        Reservation.objects
        .filter(date=today, status__in=('pending', 'confirmed', 'pending_payment'))
        .select_related('user', 'service')
        .order_by('time')
    )
    return Response({
        'date': today.isoformat(),
        'count': qs.count(),
        'reservations': [_reservation_card(r, now=now) for r in qs],
    })


def _publish(event, payload):
    def _emit():
        sse.publish(event, payload)
    transaction.on_commit(_emit)


class StartReservationView(APIView):
    """`POST /api/reservations/<id>/start/` — bouton « Commencer »."""
    permission_classes = [IsAuthenticated, IsBarber | IsAdmin]

    def post(self, request, pk):
        with transaction.atomic():
            r = Reservation.objects.select_for_update().filter(pk=pk).first()
            if r is None:
                return Response({'error': 'Réservation introuvable.'},
                                status=status.HTTP_404_NOT_FOUND)
            if r.status not in SLOT_BLOCKING_STATUSES:
                return Response({'error': 'Ce RDV ne peut pas être démarré.'},
                                status=status.HTTP_400_BAD_REQUEST)
            if r.completed_at is not None:
                return Response({'error': 'RDV déjà terminé.'},
                                status=status.HTTP_400_BAD_REQUEST)
            if r.started_at is None:
                r.started_at = timezone.now()
                r.save(update_fields=['started_at'])
            _publish('reservation_started', _reservation_card(r))

        return Response(_reservation_card(r))


class CompleteReservationView(APIView):
    """`POST /api/reservations/<id>/complete/` — bouton « Terminer ».

    Marque la fin de visite et garantit `checked_in=True` : le signal
    post_save existant crédite alors le bonus parrainage V2 si c'est la 1ère
    visite honorée du filleul. Les points de base et la facture ont été
    posés à la création du RDV (cf. perform_create / reservation_payments) :
    pas de double-crédit ici. La facture finale reste déclenchée
    manuellement par le bouton dédié (/send-final-invoice/).

    Idempotent : un deuxième appel ne change rien.
    """
    permission_classes = [IsAuthenticated, IsBarber | IsAdmin]

    def post(self, request, pk):
        with transaction.atomic():
            r = Reservation.objects.select_for_update().select_related('user', 'service').filter(pk=pk).first()
            if r is None:
                return Response({'error': 'Réservation introuvable.'},
                                status=status.HTTP_404_NOT_FOUND)
            if r.status not in SLOT_BLOCKING_STATUSES:
                return Response({'error': 'Ce RDV ne peut pas être terminé.'},
                                status=status.HTTP_400_BAD_REQUEST)
            already_done = r.completed_at is not None
            if not already_done:
                now = timezone.now()
                r.completed_at = now
                if r.started_at is None:
                    r.started_at = now
                if not r.checked_in:
                    r.checked_in = True
                    r.checked_in_at = now
                    r.save()  # full save → signals (fidelity V2 parrainage)
                else:
                    r.save(update_fields=['completed_at', 'started_at'])

            _publish('reservation_completed', _reservation_card(r))

        return Response({**_reservation_card(r), 'already_completed': already_done})
