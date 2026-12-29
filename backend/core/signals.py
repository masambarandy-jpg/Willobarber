from django.db import transaction
from django.db.models.signals import post_save, pre_save
from django.dispatch import receiver

from . import fidelity, sse, waitlist
from .barbers import display_barber
from .models import CANCELLED_STATUSES, SLOT_BLOCKING_STATUSES, Notification, Reservation, Review
from .serializers import NotificationSerializer

PENDING_PAYMENT = 'pending_payment'
# Statuts d'une pré-réservation Willo une fois payée.
WILLO_CONFIRMED_STATUSES = ('pending', 'confirmed')


def reservation_payload(reservation):
    user = reservation.user
    # Les 10 premiers champs sont consommés par le dashboard coiffeur (planning,
    # notifications). payment_status et amount_paid ont été ajoutés pour l'étape
    # 5 du chatbot (événement reservation_pending_created) : les anciens
    # consommateurs les ignorent sans en souffrir.
    return {
        'reservation_id': reservation.id,
        'client_name': f"{user.first_name} {user.last_name}".strip() or user.username,
        'client_phone': user.phone or '',
        'service_name': reservation.service.name,
        # Chantier "service variantes V1.5" partie 2/2 — variante choisie
        # ('Taper bas'…) remontée au dashboard et aux consommateurs SSE ;
        # vide pour les RDV sans variante.
        'variant_name': reservation.variant.name if reservation.variant_id else '',
        # Chantier #16 Phase 3 Commit 2 — préfère le nom complet du Barber (FK)
        # si peuplée, retombe sur le prénom historique sinon.
        'barber_name': display_barber(reservation),
        'date': reservation.date.isoformat(),
        'time': reservation.time.strftime('%H:%M'),
        'price': float(reservation.service.price),
        'status': reservation.status,
        'payment_status': reservation.payment_status,
        'amount_paid': float(reservation.amount_paid or 0),
    }


def _publish_after_commit(event, payload):
    # La création de résa tourne dans un transaction.atomic() (cf.
    # ReservationViewSet.create) : publier avant le commit laisserait le
    # coiffeur recharger le planning sans y trouver le nouveau RDV.
    transaction.on_commit(lambda: sse.publish(event, payload))


@receiver(pre_save, sender=Reservation)
def stash_old_reservation_status(sender, instance, **kwargs):
    # Nécessaire pour distinguer, dans le post_save ci-dessous, une transition
    # vers 'cancelled_client' d'un simple re-save d'une réservation déjà
    # annulée (sinon on créerait une Notification à chaque save() ultérieur).
    # L'ancien créneau sert à la liste d'attente : une reprogrammation libère
    # l'ancien horaire au même titre qu'une annulation.
    old = (
        Reservation.objects.filter(pk=instance.pk)
        .values('status', 'barber_fk_id', 'date', 'time', 'checked_in').first()
        if instance.pk else None
    )
    instance._old_status = old['status'] if old else None
    instance._old_slot = (old['barber_fk_id'], old['date'], old['time']) if old else None
    instance._old_checked_in = old['checked_in'] if old else False


def _sync_waitlist(instance, created):
    # Une pré-réservation Willo occupe le créneau : sa création satisfait
    # l'alerte du client, son annulation ou son expiration prévient les inscrits.
    # Chantier #16 Phase 3 Commit 4 : _old_slot est désormais (barber_fk_id, date, time).
    from .models import Barber

    def _resolve_old_slot(slot):
        barber_fk_id, day, at = slot
        barber = Barber.objects.filter(pk=barber_fk_id).first() if barber_fk_id else None
        return barber, day, at

    active = instance.status in SLOT_BLOCKING_STATUSES
    if created:
        if active:
            waitlist.slot_booked(instance)
        return
    old_status = getattr(instance, '_old_status', None)
    old_slot = getattr(instance, '_old_slot', None)
    was_active = old_status in SLOT_BLOCKING_STATUSES
    current_slot = (instance.barber_fk_id, instance.date, instance.time)
    if was_active and not active and instance.status in CANCELLED_STATUSES:
        barber, day, at = _resolve_old_slot(old_slot)
        if barber is not None:
            waitlist.notify_slot_freed(barber, day, at)
    elif was_active and active and old_slot != current_slot:
        barber, day, at = _resolve_old_slot(old_slot)
        if barber is not None:
            waitlist.notify_slot_freed(barber, day, at)
        waitlist.slot_booked(instance)


