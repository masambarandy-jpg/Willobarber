"""Suggestion des créneaux disponibles les plus proches d'un horaire demandé.

Utilisé à deux endroits :
- Chat Willo (`find_nearest_slots`) : quand le modèle a besoin de proposer une
  alternative à un créneau pris ou ambigu, il cite exactement ce que renvoie
  l'outil ; aucune supposition.
- Mobile `book.tsx` (`GET /api/reservations/nearest-slots/`) : quand le client
  tape sur un créneau non disponible, l'app lui propose immédiatement les N
  plus proches dans le temps.

La recherche balaie une fenêtre de `window_days` jours autour de la date
demandée (par défaut 7 jours avant/après, borné à aujourd'hui) et applique les
mêmes garde-fous que `get_available_slots` du chatbot et que
`cart.availability` : horaires du salon, fermetures exceptionnelles, congés
barbier, RDV existants, créneaux retenus par un panier d'un autre client.
"""
from datetime import datetime, timedelta

from cart.availability import held_times
from .models import BARBER_CHOICES, BarberLeave, CANCELLED_STATUSES, ClosedPeriod, Reservation
from .recommendations import SALON_TZ, salon_now
from .slots import slot_times_for, slot_within_hours, weekly_hours

DEFAULT_COUNT = 3
MAX_COUNT = 10
DEFAULT_WINDOW_DAYS = 7
MAX_WINDOW_DAYS = 30

_BARBER_NAMES = [key for key, _ in BARBER_CHOICES]


def _active_barbers(statuses):
    """Prénom d'agenda avec un statut réservable (Actif, ou inconnu = réservable)."""
    return [b for b in _BARBER_NAMES if statuses.get(b, 'Actif') == 'Actif']


def _barber_statuses():
    """Même logique que `tools._barber_statuses` : fiche la plus avantageuse gagne."""
    from .models import Barber
    out = {}
    for name, status in Barber.objects.values_list('name', 'status'):
        key = (name or '').strip().split(' ')[0]
        key = next((k for k in _BARBER_NAMES if k.lower() == key.lower()), None)
        if key and out.get(key) != 'Actif':
            out[key] = status
    return out


def _slot_dt(day, hhmm):
    h, m = hhmm.split(':')
    return datetime(day.year, day.month, day.day, int(h), int(m), tzinfo=SALON_TZ)


def nearest_available_slots(user, service, requested_dt, barber=None, count=DEFAULT_COUNT,
                            window_days=DEFAULT_WINDOW_DAYS, now=None):
    """Renvoie jusqu'à `count` créneaux libres pour `service`, triés par proximité
    de `requested_dt` (datetime aware, TZ salon). `barber` : prénom d'agenda
    pour filtrer, ou None pour tous les barbiers actifs.

    Ignore un créneau déjà passé, un jour fermé (horaire ou exceptionnel), un
    barbier en congé, un RDV non annulé, un créneau retenu par le panier d'un
    autre client. Le créneau demandé lui-même est exclu du résultat : c'est
    une suggestion d'alternative.
    """
    now = now or salon_now()
    count = max(1, min(int(count or DEFAULT_COUNT), MAX_COUNT))
    window_days = max(1, min(int(window_days or DEFAULT_WINDOW_DAYS), MAX_WINDOW_DAYS))

    statuses = _barber_statuses()
    candidates = [barber] if barber else _active_barbers(statuses)
    if barber and statuses.get(barber, 'Actif') != 'Actif':
        return []

    hours = weekly_hours()
    first_day = max(requested_dt.date() - timedelta(days=window_days), now.date())
    last_day = requested_dt.date() + timedelta(days=window_days)
    closures = {
        (p.start_date, p.end_date)
        for p in ClosedPeriod.objects.filter(end_date__gte=first_day, start_date__lte=last_day)
    }
    leaves = {
        (leave.barber, leave.start_date, leave.end_date)
        for leave in BarberLeave.objects.filter(
            barber__in=candidates, end_date__gte=first_day, start_date__lte=last_day,
        )
    }

    def _closed(day):
        return any(start <= day <= end for start, end in closures)

    def _on_leave(b, day):
        return any(bb == b and start <= day <= end for bb, start, end in leaves)

    # Taken = RDV non annulé, par (barber, date, "HH:MM").
    taken = {b: {} for b in candidates}
    for b, d, at in (
        Reservation.objects.filter(
            barber__in=candidates, date__gte=first_day, date__lte=last_day,
        ).exclude(status__in=CANCELLED_STATUSES).values_list('barber', 'date', 'time')
    ):
        taken[b].setdefault(d, set()).add(at.strftime('%H:%M'))

    # Cache des créneaux retenus par un panier d'un autre client : une entrée
    # par (barber, date), peuplée à la volée.
    held_cache = {}

    def _held(b, day):
        key = (b, day)
        if key not in held_cache:
            held_cache[key] = held_times(b, day, exclude_user=user)
        return held_cache[key]

    results = []
    requested_label = requested_dt.strftime('%Y-%m-%d %H:%M')
    day_cursor = first_day
    while day_cursor <= last_day:
        if _closed(day_cursor):
            day_cursor += timedelta(days=1)
            continue
        day_slots = slot_times_for(day_cursor, hours)
        if not day_slots:
            day_cursor += timedelta(days=1)
            continue
        for hhmm in day_slots:
            if not slot_within_hours(day_cursor, hhmm, service.duration, hours):
                continue
            slot_dt = _slot_dt(day_cursor, hhmm)
            if slot_dt <= now:
                continue
            delta = abs(int((slot_dt - requested_dt).total_seconds() // 60))
            for candidate in candidates:
                if _on_leave(candidate, day_cursor):
                    continue
                if hhmm in taken[candidate].get(day_cursor, ()):
                    continue
                if hhmm in _held(candidate, day_cursor):
                    continue
                if (
                    barber is not None
                    and candidate == barber
                    and slot_dt.strftime('%Y-%m-%d %H:%M') == requested_label
                ):
                    # Le créneau demandé lui-même n'est pas une « alternative ».
                    # Avec barber=None, un autre coiffeur à la même heure reste
                    # une suggestion valide.
                    continue
                results.append({
                    'date': day_cursor.isoformat(),
                    'time': hhmm,
                    'barber': candidate,
                    'duration_minutes': service.duration,
                    'delta_minutes': delta,
                })
        day_cursor += timedelta(days=1)

    results.sort(key=lambda s: (s['delta_minutes'], s['date'], s['time'], s['barber']))
    return results[:count]
