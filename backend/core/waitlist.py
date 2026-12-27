"""Liste d'attente par créneau (barbier + date + heure), opt-in strict.

Waitlist V2 — premier arrivé premier servi :
- Une entrée (`WaitlistEntry`) est créée sur un créneau pris et à venir, au
  plus `WAITLIST_MAX_PER_SLOT` par créneau et `WAITLIST_MAX_ACTIVE_PER_USER` par
  client.
- Le créneau se libère (annulation, reprogrammation, cron expire_pending_payments)
  → `rotate_to_next` offre le créneau au 1er client non encore servi, pour
  `WAITLIST_OFFER_TTL_MINUTES`. Notification 🔔, SSE `waitlist_available`, email.
- Une seule offre active par créneau : les suivants n'en reçoivent pas tant que
  l'offre n'est pas acceptée, refusée, ou expirée.
- L'offre expire → `rotate_to_next` passe au suivant automatiquement (scanné
  par `expire_pending_payments`).
- Le créneau est repris : l'entrée du client qui a réservé disparaît, celles
  des autres sont réarmées pour la prochaine libération.
"""
from datetime import datetime, timedelta
from urllib.parse import urlencode

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from . import sse
from .emails import queue_waitlist_email
from .models import SLOT_BLOCKING_STATUSES, Reservation, WaitlistEntry
from .recommendations import SALON_TZ, create_client_notification, salon_now

WAITLIST_MAX_PER_SLOT = 5
# En deçà, prévenir ne sert plus à rien : le client n'aurait pas le temps de venir.
NOTIFY_MIN_LEAD = timedelta(hours=2)
ACTIVE_RESERVATION_STATUSES = ('pending', 'confirmed')


def slot_start(day, at):
    return datetime.combine(day, at, tzinfo=SALON_TZ)


def upcoming_entries(now=None):
    now = now or salon_now()
    return WaitlistEntry.objects.filter(date__gte=now.date()).exclude(date=now.date(), time__lte=now.time())


def active_slot_reservation(barber, day, at, lock=False):
    """RDV qui occupe le créneau, verrouillé si lock=True : sert de verrou
    commun à toutes les inscriptions concurrentes sur ce créneau.

    Chantier #16 Phase 3 Commit 4 : `barber` est un `core.Barber`.
    """
    qs = Reservation.objects.filter(barber_fk=barber, date=day, time=at, status__in=SLOT_BLOCKING_STATUSES)
    if lock:
        qs = qs.select_for_update()
    return qs.first()


def booking_link(entry):
    """Lien du wizard de réservation avec le créneau pré-sélectionné (cf.
    book.tsx, mode waitlist). Vide si APP_URL n'est pas configurée."""
    base = (settings.APP_URL or '').rstrip('/')
    if not base:
        return ''
    params = {
        'waitlist': 'true',
        'barbier': entry.barber,
        'date': entry.date.isoformat(),
        'heure': entry.time.strftime('%H:%M'),
    }
    if entry.service_name:
        params['prestation'] = entry.service_name
    return f"{base}/book?{urlencode(params)}"


def active_entries_count(user, now=None):
    """Nombre d'alertes du client encore ouvertes (créneau à venir, pas acceptée)."""
    return upcoming_entries(now).filter(client=user, offer_accepted_at__isnull=True).count()


def has_active_offer(entry, now=None):
    """L'entrée tient-elle une offre encore valable (TTL non dépassé, non refusée) ?"""
    if not entry.offer_expires_at or entry.offer_accepted_at:
        return False
    return entry.offer_expires_at > (now or timezone.now())


def _slot_has_active_offer(barber, day, at, now=None):
    now = now or timezone.now()
    return WaitlistEntry.objects.filter(
        barber_fk=barber, date=day, time=at,
        offer_expires_at__gt=now, offer_accepted_at__isnull=True,
    ).exists()


def _notify_offer(entry, payload):
    notification = create_client_notification(
        entry.client,
        'waitlist_available',
        'Un créneau s’est libéré ✨',
        f"{entry.barber} · {entry.date.strftime('%d/%m')} à {payload['time']}",
        payload,
    )
    event = {**payload, 'notification_id': notification.id}
    transaction.on_commit(
        lambda user_id=entry.client_id, event=event: sse.publish_to_client(user_id, 'waitlist_available', event)
    )
    queue_waitlist_email(entry, booking_link(entry))


