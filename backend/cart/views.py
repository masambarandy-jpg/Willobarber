"""API du panier multi-prestations (/api/cart/).

Le créneau d'un item est bloqué dès l'ajout (CartItem.is_held, cf.
availability.py). Aucune Reservation n'est créée avant le paiement : elles le
seront par le webhook payment_intent.succeeded (étape 3), comme l'ancien flow
qui ne crée la réservation qu'une fois payée.
"""
import logging

import stripe
from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from boutique.pricing import to_cents
from core.views import get_or_create_stripe_customer

from .availability import (
    hold_deadline, release_stale_holds, reservation_on_slot, slot_label, slot_problem,
)
from .models import Cart, CartItem
from .serializers import CartItemCreateSerializer, CartItemSerializer, CartSerializer

logger = logging.getLogger(__name__)

SLOT_TAKEN = "Le créneau du {} vient d'être réservé. Veuillez en choisir un autre."
SLOT_IN_OTHER_CART = "Le créneau du {} est déjà dans le panier d'un autre client. Veuillez en choisir un autre."
CHECKOUT_LOCKED = "Paiement en cours : le panier ne peut plus être modifié. Annulez-le pour le modifier."


def _error(message, http_status, **extra):
    return Response({'error': message, **extra}, status=http_status)


def _locked_active_cart(user):
    """À appeler dans un atomic : le panier actif (open/checkout) verrouillé, ou None."""
    return Cart.objects.select_for_update().filter(user=user, status__in=Cart.ACTIVE_STATUSES).first()


def _cart_data(cart):
    cart = Cart.objects.prefetch_related('items__service').get(pk=cart.pk)
    return CartSerializer(cart).data


class CurrentCartView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        cart = Cart.objects.filter(user=request.user, status__in=Cart.ACTIVE_STATUSES).first()
        if cart is None:
            try:
                with transaction.atomic():
                    cart = Cart.objects.create(user=request.user)
            except IntegrityError:
                # Deux GET simultanés : l'autre requête vient de créer le panier.
                cart = Cart.objects.get(user=request.user, status__in=Cart.ACTIVE_STATUSES)
        return Response(_cart_data(cart))


class CartItemListView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = CartItemCreateSerializer(data=request.data)
        if not serializer.is_valid():
            errors = serializer.errors
            message = errors['slot'][0] if 'slot' in errors else 'Données invalides.'
            return _error(message, status.HTTP_400_BAD_REQUEST, details=errors)
        data = serializer.validated_data
        barber, day, at = data['barber'], data['date'], data['time']
        label = slot_label(barber, day, at)

        now = timezone.now()
        with transaction.atomic():
            cart = _locked_active_cart(request.user)
            if cart is None:
                return _error("Aucun panier ouvert.", status.HTTP_400_BAD_REQUEST)
            if cart.status != Cart.STATUS_OPEN:
                return _error(CHECKOUT_LOCKED, status.HTTP_409_CONFLICT)
            if cart.items.filter(barber=barber, date=day, time=at).exists():
                return _error(f"Le créneau du {label} est déjà dans votre panier.", status.HTTP_400_BAD_REQUEST)
            if reservation_on_slot(barber, day, at, lock=True):
                return _error(SLOT_TAKEN.format(label), status.HTTP_409_CONFLICT)

            release_stale_holds(barber, day, at, now)
            try:
                with transaction.atomic():
                    item = CartItem.objects.create(
                        cart=cart, service=data['service'], barber=barber, date=day, time=at,
                        beneficiary_name=data.get('beneficiary_name'),
                        price_at_add=data['service'].price,  # snapshot du prix en base
                        is_held=True,
                    )
            except IntegrityError:
                return _error(SLOT_IN_OTHER_CART.format(label), status.HTTP_409_CONFLICT)

            # Chaque ajout prolonge le blocage de tout le panier.
            cart.expires_at = hold_deadline(now)
            cart.save(update_fields=['expires_at', 'updated_at'])

        return Response(
            {'item': CartItemSerializer(item).data, 'cart_total': f"{cart.compute_total():.2f}"},
            status=status.HTTP_201_CREATED,
        )


class CartItemDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request, pk):
        with transaction.atomic():
            item = CartItem.objects.select_related('cart').filter(pk=pk).first()
            if item is None:
                return _error("Article introuvable.", status.HTTP_404_NOT_FOUND)
            if item.cart.user_id != request.user.id:
                return _error("Cet article ne vous appartient pas.", status.HTTP_403_FORBIDDEN)
            cart = Cart.objects.select_for_update().get(pk=item.cart_id)
            if cart.status == Cart.STATUS_CHECKOUT:
                return _error(CHECKOUT_LOCKED, status.HTTP_409_CONFLICT)
            if cart.status != Cart.STATUS_OPEN:
                return _error("Ce panier est clôturé.", status.HTTP_409_CONFLICT)
            item.delete()  # libère le créneau
        return Response(status=status.HTTP_204_NO_CONTENT)


