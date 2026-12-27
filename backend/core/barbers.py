"""Chantier #16 Phase 3 Commit 2 — helpers de résolution / affichage barbier.

Pendant la migration string → FK, tous les writes qui touchent au barbier d'un
objet (Reservation, WaitlistEntry, BarberLeave, CartItem) doivent peupler à la
fois `barber` (string, compat V1) et `barber_fk` (Barber FK, source de vérité
du commit 4). Ces deux helpers centralisent la résolution d'un input client
(string ou int) vers un Barber et le choix du nom à afficher.

Commit 3 ajoute les helpers de lecture (`parse_barber_filter`,
`filter_by_barber_q`) pour les endpoints qui filtrent par barbier, et
centralise le compteur de triage V1/V2 via `core.metrics`.
"""
import logging

from django.db.models import Q

from .metrics import record_barber_input
from .models import Barber


logger = logging.getLogger(__name__)


def resolve_barber(name_or_id):
    """Résout un input vers un `Barber` ou `None`.

    - int (ou str d'int) → `Barber.objects.get(id=…)`
    - str → match insensible à la casse sur `name` exact, puis fallback sur
      le premier mot du `name` commençant par la string (ex. « Willo » matche
      « Willo Diallo »).

    Ne lève jamais, retourne `None` en cas de non-correspondance pour laisser
    l'appelant décider (rejet avec 400, tolérance V1, etc.).
    """
    if name_or_id is None or name_or_id == '':
        return None

    # int direct ou str numérique → lookup par id.
    if isinstance(name_or_id, int) and not isinstance(name_or_id, bool):
        return Barber.objects.filter(pk=name_or_id).first()
    if isinstance(name_or_id, str) and name_or_id.isdigit():
        return Barber.objects.filter(pk=int(name_or_id)).first()

    if not isinstance(name_or_id, str):
        return None

    needle = name_or_id.strip()
    if not needle:
        return None

    # 1) Match exact insensible à la casse.
    exact = Barber.objects.filter(name__iexact=needle).first()
    if exact is not None:
        return exact

    # 2) Fallback : premier mot (prénom) commençant par la string. On ajoute
    # un espace au besoin pour éviter qu'un préfixe trop court ne matche à tort
    # (« Mal » ne doit pas tomber sur « Mallory Haddad » si « Malik Haddad »
    # existe — iexact ci-dessus le filtre déjà pour le cas courant).
    return Barber.objects.filter(name__istartswith=f"{needle} ").first()


def display_barber(obj):
    """Retourne le nom à afficher pour un objet qui expose `barber` et `barber_fk`.

    Préfère `barber_fk.name` si la FK est peuplée (source de vérité), sinon
    retombe sur le champ string historique. Utile pour emails, SSE, factures
    et serializers compat V1 : tant que les anciens writes passent du string
    seul, on garde l'affichage historique ; dès qu'un write dual-écrit, la FK
    devient prioritaire.
    """
    if obj is None:
        return ''
    fk = getattr(obj, 'barber_fk', None)
    if fk is not None and fk.name:
        return fk.name
    return getattr(obj, 'barber', '') or ''


def string_fallback(barber):
    """Prénom (premier mot du `Barber.name`) pour peupler le champ string historique.

    `Reservation.barber` a `choices=BARBER_CHOICES` (« Willo », « Malik »,
    « Idris ») — on écrit le premier mot du nom du Barber pour rester
    compatible avec les lectures V1 et la contrainte d'unicité historique.
    """
    if barber is None:
        return ''
    return (barber.name or '').split(' ', 1)[0]


# Code d'erreur stable renvoyé par `parse_barber_filter` pour signaler une
# query-string invalide. Les endpoints le traduisent en 400 avec un message
# localisé — un code commun permet aux tests de tomber sur la même assertion.
BARBER_FILTER_UNKNOWN = 'unknown_barber'


