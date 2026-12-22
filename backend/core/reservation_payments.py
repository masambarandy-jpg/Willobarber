"""Paiement en ligne d'une réservation déjà créée (pré-réservation Willo).

Le RDV et le type de paiement sont lus dans les métadonnées du PaymentIntent,
posées par create_payment_intent : elles restent fiables si le client a ouvert
plusieurs paiements (acompte puis totalité) pour le même RDV.
"""
import logging
from datetime import timedelta
from decimal import Decimal

import stripe
from django.conf import settings
from django.db import transaction
from django.db.models import F

from .loyalty import reservation_points
from .models import Reservation, User

logger = logging.getLogger(__name__)

# Durée pendant laquelle une pré-réservation bloque son créneau sans paiement.
PENDING_PAYMENT_DELAY = timedelta(minutes=15)


def confirm_reservation_payment(intent):
    """PaymentIntent réglé → RDV confirmé, ou remboursement si ce paiement ne
    peut plus lui servir (RDV expiré, déjà payé). Idempotent.

    Renvoie le RDV s'il vient d'être confirmé, sinon None. Lève StripeError si
    le remboursement échoue."""
    metadata = intent.metadata.to_dict() if intent.metadata else {}
    reservation_id = metadata.get('reservation_id')
    if not reservation_id:
        return None  # panier, boutique ou RDV payé avant sa création (book.tsx)

    with transaction.atomic():
        reservation = Reservation.objects.select_for_update().filter(pk=reservation_id).first()
        if reservation and reservation.payment_intent_id == intent.id and reservation.payment_status == 'paid_online':
            return None  # événement renvoyé par Stripe
        if reservation and reservation.status == 'pending_payment':
            reservation.payment_intent_id = intent.id
            reservation.payment_status = 'paid_online'
            reservation.amount_paid = Decimal(intent.amount_received) / 100
            reservation.status = 'pending'
            reservation.save()  # notifie le barbier (signals.py)
            # Points fidélité : attribués au paiement, pas à la pré-réservation.
            points = reservation_points(reservation)
            # Un groupe d'enfants (book.tsx counter) = 1 PaymentIntent, N
            # réservations liées par parent_reservation. Le paiement confirme
            # tout le groupe et cumule les points de chaque coupe.
            for child in Reservation.objects.select_for_update().filter(
                parent_reservation_id=reservation.id, status='pending_payment',
            ):
                child.status = 'pending'
                child.save()
                points += reservation_points(child)
            User.objects.filter(pk=reservation.user_id).update(
                loyalty_points=F('loyalty_points') + points,
            )
            logger.info("[PAYMENT] RDV %s confirmé (%s)", reservation.id, intent.id)
            return reservation

    _refund(intent.id, reservation_id, reservation.status if reservation else 'supprimé')
    return None


def _refund(payment_intent_id, reservation_id, reservation_status):
    stripe.api_key = settings.STRIPE_SECRET_KEY
    try:
        stripe.Refund.create(
            payment_intent=payment_intent_id, idempotency_key=f'reservation-refund-{payment_intent_id}',
        )
    except stripe.error.StripeError as e:
        if e.code == 'charge_already_refunded':
            return
        logger.error("[PAYMENT] Remboursement KO de %s (RDV %s) : %s", payment_intent_id, reservation_id, e)
        raise
    logger.warning(
        "[PAYMENT] %s remboursé : RDV %s en statut %s au moment du paiement",
        payment_intent_id, reservation_id, reservation_status,
    )
