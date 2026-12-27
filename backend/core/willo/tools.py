"""Outils (tool use) de Willo : schémas envoyés au modèle et leur exécution.

Chaque execute_<nom>(user, **kwargs) renvoie un dict JSON-sérialisable. Une
erreur métier est un résultat comme un autre ({"error": code, "message": ...}),
lisible par le modèle, et journalisée côté serveur. Aucune exception ne sort
d'un execute_* : le décorateur @tool rattrape l'imprévu (bug, arguments
inattendus) et le transforme lui aussi en erreur lisible.

Les règles de réservation sont celles de l'app (ReservationViewSet.create,
available_slots, cart.availability) : grille des horaires du salon, fermetures
exceptionnelles, congés des barbiers, créneaux pris ou bloqués par un panier,
clients bannis.
"""
import functools
import inspect
import logging
from datetime import datetime, timedelta

from django.conf import settings
from django.db import IntegrityError, transaction

from cart.availability import held_times, is_slot_held, reservation_on_slot
from core.barbers import resolve_barber
from core.models import (
    BARBER_CHOICES, CANCELLED_STATUSES, SLOT_BLOCKING_STATUSES,
    Barber, BarberLeave, ClientMedia, ClosedPeriod, PhotoAnalysis, Reservation, Service,
)
from core.recommendations import SALON_TZ, salon_now
from core.slots import minutes_to_hhmm, slot_times_for, slot_within_hours, weekly_hours

from core.suggestions import DEFAULT_COUNT as NEAREST_DEFAULT_COUNT, nearest_available_slots

from .system_prompt import format_date_fr

logger = logging.getLogger(__name__)

ANY_BARBER = 'any'
# Ce que le modèle peut écrire pour « pas de préférence ».
ANY_BARBER_ALIASES = {'any', 'premier disponible', 'peu importe', 'indifférent', 'no preference', ''}
MAX_DURATION_MINUTES = 8 * 60
MAX_UPCOMING_APPOINTMENTS = 10
UPCOMING_CLOSURES_LIMIT = 10
USUAL_SERVICE_HISTORY_LIMIT = 10
USUAL_SERVICE_MIN_HISTORY = 2

WEEKDAY_NAMES = ('lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche')
BARBER_NAMES = [key for key, _ in BARBER_CHOICES]


TOOLS = [
    {
        "name": "list_services",
        "description": "Liste toutes les prestations proposées (nom, prix, durée, catégorie).",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "list_barbers",
        "description": "Liste les barbiers actifs du salon.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "get_opening_hours",
        "description": "Renvoie les horaires d'ouverture du salon et les fermetures exceptionnelles à venir.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "get_available_slots",
        "description": "Récupère les créneaux libres pour une date, un barbier et une durée de prestation.",
        "input_schema": {
            "type": "object",
            "properties": {
                "date": {"type": "string", "format": "date", "description": "Date au format YYYY-MM-DD"},
                "barber": {
                    "type": "string",
                    "description": "Nom du barbier (Willo, Malik, Idris) ou 'any' pour premier disponible",
                },
                "service_duration_minutes": {"type": "integer", "description": "Durée en minutes de la prestation"},
            },
            "required": ["date", "service_duration_minutes"],
        },
    },
    {
        "name": "get_my_upcoming_appointments",
        "description": "Renvoie les RDV à venir du client authentifié.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "find_nearest_slots",
        "description": (
            "Propose les créneaux libres les plus proches (dans le temps) d'une date/heure demandée "
            "pour une prestation : à appeler dès qu'un créneau est pris, hors horaires, ou pour "
            "suggérer une alternative. Fenêtre par défaut ±7 jours."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "service_id": {"type": "integer"},
                "datetime": {
                    "type": "string",
                    "description": "Horaire demandé au format 'YYYY-MM-DD HH:MM' (heure de Bruxelles).",
                },
                "barber": {
                    "type": "string",
                    "description": "Nom du barbier (Willo, Malik, Idris) ou 'any' pour tous.",
                },
                "count": {"type": "integer", "description": "Nombre de suggestions (1-10, défaut 3)."},
            },
            "required": ["service_id", "datetime"],
        },
    },
    {
        "name": "get_client_usual_service",
        "description": (
            "Identifie la prestation habituelle du client à partir de ses derniers RDV honorés. "
            "À appeler une fois en début de conversation pour reconnaître un « comme d'habitude »."
        ),
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "create_pending_reservation",
        "description": (
            "Crée une réservation en statut pending_payment. "
            "À appeler SEULEMENT après confirmation explicite du client avec résumé."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "service_id": {"type": "integer"},
                "barber": {"type": "string", "description": "Willo, Malik, Idris, ou 'any'"},
                "date": {"type": "string", "format": "date"},
                "time": {"type": "string", "description": "HH:MM"},
            },
            "required": ["service_id", "barber", "date", "time"],
        },
    },
]


