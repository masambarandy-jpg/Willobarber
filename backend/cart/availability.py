"""Blocage des créneaux par les paniers et validation d'un créneau.

Un CartItem bloque son créneau (is_held=True) dès l'ajout au panier. Le
blocage compte :
- panier `open` : tant que son expires_at n'est pas dépassé (filet si le cron
  expire_carts n'est pas configuré : un panier abandonné ne bloque l'agenda
  que HOLD_MINUTES) ;
- panier `checkout` : sans limite de temps — seul expire_carts le libère,
  après avoir vérifié le PaymentIntent chez Stripe (un 3DS lent ne doit pas
  libérer un créneau en cours de paiement).
Les lignes is_held=True périmées sont libérées à la volée (release_stale_holds)
avant qu'un autre panier ne vise le même créneau, à cause de la contrainte
unique_held_slot.

Chantier #16 Phase 3 Commit 4 : les helpers prennent désormais un objet
`core.Barber` (FK) et plus un prénom en string.
"""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from django.db.models import Q
from django.utils import timezone

from core.models import SLOT_BLOCKING_STATUSES, BarberLeave, ClosedPeriod, Reservation
from core.slots import slot_times_for

from .models import Cart, CartItem

SALON_TZ = ZoneInfo('Europe/Brussels')  # comme core.recommendations.SALON_TZ
HOLD_MINUTES = 15
# Délai laissé au paiement avant qu'expire_carts n'interroge Stripe.
CHECKOUT_MINUTES = 10


def hold_deadline(now=None):
    return (now or timezone.now()) + timedelta(minutes=HOLD_MINUTES)


def checkout_deadline(now=None):
    return (now or timezone.now()) + timedelta(minutes=CHECKOUT_MINUTES)


def _live_cart_q(now=None):
    return (
        Q(cart__status=Cart.STATUS_OPEN, cart__expires_at__gt=now or timezone.now())
        | Q(cart__status=Cart.STATUS_CHECKOUT)
    )


def active_holds(now=None):
    return CartItem.objects.filter(_live_cart_q(now), is_held=True)


def _other_users_holds(barber, day, exclude_user=None):
    holds = active_holds().filter(barber_fk=barber, date=day)
    if exclude_user is not None and exclude_user.is_authenticated:
        holds = holds.exclude(cart__user=exclude_user)
    return holds


def held_times(barber, day, exclude_user=None):
    """{'HH:MM'} des créneaux bloqués par les paniers des autres utilisateurs."""
    return {t.strftime('%H:%M') for t in _other_users_holds(barber, day, exclude_user).values_list('time', flat=True)}


def is_slot_held(barber, day, at, exclude_user=None):
    return _other_users_holds(barber, day, exclude_user).filter(time=at).exists()


def release_stale_holds(barber, day, at, now=None):
    """Libère les blocages périmés (panier inactif ou expiré) sur ce créneau."""
    CartItem.objects.filter(is_held=True, barber_fk=barber, date=day, time=at).exclude(
        _live_cart_q(now),
    ).update(is_held=False)


def reservation_on_slot(barber, day, at, lock=False):
    qs = Reservation.objects.filter(barber_fk=barber, date=day, time=at, status__in=SLOT_BLOCKING_STATUSES)
    if lock:
        qs = qs.select_for_update()
    return qs.exists()


def slot_label(barber, day, at):
    """Label humain du créneau — `barber` est un `core.Barber`."""
    return f"{day:%d/%m/%Y} à {at:%H:%M} avec {barber.agenda_key}"


def slot_problem(barber, day, at, now=None):
    """Message d'erreur si le créneau n'est pas réservable (grille, fermeture,
    congé, passé) — None sinon. Ne regarde ni les RDV ni les paniers."""
    label = slot_label(barber, day, at)
    if datetime.combine(day, at, tzinfo=SALON_TZ) <= (now or timezone.now()):
        return f"Le créneau du {label} est déjà passé."
    if ClosedPeriod.objects.filter(start_date__lte=day, end_date__gte=day).exists() \
            or at.strftime('%H:%M') not in slot_times_for(day):
        return f"Le salon est fermé le {label.split(' avec ')[0]}."
    if BarberLeave.objects.filter(barber_fk=barber, start_date__lte=day, end_date__gte=day).exists():
        return f"{barber.agenda_key} est absent le {day:%d/%m/%Y}."
    return None
