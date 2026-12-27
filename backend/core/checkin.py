"""QR check-in entrée du salon (cf. CLAUDE.md « Chantier #7 »).

Un seul QR plastifié à l'entrée. Le client scanne → l'app ouvre `/checkin` →
envoie ses coordonnées GPS → le serveur vérifie qu'il est dans le rayon
`SALON_CHECKIN_RADIUS_METERS` autour du salon avant d'enregistrer l'arrivée.

Deux chemins :

- RDV trouvé pour aujourd'hui → `reservation.checked_in=True` + notif barbier
  « Arrivée client » + événement SSE. Le signal `post_save` existant crédite
  le bonus parrainage V2 (cf. `signals.credit_referral_on_first_checkin`).

- Pas de RDV → walk-in : on ne crée pas de résa, le barbier décide. Juste une
  notif « Walk-in » + événement SSE.
"""
import logging

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .barbers import display_barber
from .client_profile import build_client_profile
from .email_verification import _over_limit
from .fidelity import available_rewards, tier_for
from .geo import haversine_meters
from .models import Notification, Reservation, SLOT_BLOCKING_STATUSES
from .recommendations import SALON_TZ
from .serializers import NotificationSerializer
from . import sse

logger = logging.getLogger(__name__)

NOTE_MAX_LEN = 200
CHECKIN_WINDOW_SECONDS = 60 * 60


def _today_in_salon_tz():
    return timezone.now().astimezone(SALON_TZ).date()


def _usual_service_payload(user):
    """Renvoie la coupe habituelle (même règle que le tool Willo #5bis)."""
    from .willo.tools import execute_get_client_usual_service
    data = execute_get_client_usual_service(user)
    return data.get('usual_service')


def _fidelity_summary(user):
    lifetime = getattr(user, 'lifetime_points', 0) or 0
    current = getattr(user, 'loyalty_points', 0) or 0
    return {
        'tier': tier_for(lifetime),
        'lifetime_points': lifetime,
        'current_points': current,
        'available_rewards': available_rewards(user),
    }


def _iso(value):
    return value.isoformat() if value is not None else None


def _build_barber_payload(user, reservation, note):
    """Fiche riche envoyée au barbier (push + Notification + SSE).

    Les champs datetime sont sérialisés en ISO 8601 pour que le payload
    tienne dans `Notification.data` (JSONField, pas de default encoder date).
    """
    profile = build_client_profile(reservation) if reservation else None
    if profile is None:
        # Walk-in : pas de résa, on reconstitue la fiche à partir du user.
        profile = {
            'id': user.id,
            'first_name': user.first_name,
            'last_name': user.last_name,
            'profile_picture': user.profile_picture or None,
            'loyalty_points': getattr(user, 'loyalty_points', 0) or 0,
            'total_visits': Reservation.objects.filter(
                user=user, status__in=('pending', 'confirmed'),
            ).count(),
            'member_since': _iso(user.date_joined),
            'last_visit': None,
            'favorite_services': [],
            'favorite_barber': None,
        }
    else:
        profile = {
            **profile,
            'member_since': _iso(profile.get('member_since')),
            'last_visit': (
                profile['last_visit'].isoformat()
                if profile.get('last_visit') is not None else None
            ),
        }
    client_name = (
        f"{user.first_name} {user.last_name}".strip() or user.username
    )
    payload = {
        'client_id': user.id,
        'client_name': client_name,
        'client_profile': profile,
        'usual_service': _usual_service_payload(user),
        'fidelity': _fidelity_summary(user),
        'scan_note': note or '',
        'scanned_at': timezone.now().isoformat(),
    }
    if reservation:
        payload['reservation'] = {
            'id': reservation.id,
            'service_name': reservation.service.name,
            'barber': display_barber(reservation),
            'date': reservation.date.isoformat(),
            'time': reservation.time.strftime('%H:%M'),
            'status': reservation.status,
        }
    else:
        payload['reservation'] = None
    return payload, client_name