class ToolError(Exception):
    """Erreur métier interne, convertie en {"error", "message"} par @tool."""

    def __init__(self, code, message, **extra):
        super().__init__(message)
        self.code = code
        self.message = message
        self.extra = extra


def _error(code, message, **extra):
    return {'error': code, 'message': message, **extra}


def tool(fn):
    """Garantit qu'un execute_* renvoie toujours un dict, et journalise ses erreurs."""
    signature = inspect.signature(fn)

    @functools.wraps(fn)
    def wrapper(user, **kwargs):
        user_id = getattr(user, 'pk', None)
        try:
            signature.bind(user, **kwargs)
        except TypeError as exc:
            # Argument manquant ou inattendu envoyé par le modèle.
            logger.warning('[WILLO] %s : arguments invalides user=%s args=%s (%s)', fn.__name__, user_id, kwargs, exc)
            return _error('invalid_arguments', f"Arguments invalides pour cet outil : {exc}")
        try:
            return fn(user, **kwargs)
        except ToolError as exc:
            logger.info('[WILLO] %s refusé (%s) user=%s args=%s', fn.__name__, exc.code, user_id, kwargs)
            return _error(exc.code, exc.message, **exc.extra)
        except Exception:
            logger.exception('[WILLO] %s : erreur inattendue user=%s args=%s', fn.__name__, user_id, kwargs)
            return _error('internal_error', "Erreur technique côté salon. Propose au client de réessayer plus tard.")
    return wrapper


# ─── Validation des arguments ────────────────────────────────────────────────

def _parse_date(value):
    try:
        return datetime.strptime(str(value).strip(), '%Y-%m-%d').date()
    except ValueError:
        raise ToolError('invalid_date', f"Date « {value} » invalide : format attendu YYYY-MM-DD.")


def _parse_time(value):
    try:
        return datetime.strptime(str(value).strip()[:5], '%H:%M').time()
    except ValueError:
        raise ToolError('invalid_time', f"Heure « {value} » invalide : format attendu HH:MM.")


def _parse_duration(value):
    try:
        minutes = int(value)
    except (TypeError, ValueError):
        minutes = 0
    if not 0 < minutes <= MAX_DURATION_MINUTES:
        raise ToolError('invalid_duration', f"Durée « {value} » invalide : un nombre de minutes entre 1 et {MAX_DURATION_MINUTES}.")
    return minutes


def _barber_statuses():
    """{prénom d'agenda: statut} d'après la fiche équipe (Barber.name = « Willo Diallo »)."""
    statuses = {}
    for name, status in Barber.objects.values_list('name', 'status'):
        key = _agenda_key(name)
        # Une fiche Actif l'emporte sur une éventuelle fiche Absent en doublon.
        if key and statuses.get(key) != 'Actif':
            statuses[key] = status
    return statuses


def _agenda_key(name):
    """« Malik Haddad », « malik » -> « Malik » ; None si ce n'est pas un agenda du salon."""
    first = (name or '').strip().split(' ')[0].lower()
    return next((key for key in BARBER_NAMES if key.lower() == first), None)


def _active_barbers():
    """Agendas réservables, dans l'ordre de BARBER_CHOICES. Un prénom sans fiche
    équipe reste réservable, comme dans le reste de l'app."""
    statuses = _barber_statuses()
    return [key for key in BARBER_NAMES if statuses.get(key, 'Actif') == 'Actif']