class BarberFilterError(ValueError):
    """Soulevée par `parse_barber_filter` quand l'input client (barber_id
    inconnu, string non résolue, format int invalide) ne peut pas être
    transformé en Barber ou en couple (Barber|None, string|None)."""

    def __init__(self, field, message, code=BARBER_FILTER_UNKNOWN):
        super().__init__(message)
        self.field = field
        self.message = message
        self.code = code


def parse_barber_filter(query_params, *, required=False):
    """Extrait et résout l'input barbier d'une query-string.

    Retourne un dict `{'resolved': Barber|None, 'legacy_string': str|None,
    'input_type': 'id'|'string'|None}` :

    - Priorité absolue à `barber_id` (entier). Doit résoudre : sinon
      `BarberFilterError('barber_id', ..., code='unknown_barber')`.
    - Fallback `barber` (string). On tente `resolve_barber` ; si la DB ne
      connaît pas ce prénom, on garde `legacy_string` pour que les endpoints
      V1 (available_slots, …) puissent filtrer sur la vieille colonne
      `Reservation.barber`.
    - Rien n'a été envoyé : tout à None (le filtre sera no-op, tous les
      barbiers confondus). Avec `required=True`, lève à la place.

    Incrémente les compteurs `core.metrics` (read.id / read.string) pour
    permettre le triage V1 vs V2 côté logs.
    """
    barber_id_raw = query_params.get('barber_id')
    if barber_id_raw not in (None, ''):
        try:
            bid = int(barber_id_raw)
        except (TypeError, ValueError):
            raise BarberFilterError('barber_id', 'barber_id doit être un entier.')
        if bid < 1:
            raise BarberFilterError('barber_id', 'barber_id doit être un entier.')
        resolved = resolve_barber(bid)
        if resolved is None:
            raise BarberFilterError('barber_id', 'Barbier introuvable.')
        record_barber_input('read', 'id')
        return {
            'resolved': resolved,
            'legacy_string': string_fallback(resolved),
            'input_type': 'id',
        }

    raw_string = query_params.get('barber')
    if raw_string:
        needle = raw_string.strip()
        if not needle:
            if required:
                raise BarberFilterError('barber', 'Barbier requis.')
            return {'resolved': None, 'legacy_string': None, 'input_type': None}
        resolved = resolve_barber(needle)
        record_barber_input('read', 'string')
        # Même si resolve_barber échoue on garde la string : l'endpoint V1
        # peut encore filtrer sur `Reservation.barber` (choices figés par
        # BARBER_CHOICES), ce qui couvre aussi un prénom hors DB.
        return {
            'resolved': resolved,
            'legacy_string': needle,
            'input_type': 'string',
        }

    if required:
        raise BarberFilterError('barber', 'Barbier requis.')
    return {'resolved': None, 'legacy_string': None, 'input_type': None}


def filter_by_barber_q(resolved=None, legacy_string=None):
    """Construit un `Q` pour filtrer un queryset qui a à la fois `barber_fk`
    (FK vers Barber, source de vérité Commit 4) et `barber` (string
    historique, dette V1 à droper).

    Règle :
    - Si on a résolu un Barber : préférer `barber_fk_id = resolved.id`.
      Ajouter un OR `barber_fk__isnull=True AND barber=<string_fallback>` pour
      récupérer les lignes historiques dont le backfill du Commit 1 aurait
      laissé `barber_fk` NULL (improbable, dette défensive).
    - Si on n'a QUE la string (barbier connu seulement de V1, par ex. un
      prénom tapé dans l'URL qui ne colle à aucun Barber FK) : filtrer
      uniquement sur `barber=<string>`.
    - Si rien n'a été fourni : `Q()` vide (no-op).
    """
    if resolved is not None:
        fallback_string = legacy_string or string_fallback(resolved)
        return Q(barber_fk_id=resolved.id) | Q(barber_fk__isnull=True, barber=fallback_string)
    if legacy_string:
        return Q(barber=legacy_string)
    return Q()
