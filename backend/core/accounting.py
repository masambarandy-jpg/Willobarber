"""Agrégation des ventes du salon pour la pré-comptabilité (Accountable).

On compte ce qui a été réellement encaissé, pas le prix des prestations : les
règles sont dans collected_by_method et détaillées dans README_accounting.md.
V1 : réservations coiffure uniquement, sans la boutique.
"""
from decimal import ROUND_HALF_UP, Decimal

from django.db.models import Q

from .models import CANCELLED_STATUSES, Reservation, Service
from .views import ACOMPTE_FIXE

VAT_RATE = Decimal('0.21')
PAID_STATUSES = ('paid_onsite', 'paid_online')
# 'unspecified' : payé au salon sans moyen renseigné (payment_method est
# facultatif). Isolé pour que la ventilation tombe toujours sur le total.
PAYMENT_METHODS = ('cash', 'card', 'online', 'unspecified')


def split_vat(total_ttc):
    """(HTVA, TVA) d'un montant TTC : la somme des deux redonne toujours le TTC."""
    htva = (total_ttc / (1 + VAT_RATE)).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
    return htva, total_ttc - htva


def collected_by_method(reservation):
    """Montants TTC encaissés pour ce RDV, par moyen de paiement.

    À appeler sur un RDV de collected_reservations_for_period.
    """
    if reservation.payment_status == 'unpaid':
        # RDV antérieurs à la vérification Stripe : payés en ligne mais restés 'unpaid'.
        return {'online': reservation.amount_paid}

    total = reservation.service.price * reservation.child_count
    if reservation.payment_status == 'paid_online':
        # Acompte : seul le montant réglé compte. min() car le 1er RDV d'un
        # panier porte le paiement de tout le panier.
        if reservation.payment_intent_id and reservation.amount_paid is not None:
            return {'online': min(reservation.amount_paid, total)}
        return {'online': total}

    method = reservation.payment_method or 'unspecified'
    if not reservation.payment_intent_id:
        return {method: total}
    # Encaisser au salon écrase amount_paid : l'acompte n'est plus lisible en base.
    deposit = min(Decimal(ACOMPTE_FIXE), total)
    amounts = {'online': deposit, method: total - deposit}
    return {key: amount for key, amount in amounts.items() if amount}


def collected_reservations_for_period(start_date, end_date):
    """RDV encaissés, même partiellement, et non annulés, datés dans la période (bornes incluses)."""
    paid = Q(payment_status__in=PAID_STATUSES)
    paid_by_stripe_only = Q(payment_status='unpaid', payment_intent_id__gt='', amount_paid__gt=0)
    return (
        Reservation.objects
        .filter(paid | paid_by_stripe_only, date__range=(start_date, end_date))
        .exclude(status__in=CANCELLED_STATUSES)
        # Groupe d'enfants (cf. book.tsx) : le child_count du parent couvre déjà
        # tout le groupe. Les RDV liés d'un panier (parent à child_count=1) sont
        # des prestations distinctes et restent comptés.
        .exclude(
            parent_reservation__in=Reservation.objects
            .filter(paid, child_count__gt=1)
            .exclude(status__in=CANCELLED_STATUSES),
        )
        .select_related('service')
        .order_by('date', 'time', 'id')
    )


def _empty_buckets(keys):
    return {key: {'count': 0, 'total_ttc': Decimal('0.00')} for key in keys}


def _add(bucket, amount):
    bucket['count'] += 1
    bucket['total_ttc'] += amount


def aggregate_reservations_for_period(start_date, end_date):
    """Totaux encaissés sur la période, ventilés par moyen de paiement et catégorie.

    Un acompte en ligne soldé au salon compte dans deux moyens de paiement : la
    somme de leurs 'count' peut donc dépasser le 'count' global. 'lines' détaille
    chaque RDV, pour le CSV.
    """
    total_ttc = Decimal('0.00')
    by_payment_method = _empty_buckets(PAYMENT_METHODS)
    by_service_category = _empty_buckets(key for key, _ in Service.CATEGORY_CHOICES)
    lines = []

    for reservation in collected_reservations_for_period(start_date, end_date):
        amounts = collected_by_method(reservation)
        for method, amount in amounts.items():
            _add(by_payment_method[method], amount)
        collected = sum(amounts.values())
        _add(by_service_category[reservation.service.category], collected)
        total_ttc += collected
        htva, tva = split_vat(collected)
        lines.append({
            'date': reservation.date,
            'service': reservation.service.name,
            'category': reservation.service.category,
            'price_ttc': collected,
            'price_htva': htva,
            'tva': tva,
            'payment_method': '+'.join(amounts),
            'payment_status': reservation.payment_status,
        })

    total_htva, tva_collected = split_vat(total_ttc)
    return {
        'period': {'start': start_date, 'end': end_date},
        'total_ttc': total_ttc,
        'total_htva': total_htva,
        'tva_collected': tva_collected,
        'count': len(lines),
        'by_payment_method': by_payment_method,
        'by_service_category': by_service_category,
        'lines': lines,
    }


def aggregate_orders_for_period(start_date, end_date):
    # TODO V2 : agréger les commandes boutique (boutique.Order)
    # quand le module boutique sera finalisé sur feat/boutique.
    return {'total_ttc': Decimal('0'), 'count': 0}