def _resolve_barber(value):
    """Prénom d'agenda, ou ANY_BARBER."""
    if value is None or str(value).strip().lower() in ANY_BARBER_ALIASES:
        return ANY_BARBER
    key = _agenda_key(str(value))
    if key is None:
        raise ToolError(
            'unknown_barber',
            f"Barbier « {value} » inconnu. Barbiers possibles : {', '.join(BARBER_NAMES)} ou 'any'.",
        )
    if key not in _active_barbers():
        raise ToolError(
            'barber_inactive',
            f"{key} n'est pas disponible en ce moment. Propose un autre barbier ou le premier disponible.",
        )
    return key


def _check_day_open(day, now):
    """Jour passé ou salon fermé (horaires hebdo, fermeture exceptionnelle)."""
    if day < now.date():
        raise ToolError('past_date', f"Le {format_date_fr(day)} est déjà passé. Demande une date à venir.")
    closure = ClosedPeriod.objects.filter(start_date__lte=day, end_date__gte=day).first()
    if closure:
        raise ToolError('closed_day', f"Le salon est exceptionnellement fermé le {format_date_fr(day)} ({closure.reason}).")
    if not slot_times_for(day):
        raise ToolError('closed_day', f"Le salon est fermé le {WEEKDAY_NAMES[day.weekday()]} ({format_date_fr(day)}).")


def _on_leave(barber, day):
    return BarberLeave.objects.filter(barber=barber, start_date__lte=day, end_date__gte=day).exists()


def _slot_start(day, at):
    return datetime.combine(day, at, tzinfo=SALON_TZ)


# ─── Outils ──────────────────────────────────────────────────────────────────

@tool
def execute_list_services(user):
    """Liste toutes les prestations proposées (nom, prix, durée, catégorie)."""
    labels = dict(Service.CATEGORY_CHOICES)
    order = [key for key, _ in Service.CATEGORY_CHOICES]
    groups = {}
    for service in Service.objects.order_by('price', 'name'):
        groups.setdefault(service.category, []).append({
            'id': service.id,
            'name': service.name,
            'price_eur': f"{service.price:.2f}",
            'duration_minutes': service.duration,
        })
    categories = [
        {'category': key, 'label': labels.get(key, key), 'services': groups[key]}
        for key in sorted(groups, key=lambda k: order.index(k) if k in order else len(order))
    ]
    return {'categories': categories, 'count': sum(len(c['services']) for c in categories)}


@tool
def execute_list_barbers(user):
    """Liste les barbiers actifs du salon."""
    barbers = [
        {
            'name': barber.name,
            # Nom à passer à get_available_slots / create_pending_reservation.
            'booking_name': _agenda_key(barber.name),
            'role': barber.role,
            'specialties': list(barber.specialties or []),
        }
        for barber in Barber.objects.filter(status='Actif')
    ]
    return {'barbers': barbers, 'any_option': "'any' : premier barbier disponible"}


@tool
def execute_get_opening_hours(user):
    """Renvoie les horaires d'ouverture du salon et les fermetures exceptionnelles à venir."""
    hours = weekly_hours()
    weekly = []
    for weekday in range(7):
        span = hours[weekday]
        weekly.append({
            'day': WEEKDAY_NAMES[weekday],
            'closed': span is None,
            'open': minutes_to_hhmm(span[0]) if span else None,
            'close': minutes_to_hhmm(span[1] % (24 * 60)) if span else None,
        })
    today = salon_now().date()
    closures = [
        {
            'start_date': period.start_date.isoformat(),
            'end_date': period.end_date.isoformat(),
            'label': (
                format_date_fr(period.start_date) if period.start_date == period.end_date
                else f"du {format_date_fr(period.start_date)} au {format_date_fr(period.end_date)}"
            ),
            'reason': period.reason,
        }
        for period in ClosedPeriod.objects.filter(end_date__gte=today).order_by('start_date')[:UPCOMING_CLOSURES_LIMIT]
    ]
    return {'weekly_hours': weekly, 'upcoming_closures': closures}


