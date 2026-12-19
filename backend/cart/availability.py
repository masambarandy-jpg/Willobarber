"""Blocage des créneaux par les paniers et validation d'un créneau.

Un CartItem bloque son créneau (is_held=True) dès l'ajout au panier. Le
blocage ne compte que si le panier est actif (open/checkout) et que son
expires_at n'est pas dépassé : un panier abandonné ne bloque donc l'agenda
que HOLD_MINUTES, même sans tâche d'expiration (étape 3). Les lignes
is_held=True périmées sont libérées à la volée (release_stale_holds) avant
qu'un autre panier ne vise le même créneau, à cause de la contrainte
unique_held_slot.
"""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from django.utils import timezone

from core.models import BarberLeave, ClosedPeriod, Reservation
from core.slots import slot_times_for

from .models import Cart, CartItem

SALON_TZ = ZoneInfo('Europe/Brussels')  # comme core.recommendations.SALON_TZ
HOLD_MINUTES = 15
ACTIVE_RESERVATION_STATUSES = ('pending', 'confirmed')


def hold_deadline(now=None):
    return (now or timezone.now()) + timedelta(minutes=HOLD_MINUTES)


def active_holds(now=None):
    return CartItem.objects.filter(
        is_held=True,
        cart__status__in=Cart.ACTIVE_STATUSES,
        cart__expires_at__gt=now or timezone.now(),
    )


def _other_users_holds(barber, day, exclude_user=None):
    holds = active_holds().filter(barber=barber, date=day)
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
    CartItem.objects.filter(is_held=True, barber=barber, date=day, time=at).exclude(
        cart__status__in=Cart.ACTIVE_STATUSES, cart__expires_at__gt=now or timezone.now(),
    ).update(is_held=False)


def reservation_on_slot(barber, day, at, lock=False):
    qs = Reservation.objects.filter(barber=barber, date=day, time=at, status__in=ACTIVE_RESERVATION_STATUSES)
    if lock:
        qs = qs.select_for_update()
    return qs.exists()


def slot_label(barber, day, at):
    return f"{day:%d/%m/%Y} à {at:%H:%M} avec {barber}"


def slot_problem(barber, day, at, now=None):
    """Message d'erreur si le créneau n'est pas réservable (grille, fermeture,
    congé, passé) — None sinon. Ne regarde ni les RDV ni les paniers."""
    label = slot_label(barber, day, at)
    if datetime.combine(day, at, tzinfo=SALON_TZ) <= (now or timezone.now()):
        return f"Le créneau du {label} est déjà passé."
    if ClosedPeriod.objects.filter(start_date__lte=day, end_date__gte=day).exists() \
            or at.strftime('%H:%M') not in slot_times_for(day):
        return f"Le salon est fermé le {label.split(' avec ')[0]}."
    if BarberLeave.objects.filter(barber=barber, start_date__lte=day, end_date__gte=day).exists():
        return f"{barber} est absent le {day:%d/%m/%Y}."
    return None
