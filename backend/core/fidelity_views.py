"""API Club WilloBarber : /api/fidelity/me, /redeem, /redemption/<id>/confirm,
et /api/auth/apply-referral."""
from django.db import IntegrityError, transaction
from django.db.models import F
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from . import fidelity
from .models import Reservation, RewardRedemption, User
from .permissions import IsAdmin, IsBarber


def _serialize_redemption(redemption):
    return {
        'id': redemption.id,
        'status': redemption.status,
        'amount_eur': float(redemption.amount_eur),
        'reservation_id': redemption.reservation_applied_to_id,
        'created_at': redemption.created_at.isoformat(),
        'confirmed_at': redemption.confirmed_at.isoformat() if redemption.confirmed_at else None,
    }


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def fidelity_me(request):
    user = request.user
    recent_redemptions = (
        RewardRedemption.objects.filter(user=user)
        .select_related('reservation_applied_to')
        [:10]
    )
    next_info = fidelity.next_tier(user.lifetime_points)
    return Response({
        'lifetime_points': user.lifetime_points,
        'loyalty_points': user.loyalty_points,
        'tier': fidelity.tier_for(user.lifetime_points),
        'next_tier': next_info['tier'] if next_info else None,
        'pts_to_next_tier': next_info['pts_to_next'] if next_info else 0,
        'available_rewards': fidelity.available_rewards(user),
        'redemption_cost_points': fidelity.REDEMPTION_COST_POINTS,
        'redemption_amount_eur': float(fidelity.REDEMPTION_AMOUNT_EUR),
        'redemptions_claimed': user.redemptions_claimed,
        'redemptions': [_serialize_redemption(r) for r in recent_redemptions],
        'referral_code': user.referral_code,
        'referral_count': User.objects.filter(referred_by=user).count(),
        'referred_by': user.referred_by.referral_code if user.referred_by_id else None,
    })


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def fidelity_redeem(request):
    """Crée une récompense en attente ; le barbier l'appliquera à un RDV."""
    user = request.user
    if fidelity.available_rewards(user) <= 0:
        return Response({'error': 'Aucune récompense disponible.'}, status=400)
    try:
        with transaction.atomic():
            redemption = RewardRedemption.objects.create(
                user=user, amount_eur=fidelity.REDEMPTION_AMOUNT_EUR,
            )
    except IntegrityError:
        # unique_pending_redemption_per_user : au plus 1 récompense en attente.
        return Response(
            {'error': 'Une récompense est déjà en attente. Faites-la valider au salon avant d\'en utiliser une autre.'},
            status=400,
        )
    return Response(_serialize_redemption(redemption), status=201)


@api_view(['POST'])
@permission_classes([IsAuthenticated, IsBarber | IsAdmin])
def fidelity_confirm_redemption(request, pk):
    """Barbier only : applique la réduction au RDV de son choix.

    Le RDV doit être actif (pending/confirmed) et appartenir au même client.
    On incrémente `redemptions_claimed` ici et on pose `discount_eur` sur la
    résa : la facture et l'export compta affichent le net.
    """
    reservation_id = request.data.get('reservation_id')
    if not reservation_id:
        return Response({'error': 'reservation_id requis.'}, status=400)

    with transaction.atomic():
        redemption = get_object_or_404(
            RewardRedemption.objects.select_for_update(), pk=pk,
        )
        if redemption.status != 'pending':
            return Response({'error': 'Récompense déjà traitée.'}, status=400)
        reservation = Reservation.objects.select_for_update().filter(
            pk=reservation_id, user_id=redemption.user_id,
            status__in=('pending', 'confirmed'),
        ).first()
        if not reservation:
            return Response({'error': 'Réservation introuvable ou non éligible.'}, status=400)
        reservation.discount_eur = redemption.amount_eur
        reservation.save(update_fields=['discount_eur'])
        redemption.status = 'confirmed'
        redemption.confirmed_at = timezone.now()
        redemption.reservation_applied_to = reservation
        redemption.save(update_fields=['status', 'confirmed_at', 'reservation_applied_to'])
        User.objects.filter(pk=redemption.user_id).update(
            redemptions_claimed=F('redemptions_claimed') + 1,
        )
    return Response(_serialize_redemption(redemption))


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def apply_referral(request):
    """Le filleul renseigne un code parrain après l'inscription (ou pendant).

    Refusé si : code vide, inconnu, son propre code, ou s'il a déjà un parrain.
    Le bonus de 100 pts n'est pas crédité ici : il tombe à la 1ère coupe honorée
    (signal post_save Reservation → fidelity.credit_referral_bonus).
    """
    user = request.user
    code = (request.data.get('code') or '').strip().upper()
    if not code:
        return Response({'error': 'Code parrain requis.'}, status=400)
    if user.referred_by_id:
        return Response({'error': 'Un parrain a déjà été renseigné.'}, status=400)
    if code == (user.referral_code or '').upper():
        return Response({'error': "Impossible d'utiliser son propre code."}, status=400)
    referrer = User.objects.filter(referral_code=code).exclude(pk=user.pk).first()
    if not referrer:
        return Response({'error': 'Code parrain inconnu.'}, status=404)
    user.referred_by = referrer
    user.save(update_fields=['referred_by'])
    return Response({
        'referred_by_code': referrer.referral_code,
        'referred_by_first_name': referrer.first_name,
    })