class CheckoutView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        now = timezone.now()
        with transaction.atomic():
            cart = _locked_active_cart(request.user)
            if cart is None:
                return _error("Aucun panier ouvert.", status.HTTP_400_BAD_REQUEST)
            if cart.status != Cart.STATUS_OPEN:
                return _error("Un paiement est déjà en cours pour ce panier.", status.HTTP_409_CONFLICT,
                              payment_intent_id=cart.stripe_payment_intent_id)
            items = list(cart.items.select_related('service'))
            if not items:
                return _error("Votre panier est vide.", status.HTTP_400_BAD_REQUEST)

            for item in items:
                label = slot_label(item.barber, item.date, item.time)
                problem = slot_problem(item.barber, item.date, item.time, now)
                if problem:
                    return _error(problem, status.HTTP_409_CONFLICT, item_id=item.id)
                if reservation_on_slot(item.barber, item.date, item.time, lock=True):
                    return _error(SLOT_TAKEN.format(label), status.HTTP_409_CONFLICT, item_id=item.id)
                # Blocage expiré depuis l'ajout : on le reprend, sauf si un autre
                # panier a pris le créneau entre-temps.
                if not item.is_held:
                    release_stale_holds(item.barber, item.date, item.time, now)
                    try:
                        with transaction.atomic():
                            item.is_held = True
                            item.save(update_fields=['is_held'])
                    except IntegrityError:
                        return _error(SLOT_IN_OTHER_CART.format(label), status.HTTP_409_CONFLICT, item_id=item.id)

            cart.status = Cart.STATUS_CHECKOUT
            cart.total_amount = cart.compute_total()  # serveur uniquement, jamais le client
            cart.expires_at = hold_deadline(now)
            cart.save(update_fields=['status', 'total_amount', 'expires_at', 'updated_at'])

        # Hors transaction : pas de verrou en base pendant l'appel réseau.
        stripe.api_key = settings.STRIPE_SECRET_KEY
        params = {
            'amount': to_cents(cart.total_amount),
            'currency': 'eur',
            'metadata': {'kind': 'cart', 'cart_id': cart.id, 'user_id': request.user.id},
        }
        try:
            customer = get_or_create_stripe_customer(request.user)
            params.update(customer=customer.id, setup_future_usage='on_session')
        except stripe.error.StripeError as e:
            # Comme l'ancien flow : la mémorisation de carte est un bonus.
            logger.warning("[CART] Customer Stripe indisponible pour user %s: %s", request.user.id, e)

        try:
            intent = stripe.PaymentIntent.create(**params)
        except stripe.error.StripeError as e:
            logger.error("[CART] PaymentIntent KO pour panier %s: %s", cart.id, e)
            with transaction.atomic():
                # Retour à l'état « open » : les créneaux restent bloqués, l'utilisateur peut retenter.
                cart = Cart.objects.select_for_update().get(pk=cart.pk)
                cart.status = Cart.STATUS_OPEN
                cart.total_amount = None
                cart.expires_at = hold_deadline()
                cart.save(update_fields=['status', 'total_amount', 'expires_at', 'updated_at'])
            return _error("Le paiement est momentanément indisponible. Votre panier est conservé, "
                          "veuillez réessayer.", status.HTTP_502_BAD_GATEWAY)

        cart.stripe_payment_intent_id = intent.id
        cart.save(update_fields=['stripe_payment_intent_id', 'updated_at'])
        return Response({
            # dual casing for mobile compatibility
            'client_secret': intent.client_secret,
            'clientSecret': intent.client_secret,
            'payment_intent_id': intent.id,
            'cart': _cart_data(cart),
        })


class CancelCartView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        with transaction.atomic():
            cart = _locked_active_cart(request.user)
            if cart is None:
                return _error("Aucun panier à annuler.", status.HTTP_404_NOT_FOUND)

            if cart.stripe_payment_intent_id:
                stripe.api_key = settings.STRIPE_SECRET_KEY
                try:
                    intent = stripe.PaymentIntent.retrieve(cart.stripe_payment_intent_id)
                    if intent.status == 'succeeded':
                        return _error("Ce panier est déjà payé : annulez plutôt les rendez-vous concernés.",
                                      status.HTTP_409_CONFLICT)
                    if intent.status != 'canceled':
                        stripe.PaymentIntent.cancel(cart.stripe_payment_intent_id)
                except stripe.error.StripeError as e:
                    logger.error("[CART] Annulation PaymentIntent KO pour panier %s: %s", cart.id, e)
                    return _error("Impossible d'annuler le paiement pour le moment, veuillez réessayer.",
                                  status.HTTP_502_BAD_GATEWAY)

            cart.items.update(is_held=False)
            cart.status = Cart.STATUS_CANCELLED
            cart.save(update_fields=['status', 'updated_at'])
        return Response(_cart_data(cart))