def _create_barber_notification(notif_type, title, desc, payload):
    """Notification coiffeur (user NULL) + payload SSE enrichi."""
    notification = Notification.objects.create(
        type=notif_type, title=title, desc=desc, data=payload, user=None,
    )
    return notification


def _publish(event, payload):
    def _emit():
        sse.publish(event, payload)
    transaction.on_commit(_emit)


class CheckinView(APIView):
    """`POST /api/checkin/` — body `{latitude, longitude, note?}`.

    Flux :
      1. Rate-limit 10/user/h (anti-spam depuis la salle d'attente).
      2. Vérif haversine ≤ SALON_CHECKIN_RADIUS_METERS, sinon 403 `too_far`.
      3. RDV du jour pour ce client (statuts actifs) → `checked_in=True`
         (déclenche le signal fidélité parrainage V2 via save()).
      4. Pas de RDV → walk-in, aucune résa créée.
      5. Notification coiffeur + événement SSE dans tous les cas.
    """
    permission_classes = [IsAuthenticated]

    def post(self, request):
        user = request.user
        if _over_limit(f'checkin:user:{user.id}',
                       settings.CHECKIN_MAX_PER_HOUR, CHECKIN_WINDOW_SECONDS):
            return Response(
                {'error': 'Trop de tentatives, réessayez plus tard.', 'code': 'rate_limited'},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )

        latitude = request.data.get('latitude')
        longitude = request.data.get('longitude')
        note = (request.data.get('note') or '').strip()[:NOTE_MAX_LEN]
        try:
            latitude = float(latitude)
            longitude = float(longitude)
        except (TypeError, ValueError):
            return Response(
                {'error': 'Coordonnées GPS invalides.', 'code': 'invalid_coords'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        distance = haversine_meters(
            latitude, longitude, settings.SALON_LATITUDE, settings.SALON_LONGITUDE,
        )
        if distance > settings.SALON_CHECKIN_RADIUS_METERS:
            return Response(
                {
                    'error': 'Vous devez être au salon pour vous enregistrer.',
                    'code': 'too_far',
                    'distance_meters': round(distance),
                },
                status=status.HTTP_403_FORBIDDEN,
            )

        today = _today_in_salon_tz()
        with transaction.atomic():
            reservation = (
                Reservation.objects.select_for_update()
                .select_related('service', 'user')
                .filter(user=user, date=today, status__in=SLOT_BLOCKING_STATUSES)
                .order_by('time').first()
            )
            already = False
            if reservation:
                already = reservation.checked_in
                if not already:
                    reservation.checked_in = True
                    reservation.checked_in_at = timezone.now()
                    # save() plein (pas update_fields) : le post_save signal lit
                    # `_old_checked_in` pour créditer le bonus parrainage V2.
                    reservation.save()

            payload, client_name = _build_barber_payload(user, reservation, note)

            if reservation is not None:
                desc = f"{client_name} · {reservation.service.name} · {reservation.time.strftime('%H:%M')}"
                title = 'Déjà enregistré' if already else 'Client arrivé'
                notif_type = 'client_checked_in'
                event = 'client_checked_in'
            else:
                title = 'Walk-in : nouveau client au salon'
                desc = f"{client_name} vient de scanner, aucun RDV du jour."
                notif_type = 'walkin_scanned'
                event = 'walkin_scanned'

            notification = _create_barber_notification(notif_type, title, desc, payload)
            sse_payload = {**payload, 'notification': NotificationSerializer(notification).data}
            _publish(event, sse_payload)

        logger.info(
            "[CHECKIN] user=%s reservation=%s walkin=%s already=%s distance=%.1fm",
            user.id, reservation.id if reservation else None,
            reservation is None, already, distance,
        )

        return Response({
            'status': 'checked_in' if reservation else 'walkin_recorded',
            'already_checked_in': already,
            'reservation_id': reservation.id if reservation else None,
            'usual_service': payload['usual_service'],
            'has_reward': payload['fidelity']['available_rewards'] > 0,
            'distance_meters': round(distance),
        })
