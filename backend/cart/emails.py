"""Emails du panier : un seul email client pour tout le panier payé, et les
messages du remboursement automatique. Réutilise le gabarit et l'envoi
SendGrid de core.emails (sans les modifier)."""
import logging
import threading
from html import escape

from django.conf import settings
from django.db import connection, transaction

from core.emails import (
    SALON_ADDRESS, _eur, _render_layout, _row, format_date_fr, format_heure_fr,
    send_html_email, send_refund_failure_alert,
)

from .models import Cart

logger = logging.getLogger(__name__)


def _first_name(user):
    return escape(user.first_name or user.username)


def _item_rows(cart, payer_name):
    rows = []
    for item in cart.items.select_related('service', 'variant').order_by('date', 'time', 'id'):
        who = escape(item.beneficiary_name) if item.beneficiary_name else payer_name
        # Chantier "service variantes V1.5" partie 2/2 — variante accolée au
        # nom du service pour que le client voie exactement la coupe choisie.
        service_label = escape(item.service.name)
        if item.variant_id:
            service_label += f" · {escape(item.variant.name)}"
        rows.append(_row(
            f"{service_label} · {who}",
            f"{format_date_fr(item.date)} · {format_heure_fr(item.time)} · {escape(item.barber)}",
        ))
    return rows


def render_cart_confirmation_email(cart, app_url):
    first_name = _first_name(cart.user)
    count = cart.items.count()
    subject = 'Vos rendez-vous WilloBarber sont confirmés 💈'
    title = 'Vos rendez-vous sont confirmés.' if count > 1 else 'Votre rendez-vous est confirmé.'
    intro = 'Merci pour votre réservation, nous avons hâte de vous accueillir.'
    rows = _item_rows(cart, first_name) + [
        _row('Total réglé', _eur(cart.total_amount)), _row('Adresse', SALON_ADDRESS),
    ]
    note = (f"Votre panier a été intégralement réglé en ligne via Stripe ({_eur(cart.total_amount)}). "
            "Aucun solde à régler au salon.")
    policy = ("Annulation gratuite jusqu'à 24h avant le premier rendez-vous. "
              "L'annulation porte sur l'ensemble des rendez-vous de ce panier.")
    return subject, _render_layout(subject, 'RÉSERVATION CONFIRMÉE', title, first_name, intro, rows, note,
                                   'Voir mes RDV', app_url, policy)


def render_cart_refund_email(cart):
    first_name = _first_name(cart.user)
    subject = 'Votre réservation WilloBarber n\'a pas pu être confirmée'
    intro = ("Votre paiement a bien été reçu, mais au moins un des créneaux choisis n'était plus disponible. "
             "Pour ne pas vous laisser une réservation incomplète, aucun rendez-vous n'a été enregistré.")
    rows = _item_rows(cart, first_name) + [_row('Montant remboursé', _eur(cart.total_amount))]
    note = ("Le remboursement intégral a été lancé sur votre carte. "
            "Il apparaît généralement sous 5 à 10 jours ouvrés selon votre banque.")
    return subject, _render_layout(subject, 'PAIEMENT REMBOURSÉ', 'Votre paiement vous est remboursé.',
                                   first_name, intro, rows, note, None, None,
                                   "Vous pouvez choisir de nouveaux créneaux dans l'application.")


def _send(cart_id, kind, app_url=None):
    """Cible du thread : ne lève jamais."""
    try:
        cart = Cart.objects.select_related('user').get(pk=cart_id)
        if not cart.user.email:
            logger.warning("Email panier %s non envoyé : client %s sans adresse email", kind, cart.user_id)
            return
        if kind == 'confirmed':
            subject, html = render_cart_confirmation_email(cart, app_url)
        else:
            subject, html = render_cart_refund_email(cart)
        response = send_html_email(cart.user.email, subject, html)
        logger.info("Email panier %s envoyé (panier %s) — SendGrid status=%s", kind, cart_id, response.status_code)
    except Exception:
        logger.exception("Échec email panier %s (panier %s)", kind, cart_id)
    finally:
        connection.close()


def send_admin_auto_refund_notice(cart_id, payment_intent_id, reason):
    """Information admin : remboursement automatique effectué (pas une erreur à relancer)."""
    try:
        subject = f"ℹ️ Panier {cart_id} remboursé automatiquement"
        html = (f"<p>Le paiement du panier <b>{cart_id}</b> a réussi mais n'a pas pu donner ses rendez-vous "
                f"({escape(reason)}). Il a été remboursé intégralement.</p>"
                f"<p>PaymentIntent : {escape(payment_intent_id or '—')}</p>")
        send_html_email(settings.ADMIN_EMAIL, subject, html)
    except Exception:
        logger.exception("Échec info admin remboursement auto (panier %s)", cart_id)
    finally:
        connection.close()


def _thread(target, *args):
    threading.Thread(target=target, args=args, daemon=True).start()


def queue_cart_confirmation_email(cart, app_url):
    transaction.on_commit(lambda: _thread(_send, cart.id, 'confirmed', app_url))


def queue_auto_refund_emails(cart, reason):
    transaction.on_commit(lambda: (
        _thread(_send, cart.id, 'refunded'),
        _thread(send_admin_auto_refund_notice, cart.id, cart.stripe_payment_intent_id, reason),
    ))


def queue_auto_refund_failure_alert(cart, error):
    # Alerte existante de core : remboursement à traiter à la main.
    transaction.on_commit(lambda: _thread(
        send_refund_failure_alert, f"panier {cart.id}", cart.stripe_payment_intent_id, error,
    ))