@tool
def execute_get_available_slots(user, date, service_duration_minutes, barber=ANY_BARBER):
    """Récupère les créneaux libres pour une date, un barbier et une durée de prestation."""
    now = salon_now()
    day = _parse_date(date)
    duration = _parse_duration(service_duration_minutes)
    wanted = _resolve_barber(barber)
    _check_day_open(day, now)

    candidates = _active_barbers() if wanted == ANY_BARBER else [wanted]
    on_leave = [b for b in candidates if _on_leave(b, day)]
    candidates = [b for b in candidates if b not in on_leave]
    if not candidates:
        names = ', '.join(on_leave) or 'aucun barbier actif'
        raise ToolError('barber_on_leave', f"Indisponible le {format_date_fr(day)} : {names} en congé. Propose une autre date.")

    # Même définition d'un créneau pris que /api/slots/available/ : tout RDV non
    # annulé, plus les créneaux bloqués par le panier d'un autre client.
    taken = {b: set() for b in candidates}
    for b, at in (
        Reservation.objects.filter(barber__in=candidates, date=day)
        .exclude(status__in=CANCELLED_STATUSES).values_list('barber', 'time')
    ):
        taken[b].add(at.strftime('%H:%M'))
    for b in candidates:
        taken[b] |= held_times(b, day, exclude_user=user)

    hours = weekly_hours()
    slots = []
    for hhmm in slot_times_for(day, hours):
        # La prestation doit se terminer avant la fermeture.
        if not slot_within_hours(day, hhmm, duration, hours):
            continue
        if _slot_start(day, _parse_time(hhmm)) <= now:
            continue
        free = [b for b in candidates if hhmm not in taken[b]]
        if free:
            slots.append({'time': hhmm, 'barbers': free})

    result = {
        'date': day.isoformat(),
        'date_label': format_date_fr(day),
        'barber': wanted,
        'service_duration_minutes': duration,
        'slots': slots,
    }
    if on_leave:
        result['barbers_on_leave'] = on_leave
    if not slots:
        result['message'] = "Aucun créneau libre ce jour-là pour cette prestation. Propose une autre date ou un autre barbier."
    return result


@tool
def execute_find_nearest_slots(user, service_id, datetime, barber=ANY_BARBER, count=NEAREST_DEFAULT_COUNT):
    """Propose les créneaux libres les plus proches (dans le temps) d'une date/heure demandée pour une prestation : à appeler dès qu'un créneau est pris, hors horaires, ou pour suggérer une alternative. Fenêtre par défaut ±7 jours."""
    try:
        service = Service.objects.get(pk=int(service_id))
    except (Service.DoesNotExist, TypeError, ValueError):
        raise ToolError(
            'unknown_service',
            f"Prestation {service_id} introuvable. Appelle list_services pour l'identifiant exact.",
        )
    try:
        day_part, time_part = str(datetime).strip().split(' ', 1)
    except ValueError:
        raise ToolError('invalid_datetime', "Format attendu : 'YYYY-MM-DD HH:MM'.")
    day = _parse_date(day_part)
    at = _parse_time(time_part)
    wanted = _resolve_barber(barber)
    requested_dt = _slot_start(day, at)

    suggestions = nearest_available_slots(
        user, service, requested_dt,
        barber=None if wanted == ANY_BARBER else wanted,
        count=count,
    )
    enriched = [
        {**s, 'date_label': format_date_fr(_parse_date(s['date']))} for s in suggestions
    ]
    result = {
        'requested_datetime': f"{day.isoformat()} {at.strftime('%H:%M')}",
        'barber': wanted,
        'service_id': service.id,
        'service_name': service.name,
        'slots': enriched,
    }
    if not enriched:
        result['message'] = (
            "Aucun créneau libre dans la fenêtre proche. Propose au client de rejoindre la liste d'attente "
            "ou d'élargir ses critères."
        )
    return result


