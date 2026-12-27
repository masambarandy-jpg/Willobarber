"""Chantier #16 Phase 3 Commit 2 — helpers de résolution / affichage barbier.

Pendant la migration string → FK, tous les writes qui touchent au barbier d'un
objet (Reservation, WaitlistEntry, BarberLeave, CartItem) doivent peupler à la
fois `barber` (string, compat V1) et `barber_fk` (Barber FK, source de vérité
du commit 4). Ces deux helpers centralisent la résolution d'un input client
(string ou int) vers un Barber et le choix du nom à afficher.
"""
import logging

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
