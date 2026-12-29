"""Issue d'un paiement de panier — logique commune au webhook Stripe, à la
commande expire_carts et au checkout par carte enregistrée.

Un panier payé devient un groupe de réservations, comme un groupe d'enfants
de l'ancien flow (cf. Reservation.parent_reservation) : la 1re (la plus tôt)
porte le PaymentIntent et le total payé, les suivantes pointent vers elle avec
amount_paid=0. Remboursements, annulation en cascade, frais tardifs et stats
de core fonctionnent ainsi sans modification. Statut 'pending', comme toute
réservation payée de l'ancien flow.
"""
import logging

import stripe
from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone

from core.loyalty import reservation_points
from core.models import Reservation

from .availability import hold_deadline
from .emails import queue_auto_refund_emails, queue_auto_refund_failure_alert, queue_cart_confirmation_email
from .models import Cart

logger = logging.getLogger(__name__)

# Résultats de confirm_paid_cart.
CONFIRMED = 'confirmed'
ALREADY_DONE = 'already_done'
UNKNOWN = 'unknown'
REFUNDED = 'refunded'
REFUND_FAILED = 'refund_failed'


def _create_group(cart, payment_intent_id):
    items = list(cart.items.select_related('service', 'variant').order_by('date', 'time', 'id'))
    parent = None
    points = 0
    for item in items:
        reservation = Reservation.objects.create(
            user=cart.user, service=item.service, date=item.date, time=item.time,
            # Chantier #16 Phase 3 Commit 4 — FK barber uniquement.
            barber_fk=item.barber_fk,
            # Chantier "service variantes V1.5" partie 2/2 — propagation panier
            # → RDV : le dashboard et l'email de confirmation voient la variante.
            variant=item.variant,
            status='pending',
            payment_status='paid_online', payment_method='card',
            payment_intent_id=payment_intent_id if parent is None else '',
            amount_paid=cart.total_amount if parent is None else 0,
            child_count=1,
            parent_reservation=parent,
        )
        parent = parent or reservation
        item.reservation = reservation
        item.is_held = False
        item.save(update_fields=['reservation', 'is_held'])
        points += reservation_points(reservation)
    # Points fidélité : même barème que l'ancien flow (perform_create), par RDV.
    user = cart.user
    user.loyalty_points = (user.loyalty_points or 0) + points
    user.save(update_fields=['loyalty_points'])


def _refund(cart, reason):
    """Remboursement intégral du panier — appelé sous verrou du panier."""
    stripe.api_key = settings.STRIPE_SECRET_KEY
    try:
        refund = stripe.Refund.create(
            payment_intent=cart.stripe_payment_intent_id,
            idempotency_key=f"cart-refund-{cart.id}-{cart.stripe_payment_intent_id}",
        )
    except stripe.error.StripeError as e:
        logger.error("[CART] Remboursement auto KO panier %s (%s): %s", cart.id, reason, e)
        cart.items.update(is_held=False)
        cart.status = Cart.STATUS_CANCELLED
        cart.save(update_fields=['status', 'updated_at'])
        queue_auto_refund_failure_alert(cart, f"{reason} — {e}")
        return REFUND_FAILED
    logger.warning("[CART] Panier %s remboursé automatiquement (%s) : %s", cart.id, reason, refund.id)
    cart.items.update(is_held=False)
    cart.refund_id = refund.id
    cart.status = Cart.STATUS_CANCELLED
    cart.save(update_fields=['refund_id', 'status', 'updated_at'])
    queue_auto_refund_emails(cart, reason)
    return REFUNDED


def confirm_paid_cart(payment_intent_id, app_url=None):
    """PaymentIntent réglé → réservations du panier, ou remboursement intégral
    si elles ne peuvent pas toutes être créées. Idempotent."""
    with transaction.atomic():
        cart = (Cart.objects.select_for_update().select_related('user')
                .filter(stripe_payment_intent_id=payment_intent_id).first())
        if cart is None:
            return UNKNOWN
        if cart.status == Cart.STATUS_PAID or cart.refund_id:
            return ALREADY_DONE
        if cart.status != Cart.STATUS_CHECKOUT:
            # Annulé ou expiré pendant que le client payait : l'argent est pris
            # mais les créneaux ont pu être repris → tout est remboursé.
            return _refund(cart, f"panier {cart.get_status_display().lower()} au moment du paiement")
        try:
            with transaction.atomic():
                _create_group(cart, payment_intent_id)
        except IntegrityError:
            return _refund(cart, "un créneau a été réservé entre-temps")

        cart.status = Cart.STATUS_PAID
        cart.paid_at = timezone.now()
        cart.save(update_fields=['status', 'paid_at', 'updated_at'])
        queue_cart_confirmation_email(cart, app_url or settings.APP_URL or None)
    logger.info("[CART] Panier %s payé (%s)", cart.id, payment_intent_id)
    return CONFIRMED


def release_failed_payment(payment_intent_id):
    """Paiement refusé : le PaymentIntent est annulé chez Stripe (le mobile ne
    pourra plus le payer avec une autre carte → pas de double débit), le panier
    redevient `open` avec ses créneaux toujours bloqués."""
    with transaction.atomic():
        cart = Cart.objects.select_for_update().filter(stripe_payment_intent_id=payment_intent_id).first()
        if cart is None or cart.status != Cart.STATUS_CHECKOUT:
            return False
        stripe.api_key = settings.STRIPE_SECRET_KEY
        try:
            stripe.PaymentIntent.cancel(payment_intent_id)
        except stripe.error.StripeError as e:
            # Ex. le client a réussi entre-temps avec une autre carte : on ne
            # rouvre rien, expire_carts tranchera d'après le statut réel.
            logger.error("[CART] Annulation PI %s KO après échec de paiement: %s", payment_intent_id, e)
            return False
        cart.status = Cart.STATUS_OPEN
        cart.stripe_payment_intent_id = None
        cart.total_amount = None
        cart.expires_at = hold_deadline()
        cart.save(update_fields=['status', 'stripe_payment_intent_id', 'total_amount', 'expires_at', 'updated_at'])
    logger.info("[CART] Paiement refusé, panier %s rouvert", cart.id)
    return True
