"""Expiration des paniers abandonnés — à lancer toutes les 5 min (cron Railway).

- Panier `open` dont expires_at est dépassé → `expired`, créneaux libérés.
- Panier `checkout` dont expires_at (checkout + CHECKOUT_MINUTES) est dépassé :
  le PaymentIntent est vérifié chez Stripe avant de trancher —
    succeeded          → confirmé comme par le webhook (webhook perdu/en retard)
    processing         → laissé tel quel (paiement en cours de règlement)
    requires_*         → annulé chez Stripe, panier `expired`
    canceled / absent  → panier `expired`
  Une erreur Stripe laisse le panier intact : il sera repris au passage suivant.
"""
import logging

import stripe
from django.conf import settings
from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from cart.models import Cart
from cart.payments import CONFIRMED, confirm_paid_cart

logger = logging.getLogger(__name__)

CANCELLABLE_INTENT_STATUSES = ('requires_payment_method', 'requires_confirmation', 'requires_action')


def _expire(cart_id, expected_status, now):
    """Passe le panier en `expired` s'il n'a pas changé d'état entre-temps."""
    with transaction.atomic():
        cart = Cart.objects.select_for_update().filter(pk=cart_id, status=expected_status).first()
        if cart is None:
            return False
        cart.items.update(is_held=False)
        cart.status = Cart.STATUS_EXPIRED
        cart.save(update_fields=['status', 'updated_at'])
    return True


class Command(BaseCommand):
    help = "Expire les paniers abandonnés et libère leurs créneaux (toutes les 5 min)."

    def add_arguments(self, parser):
        parser.add_argument('--dry-run', action='store_true', help="Affiche sans rien modifier ni appeler Stripe.")

    def handle(self, *args, dry_run=False, **options):
        now = timezone.now()
        stats = {'open_expired': 0, 'checkout_expired': 0, 'confirmed': 0, 'skipped': 0, 'errors': 0}

        stale_open = Cart.objects.filter(status=Cart.STATUS_OPEN, expires_at__lt=now).values_list('id', flat=True)
        for cart_id in list(stale_open):
            if dry_run:
                self.stdout.write(f"[dry-run] panier open {cart_id} → expired")
            elif _expire(cart_id, Cart.STATUS_OPEN, now):
                stats['open_expired'] += 1

        stale_checkout = Cart.objects.filter(status=Cart.STATUS_CHECKOUT, expires_at__lt=now)
        stripe.api_key = settings.STRIPE_SECRET_KEY
        for cart in list(stale_checkout):
            pi_id = cart.stripe_payment_intent_id
            if dry_run:
                self.stdout.write(f"[dry-run] panier checkout {cart.id} (PI {pi_id or '—'}) → vérification Stripe")
                continue
            try:
                intent_status = stripe.PaymentIntent.retrieve(pi_id).status if pi_id else None
                if intent_status == 'succeeded':
                    if confirm_paid_cart(pi_id) == CONFIRMED:
                        stats['confirmed'] += 1
                    continue
                if intent_status == 'processing':
                    stats['skipped'] += 1
                    continue
                if intent_status in CANCELLABLE_INTENT_STATUSES:
                    stripe.PaymentIntent.cancel(pi_id)
                if _expire(cart.id, Cart.STATUS_CHECKOUT, now):
                    stats['checkout_expired'] += 1
            except stripe.error.StripeError as e:
                stats['errors'] += 1
                logger.error("[CART] expire_carts : panier %s (PI %s) non traité : %s", cart.id, pi_id, e)

        summary = ' · '.join(f"{k}={v}" for k, v in stats.items())
        logger.info("[CART] expire_carts : %s", summary)
        self.stdout.write(f"expire_carts : {summary}")