def _notify_new_reservation(payload, desc):
    notification = Notification.objects.create(
        type='rdv',
        title='Nouveau rendez-vous',
        desc=desc,
        data=payload,
    )
    _publish_after_commit('new_reservation', {
        **payload,
        'notification': NotificationSerializer(notification).data,
    })


@receiver(post_save, sender=Reservation)
def notify_on_reservation_change(sender, instance, created, **kwargs):
    """Notifications et événements SSE du dashboard coiffeur.

    Une pré-réservation Willo ('pending_payment') est signalée au coiffeur par
    un événement SSE 'reservation_pending_created' (sans Notification en base,
    pour ne pas polluer la liste tant qu'elle peut expirer) : le planning
    affiche le créneau comme « en attente de paiement ». Le passage à 'pending'
    ou 'confirmed' (paiement reçu) crée la Notification « Nouveau rendez-vous »
    habituelle ; une pré-réservation qui n'aboutit pas (annulée, expirée)
    disparaît avec un 'reservation_cancelled'.
    """
    _sync_waitlist(instance, created)
    old_status = None if created else getattr(instance, '_old_status', None)
    if created and instance.status == PENDING_PAYMENT:
        _publish_after_commit('reservation_pending_created', reservation_payload(instance))
        return
    if instance.status == PENDING_PAYMENT or (
        old_status == PENDING_PAYMENT and instance.status not in WILLO_CONFIRMED_STATUSES
    ):
        return

    payload = reservation_payload(instance)
    # Chantier "service variantes V1.5" partie 2/2 — on affiche la variante dans
    # la ligne de desc quand elle existe, pour que le coiffeur sache
    # immédiatement quelle coupe préparer sans ouvrir la fiche.
    service_label = payload['service_name']
    if payload['variant_name']:
        service_label = f"{service_label} · {payload['variant_name']}"
    desc = f"{payload['client_name']} · {service_label} · {payload['time']}"

    if created or old_status == PENDING_PAYMENT:
        _notify_new_reservation(payload, desc)
        return

    if instance.status in CANCELLED_STATUSES and old_status not in CANCELLED_STATUSES:
        event = {'reservation_id': instance.id, 'barber_id': None}
        if instance.status == 'cancelled_client' or instance.cancelled_by == 'client':
            notification = Notification.objects.create(
                type='annulation',
                title='Rendez-vous annulé',
                desc=desc,
                data=payload,
            )
            event['notification'] = NotificationSerializer(notification).data
        _publish_after_commit('reservation_cancelled', event)
        return

    _publish_after_commit('reservation_updated', payload)


@receiver(post_save, sender=Review)
def notify_on_new_review(sender, instance, created, **kwargs):
    """Nouveau commentaire client → notification coiffeur + SSE new_comment
    (toast « Nouveau message de … »). Les modifications ne renotifient pas."""
    if not created:
        return

    reservation = instance.reservation
    client_name = f"{instance.user.first_name} {instance.user.last_name}".strip() or instance.user.username
    service_name = reservation.service.name
    rating = instance.rating
    data = {
        'review_id': instance.id,
        'reservation_id': reservation.id,
        'client_name': client_name,
        'service_name': service_name,
        'date': reservation.date.isoformat(),
        'time': reservation.time.strftime('%H:%M'),
        'rating': rating,
        'comment': instance.comment or '',
    }
    notification = Notification.objects.create(
        type='avis',
        title=f"Nouveau message de {client_name}",
        desc=f"{client_name} · {service_name}" + (f" · {rating}★" if rating else ''),
        data=data,
    )
    payload = {**data, 'notification': NotificationSerializer(notification).data}

    def publish():
        sse.publish('new_comment', payload)
        print(f"[SSE] new_comment → coiffeurs: review {instance.id} de {client_name}")

    transaction.on_commit(publish)


@receiver(post_save, sender=Reservation)
def credit_referral_on_first_checkin(sender, instance, created, **kwargs):
    """Parrainage : +100 pts au parrain et au filleul à la 1ère coupe honorée.

    Déclenché à la transition `checked_in=False → True` (le projet n'a pas de
    status 'completed' — cf. check-in QR dans `checkin_reservation`). La
    double-sécurité `referral_bonus_credited_at` empêche un re-crédit si le
    coiffeur toggle le check-in.
    """
    if created or not instance.checked_in or getattr(instance, '_old_checked_in', False):
        return
    user = instance.user
    if not user.referred_by_id or user.referral_bonus_credited_at:
        return
    transaction.on_commit(lambda: fidelity.credit_referral_bonus(user))