@tool
def execute_get_my_upcoming_appointments(user):
    """Renvoie les RDV à venir du client authentifié."""
    now = salon_now()
    reservations = (
        Reservation.objects
        .filter(user=user, status__in=SLOT_BLOCKING_STATUSES, date__gte=now.date())
        .select_related('service')
        .order_by('date', 'time')
    )
    appointments = []
    for r in reservations:
        if _slot_start(r.date, r.time) <= now:
            continue
        appointments.append({
            'reservation_id': r.id,
            'date': r.date.isoformat(),
            'date_label': format_date_fr(r.date),
            'time': r.time.strftime('%H:%M'),
            'barber': r.barber,
            'service': r.service.name,
            'price_eur': f"{r.service.price:.2f}",
            'status': r.status,
            'status_label': r.get_status_display(),
        })
        if len(appointments) == MAX_UPCOMING_APPOINTMENTS:
            break
    return {'appointments': appointments, 'count': len(appointments)}


@tool
def execute_get_client_usual_service(user):
    """Identifie la prestation habituelle du client à partir de ses derniers RDV honorés. À appeler une fois en début de conversation pour reconnaître un « comme d'habitude »."""
    recent = list(
        Reservation.objects
        .filter(user=user, checked_in=True)
        .select_related('service')
        .order_by('-date', '-time')[:USUAL_SERVICE_HISTORY_LIMIT]
    )
    if len(recent) < USUAL_SERVICE_MIN_HISTORY:
        return {'usual_service': None}

    counts = {}
    for r in recent:
        bucket = counts.setdefault(r.service_id, {'count': 0, 'service': r.service})
        bucket['count'] += 1
    # Service le plus fréquent ; en cas d'égalité, le plus récent (ordre d'insertion).
    best_id = max(counts, key=lambda sid: counts[sid]['count'])
    best = counts[best_id]
    service = best['service']
    return {
        'usual_service': {
            'id': service.id,
            'name': service.name,
            'price_eur': f"{service.price:.2f}",
            'duration_minutes': service.duration,
            'frequency': f"{best['count']} des {len(recent)} derniers RDV",
        },
    }


@tool
def execute_create_pending_reservation(user, service_id, barber, date, time):
    """Crée une réservation en statut pending_payment. À appeler SEULEMENT après confirmation explicite du client avec résumé."""
    # Même réponse que banned_client_response (views.py) : jamais le motif.
    if user.is_banned:
        logger.warning('[BAN] Pré-réservation Willo refusée : client banni %s', user.pk)
        raise ToolError(
            'user_banned',
            "Réservation impossible pour ce compte. Invite le client à contacter le salon, sans autre détail.",
        )

    try:
        service = Service.objects.get(pk=int(service_id))
    except (Service.DoesNotExist, TypeError, ValueError):
        raise ToolError('unknown_service', f"Prestation {service_id} introuvable. Appelle list_services pour l'identifiant exact.")

    wanted = _resolve_barber(barber)
    day = _parse_date(date)
    at = _parse_time(time)
    hhmm = at.strftime('%H:%M')
    now = salon_now()

    _check_day_open(day, now)
    if _slot_start(day, at) <= now:
        raise ToolError('past_date', f"Le créneau de {hhmm} le {format_date_fr(day)} est déjà passé.")
    hours = weekly_hours()
    if hhmm not in slot_times_for(day, hours) or not slot_within_hours(day, hhmm, service.duration, hours):
        raise ToolError(
            'outside_opening_hours',
            f"{hhmm} n'est pas un créneau possible pour « {service.name} » ({service.duration} min) "
            f"le {format_date_fr(day)}. Appelle get_available_slots.",
        )

    # Une pré-réservation non payée bloque un créneau : on en limite le nombre
    # par client pour qu'une conversation ne puisse pas bloquer l'agenda.
    pending = Reservation.objects.filter(user=user, status='pending_payment', date__gte=now.date()).count()
    if pending >= settings.WILLO_MAX_PENDING_PER_USER:
        raise ToolError(
            'too_many_pending',
            f"Le client a déjà {pending} pré-réservations en attente de paiement : "
            "il doit d'abord les régler avant d'en créer une autre.",
        )

    candidates = _active_barbers() if wanted == ANY_BARBER else [wanted]
    candidates = [b for b in candidates if not _on_leave(b, day)]
    if not candidates:
        raise ToolError('barber_on_leave', f"{wanted} est en congé le {format_date_fr(day)}. Propose une autre date.")

    for candidate in candidates:
        reservation = _book(user, service, candidate, day, at)
        if reservation:
            logger.info('[WILLO] Pré-réservation %s créée pour user=%s', reservation.pk, user.pk)
            _attach_recent_photo_analysis(user, reservation)
            return {
                'reservation_id': reservation.id,
                'status': reservation.status,
                'service': service.name,
                'price_eur': f"{service.price:.2f}",
                'duration_minutes': service.duration,
                'barber': candidate,
                'date': day.isoformat(),
                'date_label': format_date_fr(day),
                'time': hhmm,
                'message': "Créneau pré-réservé 15 minutes : le client doit payer depuis la carte affichée dans le chat pour le confirmer.",
            }

    who = 'aucun barbier' if wanted == ANY_BARBER else wanted
    raise ToolError(
        'slot_taken',
        f"Le créneau de {hhmm} le {format_date_fr(day)} n'est plus libre ({who}). Propose d'autres horaires via get_available_slots.",
    )