def _offer_ttl():
    return timedelta(minutes=settings.WAITLIST_OFFER_TTL_MINUTES)


def send_offer(entry, position_snapshot=None, now=None):
    """Envoie une offre à l'entrée donnée : set `offer_sent_at/expires_at`,
    notification + SSE + email. Ne vérifie pas la file : c'est à l'appelant."""
    now = now or timezone.now()
    entry.offer_sent_at = now
    entry.offer_expires_at = now + _offer_ttl()
    entry.notified_at = now
    if position_snapshot is not None:
        entry.position_snapshot = position_snapshot
    entry.save(update_fields=['offer_sent_at', 'offer_expires_at', 'notified_at', 'position_snapshot'])
    payload = {
        'entry_id': entry.id,
        'barber': entry.barber,
        'date': entry.date.isoformat(),
        'time': entry.time.strftime('%H:%M'),
        'service_name': entry.service_name,
        'offer_expires_at': entry.offer_expires_at.isoformat(),
    }
    _notify_offer(entry, payload)


@transaction.atomic
def rotate_to_next(barber, day, at, now=None):
    """Passe la main au prochain candidat sur ce créneau.

    Si une offre active existe déjà (TTL non expiré, non acceptée), on ne touche
    à rien — le gagnant garde sa priorité (règle « une offre active par créneau
    à la fois »). Sinon, le candidat le plus ancien non encore notifié reçoit
    une nouvelle offre. Renvoie l'entrée qui a reçu l'offre, ou None.

    Chantier #16 Phase 3 Commit 4 : `barber` est un `core.Barber`.
    """
    now = now or timezone.now()
    if slot_start(day, at) - now < NOTIFY_MIN_LEAD:
        return None
    if _slot_has_active_offer(barber, day, at, now):
        return None

    entries = list(
        WaitlistEntry.objects.select_for_update()
        .select_related('client')
        .filter(
            barber_fk=barber, date=day, time=at, offer_accepted_at__isnull=True,
        ).order_by('created_at')
    )
    if not entries:
        return None

    # Premier candidat non encore notifié. Si tous l'ont été (offres passées
    # expirées/refusées), le créneau reste libre : chaque candidat n'a qu'une
    # chance par libération, premier arrivé premier servi.
    next_entry = next((e for e in entries if e.notified_at is None), None)
    if next_entry is None:
        return None
    position = entries.index(next_entry) + 1
    send_offer(next_entry, position_snapshot=position, now=now)
    return next_entry


@transaction.atomic
def expire_stale_offers(now=None):
    """Scanne les offres dont le TTL est dépassé sans acceptation et passe la
    main au suivant. Appelée par le cron `expire_pending_payments`."""
    now = now or timezone.now()
    expired = list(
        WaitlistEntry.objects.select_for_update()
        .filter(
            offer_expires_at__lt=now,
            offer_accepted_at__isnull=True,
        )
    )
    for entry in expired:
        # On "retire" l'offre expirée (notified_at reste : ce candidat ne
        # recevra plus d'offre sur ce créneau, premier arrivé premier servi)
        # et on tente de passer la main.
        entry.offer_expires_at = None
        entry.save(update_fields=['offer_expires_at'])
        rotate_to_next(entry.barber_fk, entry.date, entry.time, now=now)
    return len(expired)


@transaction.atomic
def notify_slot_freed(barber, day, at, now=None):
    """Compat V1 : un créneau vient d'être libéré. Déclenche `rotate_to_next`.
    Retourne 1 si une offre a été envoyée, 0 sinon."""
    return 1 if rotate_to_next(barber, day, at, now=now) else 0


def slot_booked(reservation):
    """Le créneau vient d'être (re)pris : l'alerte du client qui l'a réservé
    est satisfaite, celles des autres se réarment."""
    entries = WaitlistEntry.objects.filter(
        barber_fk=reservation.barber_fk, date=reservation.date, time=reservation.time,
    )
    entries.filter(client_id=reservation.user_id).delete()
    entries.exclude(notified_at__isnull=True).update(
        notified_at=None, offer_sent_at=None, offer_expires_at=None,
    )
