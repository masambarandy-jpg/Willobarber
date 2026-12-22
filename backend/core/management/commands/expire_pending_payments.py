"""Libère les créneaux des pré-réservations Willo non payées (cron Railway, toutes les 5 min)."""
import logging
import threading

import stripe
from django.conf import settings
from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from core import waitlist
from core.models import Reservation
from core.reservation_payments import PENDING_PAYMENT_DELAY

logger = logging.getLogger(__name__)


def _expire(reservation_id):
    """Annule le RDV, sauf s'il a été payé entre-temps. Renvoie le RDV annulé ou None."""
    with transaction.atomic():
        reservation = Reservation.objects.select_for_update().filter(
            pk=reservation_id, status='pending_payment',
        ).first()
        if reservation:
            reservation.status = 'cancelled'
            reservation.save()  # libère le créneau et prévient la liste d'attente (signals.py)
    return reservation


class Command(BaseCommand):
    help = "Annule les réservations en attente de paiement depuis plus de 15 minutes."

    def handle(self, *args, **options):
        stripe.api_key = settings.STRIPE_SECRET_KEY
        stale = Reservation.objects.filter(
            status='pending_payment', created_at__lt=timezone.now() - PENDING_PAYMENT_DELAY,
        ).values_list('id', flat=True)

        count = 0
        for reservation_id in list(stale):
            reservation = _expire(reservation_id)
            if reservation is None:
                continue
            count += 1
            if reservation.payment_intent_id:
                try:
                    stripe.PaymentIntent.cancel(reservation.payment_intent_id)
                except stripe.error.StripeError as e:
                    # Déjà payé : le webhook payment_intent.succeeded rembourse.
                    logger.info("[PAYMENT] %s non annulé (RDV %s) : %s", reservation.payment_intent_id, reservation_id, e)

        # Les emails de liste d'attente partent dans des threads que la fin de
        # la commande interromprait.
        for thread in threading.enumerate():
            if count and thread is not threading.current_thread():
                thread.join(timeout=30)

        # Waitlist V2 : fait aussi tourner la file quand une offre a dépassé
        # son TTL (WAITLIST_OFFER_TTL_MINUTES). Mutualisé ici pour éviter un
        # second service cron Railway, cf. CLAUDE.md.
        rotated = waitlist.expire_stale_offers()

        logger.info("[PAYMENT] expire_pending_payments : %s (waitlist_rotated=%s)", count, rotated)
        self.stdout.write(f"expire_pending_payments : expired={count} waitlist_rotated={rotated}")