PHOTO_ANALYSIS_LINK_WINDOW_MINUTES = 30


def _attach_recent_photo_analysis(user, reservation):
    """Si le client a fait une analyse photo récente, attache le ClientMedia au RDV.

    Le composant planning du barbier affiche automatiquement les `media_items`
    liés à une réservation, donc la photo arrive dans sa carte sans code
    supplémentaire côté dashboard. On ne lie que la dernière analyse (fenêtre
    30 min) qui n'est pas déjà rattachée à un RDV, pour éviter de recoller une
    vieille photo à chaque nouvelle résa.
    """
    cutoff = salon_now() - timedelta(minutes=PHOTO_ANALYSIS_LINK_WINDOW_MINUTES)
    analysis = (
        PhotoAnalysis.objects
        .filter(user=user, created_at__gte=cutoff, media__isnull=False, media__reservation__isnull=True)
        .select_related('media')
        .order_by('-created_at')
        .first()
    )
    if analysis is None:
        return
    ClientMedia.objects.filter(pk=analysis.media_id).update(reservation=reservation)


def _book(user, service, barber, day, at):
    """Crée le RDV si le créneau est libre pour ce barbier, sinon None. Mêmes
    garde-fous que ReservationViewSet.create : verrou sur le RDV existant,
    panier d'un autre client, puis contrainte unique en base pour la course
    restante."""
    with transaction.atomic():
        if reservation_on_slot(barber, day, at, lock=True):
            return None
        if is_slot_held(barber, day, at, exclude_user=user):
            return None
        try:
            with transaction.atomic():
                # Pas de points fidélité ni d'email de confirmation : ils
                # viendront avec le paiement. Chantier #16 Phase 3 Commit 2 :
                # dual-write FK pour que les nouveaux consommateurs (dashboard,
                # SSE, factures) pointent sur le Barber canonique.
                return Reservation.objects.create(
                    user=user, service=service, barber=barber, date=day, time=at,
                    barber_fk=resolve_barber(barber), status='pending_payment',
                )
        except IntegrityError:
            return None


TOOL_HANDLERS = {
    'list_services': execute_list_services,
    'list_barbers': execute_list_barbers,
    'get_opening_hours': execute_get_opening_hours,
    'get_available_slots': execute_get_available_slots,
    'find_nearest_slots': execute_find_nearest_slots,
    'get_my_upcoming_appointments': execute_get_my_upcoming_appointments,
    'get_client_usual_service': execute_get_client_usual_service,
    'create_pending_reservation': execute_create_pending_reservation,
}


def run_tool(name, user, tool_input):
    """Point d'entrée de la boucle de l'endpoint : toujours un dict."""
    handler = TOOL_HANDLERS.get(name)
    if handler is None:
        logger.warning('[WILLO] Outil inconnu demandé : %s', name)
        return _error('unknown_tool', f"L'outil « {name} » n'existe pas.")
    if not isinstance(tool_input, dict):
        return _error('invalid_arguments', "Les arguments de l'outil doivent être un objet JSON.")
    return handler(user, **tool_input)
