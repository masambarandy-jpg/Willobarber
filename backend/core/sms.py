import logging
from datetime import timedelta

from django.conf import settings
from django.utils import timezone
from twilio.rest import Client

from .emails import format_heure_fr

logger = logging.getLogger(__name__)


def send_sms_reminder(reservation) -> bool:
    """Envoie un SMS de rappel de RDV au client. Retourne True si l'envoi a réussi."""
    client_user = reservation.user
    phone = client_user.phone
    if not phone:
        logger.warning(f"[SMS] Pas de téléphone pour {client_user} — rappel non envoyé (reservation {reservation.id})")
        return False

    message_body = (
        f"Bonjour {client_user.first_name} ! \U0001F44B\n"
        f"Rappel : vous avez un RDV demain à {format_heure_fr(reservation.time)} chez WilloBarber.\n"
        f"Service : {reservation.service.name}\n"
        f"À demain ! \U0001F4AA"
    )

    try:
        client = Client(settings.TWILIO_ACCOUNT_SID, settings.TWILIO_AUTH_TOKEN)
        message = client.messages.create(
            body=message_body,
            from_=settings.TWILIO_PHONE_NUMBER,
            to=phone,
        )
        logger.info(f"[SMS] Rappel envoyé à {phone} (reservation {reservation.id}) — sid={message.sid}")
        return True
    except Exception as e:
        logger.error(f"[SMS] Échec envoi rappel à {phone} (reservation {reservation.id}): {e}")
        return False


def send_activation_sms(client_user, url) -> bool:
    """Envoie le lien d'activation d'un compte walk-in. True si Twilio l'a accepté."""
    if not (settings.TWILIO_ACCOUNT_SID and settings.TWILIO_AUTH_TOKEN and settings.TWILIO_PHONE_NUMBER):
        logger.warning("[SMS] Twilio non configuré — lien d'activation non envoyé (client %s)", client_user.pk)
        return False
    if not client_user.phone_e164:
        logger.warning("[SMS] Pas de numéro valide — lien d'activation non envoyé (client %s)", client_user.pk)
        return False
    try:
        Client(settings.TWILIO_ACCOUNT_SID, settings.TWILIO_AUTH_TOKEN).messages.create(
            # Sans accents : un SMS accentué coûte environ deux fois plus cher.
            body=f'WilloBarber : activez votre compte (points, historique), lien valable 7 jours : {url}',
            from_=settings.TWILIO_PHONE_NUMBER,
            to=client_user.phone_e164,
        )
        return True
    except Exception:
        logger.exception("[SMS] Échec envoi lien d'activation (client %s)", client_user.pk)
        return False


def send_reminders_for_tomorrow() -> dict:
    """Envoie les rappels SMS pour tous les RDV de demain. Utilisé par la commande
    manage.py send_reminders et par l'endpoint POST /api/reminders/send/."""
    from .models import CANCELLED_STATUSES, Reservation

    tomorrow = timezone.localdate() + timedelta(days=1)
    # Pré-réservation Willo non payée : pas de rappel tant qu'elle n'est pas confirmée.
    reservations = Reservation.objects.filter(date=tomorrow).exclude(
        status__in=(*CANCELLED_STATUSES, 'pending_payment'),
    )

    sent = 0
    failed = 0
    skipped = 0

    for reservation in reservations:
        if not reservation.user.phone:
            logger.warning(f"[SMS] Pas de téléphone pour {reservation.user} — rappel non envoyé (reservation {reservation.id})")
            skipped += 1
            continue
        if send_sms_reminder(reservation):
            sent += 1
        else:
            failed += 1

    return {'sent': sent, 'failed': failed, 'skipped': skipped, 'total': reservations.count()}
