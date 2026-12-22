"""Club WilloBarber — fidélité V2 : niveaux lifetime + récompense -5 € + parrainage.

Le solde spendable (`User.loyalty_points`, décrémenté aux annulations) est
conservé pour l'affichage historique. `User.lifetime_points` est un compteur
monotone qui sert au calcul du tier et à l'attribution des récompenses :
1 récompense tous les 1000 pts cumulés.
"""
import unicodedata
from decimal import Decimal

from django.db import transaction
from django.db.models import F
from django.utils.crypto import get_random_string

from .loyalty import reservation_points

# Pas de 0/O ni 1/I — évite les erreurs de recopie manuelle d'un code parrain.
REFERRAL_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
REFERRAL_RANDOM_LEN = 4
REFERRAL_FALLBACK_LEN = 6
REFERRAL_PREFIX_MAX = 5
REFERRAL_MAX_ATTEMPTS = 10
REFERRAL_FALLBACK_PREFIX = 'USER'
REFERRAL_BONUS_POINTS = 100
REDEMPTION_COST_POINTS = 1000
REDEMPTION_AMOUNT_EUR = Decimal('5.00')

TIER_BRONZE = 'bronze'
TIER_SILVER = 'argent'
TIER_GOLD = 'or'
TIER_PLATINUM = 'platine'

# (seuil minimal inclus, nom)
TIER_THRESHOLDS = (
    (0, TIER_BRONZE),
    (250, TIER_SILVER),
    (500, TIER_GOLD),
    (1000, TIER_PLATINUM),
)


def _strip_accents(value):
    return ''.join(c for c in unicodedata.normalize('NFKD', value) if not unicodedata.combining(c))


def _prefix_for(user):
    first = (user.first_name or '').strip()
    if not first:
        return REFERRAL_FALLBACK_PREFIX
    cleaned = ''.join(c for c in _strip_accents(first).upper() if c.isalnum())
    return (cleaned or REFERRAL_FALLBACK_PREFIX)[:REFERRAL_PREFIX_MAX]


def generate_referral_code(user):
    """Code unique au format `{PRENOM}-{4 chars}`, re-rolle sur collision."""
    from .models import User  # évite l'import circulaire (fidelity ← models)

    prefix = _prefix_for(user)
    for _ in range(REFERRAL_MAX_ATTEMPTS):
        candidate = f"{prefix}-{get_random_string(REFERRAL_RANDOM_LEN, REFERRAL_ALPHABET)}"
        if not User.objects.filter(referral_code=candidate).exclude(pk=user.pk).exists():
            return candidate
    # Fallback improbable : 32^4 = ~1M combinaisons derrière un même prénom.
    while True:
        candidate = f"{prefix}-{get_random_string(REFERRAL_FALLBACK_LEN, REFERRAL_ALPHABET)}"
        if not User.objects.filter(referral_code=candidate).exclude(pk=user.pk).exists():
            return candidate


def tier_for(lifetime_points):
    name = TIER_BRONZE
    for threshold, label in TIER_THRESHOLDS:
        if lifetime_points >= threshold:
            name = label
    return name


def next_tier(lifetime_points):
    """Prochain palier + pts restants, ou None si déjà platine."""
    for threshold, label in TIER_THRESHOLDS:
        if lifetime_points < threshold:
            return {'tier': label, 'pts_to_next': threshold - lifetime_points}
    return None


def available_rewards(user):
    unlocked = user.lifetime_points // REDEMPTION_COST_POINTS
    return max(0, unlocked - user.redemptions_claimed)


def award_points(user, points):
    """Points fidélité gagnés : incrémente solde spendable ET lifetime ensemble.

    Utilisé partout où un RDV crédite des points (walk-in, paiement en ligne,
    confirmation d'une réservation régulière). Les annulations décrémentent
    `loyalty_points` seul : lifetime reste monotone, donc les tiers ne reculent
    pas (cf. spec Club WilloBarber).
    """
    if points <= 0:
        return
    from .models import User

    User.objects.filter(pk=user.pk).update(
        loyalty_points=F('loyalty_points') + points,
        lifetime_points=F('lifetime_points') + points,
    )


def award_reservation_points(user, reservation):
    """Raccourci pour appelants qui ont déjà la Reservation sous la main."""
    award_points(user, reservation_points(reservation))


def credit_referral_bonus(referred_user):
    """1ère coupe honorée du filleul → +100 pts parrain et filleul, 1 fois.

    Protège contre le double-crédit même si le signal est rejoué (l'appelant a
    déjà filtré sur `referred_by` et sur la 1ère visite).
    """
    from .models import User

    with transaction.atomic():
        referred = User.objects.select_for_update().get(pk=referred_user.pk)
        if referred.referral_bonus_credited_at or not referred.referred_by_id:
            return
        from django.utils import timezone

        referred.referral_bonus_credited_at = timezone.now()
        referred.save(update_fields=['referral_bonus_credited_at'])
        award_points(referred, REFERRAL_BONUS_POINTS)
        referrer = User.objects.filter(pk=referred.referred_by_id).first()
        if referrer:
            award_points(referrer, REFERRAL_BONUS_POINTS)
