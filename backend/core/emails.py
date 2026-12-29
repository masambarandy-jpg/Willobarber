import base64
import logging
import threading
from datetime import datetime, timedelta
from decimal import Decimal
from html import escape

import sendgrid
from django.conf import settings
from django.db import connection, transaction
from django.utils import timezone
from sendgrid.helpers.mail import (
    Attachment, Cc, Content, Disposition, Email, FileContent, FileName, FileType, Mail, To,
)

from .barbers import display_barber

logger = logging.getLogger(__name__)

JOURS_FR = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche']
MOIS_FR = [
    'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
    'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
]


def format_date_fr(date):
    """Ex: "Jeudi 30 juillet 2026\""""
    return f"{JOURS_FR[date.weekday()]} {date.day} {MOIS_FR[date.month - 1]} {date.year}"


def format_date_fr_short(date):
    """Ex: "29 juillet 2026\" (sans le jour de la semaine)"""
    return f"{date.day} {MOIS_FR[date.month - 1]} {date.year}"


def format_heure_fr(time):
    """Ex: "10h30\""""
    return f"{time.hour}h{str(time.minute).zfill(2)}"


# ─── Emails de rendez-vous (confirmation, reprogrammation, annulation) ──────────
# Même chaîne que la facture boutique : SendGrid, envoi dans un thread après le
# commit de la réservation, échec journalisé sans jamais bloquer la résa.


SALON_ADDRESS = 'Rue Auguste Van Zande 78, 1082 Bruxelles'
SALON_PHONE = '+32 2 555 04 04'
SALON_EMAIL = 'contact@willobarber.be'
CANCELLATION_DELAY = timedelta(hours=24)
LATE_CANCELLATION_FEE = Decimal('5.00')



def is_secondary_child(reservation):
    """Réservations « enfants » : book.tsx crée une résa par enfant ; seule la
    1re porte le paiement et child_count. Les suivantes (rattachées à la 1re,
    sans PaymentIntent, amount_paid=0) ne déclenchent pas d'email en double."""
    return (
        reservation.parent_reservation_id is not None
        and not reservation.payment_intent_id
        and reservation.amount_paid is not None
        and float(reservation.amount_paid) == 0
        and (reservation.child_count or 1) == 1
    )

CREAM = '#FAF7F1'
GOLD = '#C9A84C'
GOLD_DARK = '#8B6914'
INK = '#1A1208'
MUTED = '#8A847C'
SERIF = "Georgia, 'Times New Roman', serif"
SANS = "-apple-system, 'Helvetica Neue', Arial, sans-serif"


def _eur(amount):
    amount = float(amount)
    return f"{amount:.0f} €" if amount == int(amount) else f"{amount:.2f} €".replace('.', ',')


def reservation_start(reservation):
    """Début du RDV, en heure du salon (date/heure naïves = heure de Bruxelles)."""
    from .recommendations import SALON_TZ
    return datetime.combine(reservation.date, reservation.time, tzinfo=SALON_TZ)


def is_late_cancellation(reservation, now=None):
    # Exactement 24h avant le RDV = déjà tardif : seul un délai > 24h ouvre le remboursement.
    return reservation_start(reservation) - (now or timezone.now()) <= CANCELLATION_DELAY


def late_cancellation_amounts(reservation):
    """(remboursement, frais conservés) d'une annulation tardive, sur le montant
    réellement payé en ligne : un acompte de 5 € ne rembourse donc rien (CGV art. 3.2)."""
    paid = (reservation.amount_paid or Decimal('0')) if reservation.payment_intent_id else Decimal('0')
    refund = max(Decimal('0'), paid - LATE_CANCELLATION_FEE)
    return refund, paid - refund


def _payment(reservation):
    """(total, payé en ligne) — le paiement n'est porté que par la 1re résa d'un groupe."""
    total = float(reservation.service.price) * (reservation.child_count or 1)
    paid = float(reservation.amount_paid or 0) if reservation.payment_intent_id else 0.0
    return total, paid


def _payment_sentence(reservation):
    total, paid = _payment(reservation)
    if paid >= total > 0:
        return f"Votre prestation a été intégralement réglée en ligne via Stripe ({_eur(paid)}). Aucun solde à régler au salon."
    if paid > 0:
        return (f"Un acompte de {_eur(paid)} a été payé via Stripe. "
                f"Le solde de {_eur(total - paid)} est à régler au salon.")
    return f"Le règlement de {_eur(total)} se fait au salon."


def _row(label, value, strike=False):
    style = f"text-decoration:line-through;color:{MUTED};" if strike else f"color:{INK};font-weight:bold;"
    return (
        f'<tr><td style="padding:9px 0;color:{MUTED};font-family:{SANS};font-size:13px;'
        f'border-bottom:1px solid #EFE8DA;">{label}</td>'
        f'<td align="right" style="padding:9px 0;font-family:{SANS};font-size:14px;'
        f'border-bottom:1px solid #EFE8DA;{style}">{value}</td></tr>'
    )


def render_reservation_email(reservation, kind, app_url, previous=None):
    """(sujet, html) pour kind = 'confirmed' | 'rescheduled'.
    previous : {'date', 'time'} de l'ancien créneau (reprogrammation)."""
    user = reservation.user
    first_name = escape(user.first_name or user.username)
    service = escape(reservation.service.name)
    # Chantier "service variantes V1.5" partie 2/2 — variante accolée au nom du
    # service ("Signature WilloBarber · Taper bas"), sous la même ligne que
    # l'intitulé pour que le client voie exactement la coupe réservée.
    if reservation.variant_id:
        service += f" · {escape(reservation.variant.name)}"
    if (reservation.child_count or 1) > 1:
        service += f" × {reservation.child_count}"
    date_fr = format_date_fr(reservation.date)
    heure_fr = format_heure_fr(reservation.time)

    if kind == 'confirmed':
        subject = 'Votre rendez-vous WilloBarber est confirmé 💈'
        kicker, title = 'RÉSERVATION CONFIRMÉE', 'Votre rendez-vous est confirmé.'
        intro = 'Merci pour votre réservation, nous avons hâte de vous accueillir.'
        rows = [_row('Prestation', service), _row('Barbier', escape(display_barber(reservation))),
                _row('Date', date_fr), _row('Heure', heure_fr), _row('Adresse', SALON_ADDRESS)]
        note = _payment_sentence(reservation)
    elif kind == 'rescheduled':
        subject = 'Votre rendez-vous WilloBarber a été reprogrammé 💈'
        kicker, title = 'RENDEZ-VOUS REPROGRAMMÉ', 'Votre rendez-vous a été déplacé.'
        intro = 'Voici votre nouveau créneau. Votre paiement reste associé à ce rendez-vous.'
        rows = [_row('Prestation', service), _row('Barbier', escape(display_barber(reservation)))]
        if previous:
            rows.append(_row('Ancien créneau', f"{format_date_fr(previous['date'])} · {format_heure_fr(previous['time'])}", strike=True))
        rows += [_row('Nouvelle date', date_fr), _row('Nouvelle heure', heure_fr), _row('Adresse', SALON_ADDRESS)]
        note = _payment_sentence(reservation)
    else:
        raise ValueError(f"Type d'email inconnu : {kind}")

    cta_label = 'Voir mon RDV'
    policy = ("Annulation ou modification gratuite jusqu'à 24h avant le rendez-vous. "
              "Passé ce délai, l'acompte est conservé.")
    html = _render_layout(subject, kicker, title, first_name, intro, rows, note, cta_label, app_url, policy)
    return subject, html


def render_cancellation_email(reservation, first_name, refund_failed=False):
    """(sujet, html) adaptés au motif : annulation client, no-show, demande du client ou salon."""
    reason = reservation.cancellation_reason if reservation.cancelled_by == 'barber' else None
    _, paid = _payment(reservation)
    refund = float(reservation.refund_amount or 0)

    if reason == 'client_no_show':
        subject = 'Vous avez manqué votre rendez-vous WilloBarber'
        kicker, title = 'RENDEZ-VOUS MANQUÉ', 'Vous avez manqué votre rendez-vous.'
        intro = "Vous avez manqué votre RDV et nous n'avons pas pu vous accueillir."
    elif reason == 'client_requested':
        subject = 'Votre rendez-vous WilloBarber a été annulé'
        kicker, title = 'RENDEZ-VOUS ANNULÉ', 'Votre rendez-vous a été annulé.'
        intro = "À votre demande, nous avons annulé votre rendez-vous."
    elif reason == 'salon_unavailable':
        subject = 'Votre rendez-vous WilloBarber a été annulé'
        kicker, title = 'RENDEZ-VOUS ANNULÉ', 'Votre rendez-vous a été annulé.'
        intro = ("Nous sommes désolés, votre RDV a été annulé pour raison indépendante de votre volonté. "
                 "Remboursement intégral de toute somme payée en ligne.")
    else:
        subject = 'Votre rendez-vous WilloBarber a été annulé'
        kicker, title = 'RENDEZ-VOUS ANNULÉ', 'Votre rendez-vous a été annulé.'
        intro = "Nous confirmons l'annulation de votre rendez-vous."

    if reservation.status == 'cancelled_late_partial_refund' and paid > 0:
        late_refund, fee = late_cancellation_amounts(reservation)
        refunded = "traité manuellement dans les 24h" if refund_failed else _eur(late_refund).replace(' ', '')
        note = (f"Frais d'annulation tardive : {_eur(fee).replace(' ', '')}<br>"
                f"Montant remboursé : {refunded}<br>"
                "Conformément à l'article 3.2 de nos CGV.")
    elif refund_failed:
        note = "Le remboursement sera traité manuellement dans les 24h."
    elif refund > 0:
        note = f"{_eur(refund)} vous sont intégralement remboursés sur votre carte (délai bancaire de 5 à 10 jours ouvrés)."
    elif paid > 0:
        note = f"Conformément à nos conditions, le paiement de {_eur(paid)} n'est pas remboursé."
    else:
        note = "Aucun paiement en ligne n'avait été effectué pour ce rendez-vous."
    note += (" Vos points fidélité sont conservés." if reason == 'salon_unavailable'
             else " Les points fidélité de ce rendez-vous ont été retirés.")

    service_label = escape(reservation.service.name)
    if reservation.variant_id:
        service_label += f" · {escape(reservation.variant.name)}"
    rows = [_row('Prestation', service_label),
            _row('Date', format_date_fr(reservation.date), strike=True),
            _row('Heure', format_heure_fr(reservation.time), strike=True)]
    # Récapitulatif d'un groupe : les enfants annulés en même temps que le parent.
    children = reservation.child_reservations.filter(cancelled_at=reservation.cancelled_at).order_by('date', 'time')
    rows += [_row('RDV lié', f"{format_date_fr(c.date)} · {format_heure_fr(c.time)}", strike=True) for c in children]
    return subject, _render_layout(
        subject, kicker, title, escape(first_name), intro, rows, note,
        'Reprendre rendez-vous', settings.APP_URL,
        "Annulation gratuite jusqu'à 24h avant le rendez-vous.",
    )


def _render_layout(subject, kicker, title, first_name, intro, rows, note, cta_label, cta_url, policy):
    """Gabarit commun des emails client (en-tête, carte, CTA or, pied de page).
    Sans cta_url (APP_URL non configurée hors requête HTTP), le bouton est omis."""
    cta = (
        f"""<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:26px;"><tr>
        <td style="background:{GOLD};border-radius:100px;">
          <a href="{escape(cta_url)}" style="display:inline-block;padding:14px 30px;font-family:{SANS};font-size:15px;font-weight:bold;color:{INK};text-decoration:none;">{cta_label} →</a>
        </td></tr></table>"""
        if cta_url else ''
    )
    return f"""<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{escape(subject)}</title></head>
<body style="margin:0;padding:0;background:{CREAM};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:{CREAM};">
<tr><td align="center" style="padding:32px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
    <tr><td style="padding:0 4px 24px;">
      <span style="font-family:{SERIF};font-size:22px;color:{GOLD};">{{w}}</span>
      <span style="font-family:{SERIF};font-size:20px;color:{INK};font-weight:bold;"> willobarber</span>
      <div style="font-family:{SANS};font-size:10px;letter-spacing:2.5px;color:{MUTED};margin-top:4px;">SALON DE BARBIER · BRUXELLES</div>
    </td></tr>
    <tr><td style="background:#FFFFFF;border-radius:16px;padding:32px 28px;border:1px solid #EFE8DA;">
      <div style="font-family:{SANS};font-size:10px;font-weight:bold;letter-spacing:2.5px;color:{GOLD_DARK};">— {kicker}</div>
      <h1 style="margin:10px 0 0;font-family:{SERIF};font-size:28px;line-height:1.2;color:{INK};font-weight:normal;">{title}</h1>
      <p style="margin:18px 0 0;font-family:{SANS};font-size:15px;color:{INK};">Bonjour {first_name},</p>
      <p style="margin:8px 0 0;font-family:{SANS};font-size:15px;line-height:1.55;color:#4A443C;">{intro}</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:22px;border-top:2px solid {GOLD};">
        {''.join(rows)}
      </table>
      <div style="margin-top:22px;padding:14px 16px;background:{CREAM};border-left:3px solid {GOLD};border-radius:6px;font-family:{SANS};font-size:14px;line-height:1.5;color:{INK};">{note}</div>
      {cta}
      <p style="margin:24px 0 0;font-family:{SANS};font-size:12px;line-height:1.5;color:{MUTED};">{policy}</p>
    </td></tr>
    <tr><td align="center" style="padding:24px 8px 0;font-family:{SANS};font-size:12px;line-height:1.6;color:{MUTED};">
      <span style="font-family:{SERIF};color:{INK};font-weight:bold;">WilloBarber</span><br>
      {SALON_ADDRESS}<br>{SALON_PHONE} · <a href="mailto:{SALON_EMAIL}" style="color:{GOLD_DARK};">{SALON_EMAIL}</a>
    </td></tr>
  </table>
</td></tr></table>
</body></html>"""


def render_waitlist_email(entry, cta_url):
    """(sujet, html) : un créneau suivi en liste d'attente vient de se libérer."""
    user = entry.client
    subject = "Un créneau vient de se libérer chez WilloBarber ✨"
    rows = [_row('Barbier', escape(display_barber(entry))), _row('Date', format_date_fr(entry.date)),
            _row('Heure', format_heure_fr(entry.time))]
    if entry.service_name:
        rows.insert(0, _row('Prestation', escape(entry.service_name)))
    return subject, _render_layout(
        subject,
        kicker='LISTE D’ATTENTE',
        title='Votre créneau s’est libéré.',
        first_name=escape(user.first_name or user.username),
        intro="Bonne nouvelle : le créneau que vous suiviez est de nouveau disponible.",
        rows=rows,
        note=("Premier arrivé, premier servi : les autres clients en liste d’attente ont "
              "été prévenus en même temps. Réservez vite pour le garder."),
        cta_label='Réserver ce créneau',
        cta_url=cta_url,
        policy="Vous recevez cet email car vous avez demandé à être prévenu pour ce créneau.",
    )


def send_waitlist_email(entry_id, cta_url):
    """Cible du thread : relit l'alerte, envoie. Ne lève jamais."""
    from .models import WaitlistEntry
    try:
        entry = WaitlistEntry.objects.select_related('client').get(pk=entry_id)
        if not entry.client.email:
            logger.warning("Email liste d'attente non envoyé : client %s sans adresse email", entry.client_id)
            return
        subject, html = render_waitlist_email(entry, cta_url)
        response = send_html_email(entry.client.email, subject, html)
        logger.info("Email liste d'attente envoyé (alerte %s) — SendGrid status=%s", entry_id, response.status_code)
    except Exception:
        logger.exception("Échec email liste d'attente (alerte %s)", entry_id)
    finally:
        connection.close()


def queue_waitlist_email(entry, cta_url):
    transaction.on_commit(lambda: threading.Thread(
        target=send_waitlist_email, args=(entry.id, cta_url), daemon=True,
    ).start())


def render_activation_email(client, url):
    """(sujet, html) : lien d'activation d'un compte walk-in."""
    subject = 'Activez votre compte WilloBarber'
    return subject, _render_layout(
        subject,
        kicker='VOTRE COMPTE',
        title='Activez votre compte.',
        first_name=escape(client.first_name),
        intro='Merci de votre visite ! Choisissez un mot de passe pour retrouver votre compte dans l’app.',
        rows=[_row('Points fidélité', client.loyalty_points), _row('Historique', 'Toutes vos coupes'),
              _row('Réservation', 'En quelques secondes')],
        note=f'Ce lien est personnel et valable {client.ACTIVATION_TOKEN_LIFETIME.days} jours.',
        cta_label='Activer mon compte',
        cta_url=url,
        policy="Si vous n'êtes pas venu chez WilloBarber, ignorez cet email.",
    )


def render_verification_email(user, url):
    """(sujet, html) : lien de vérification de l'email d'un compte créé par register."""
    subject = 'Vérifiez votre email WilloBarber'
    hours = int(user.EMAIL_VERIFICATION_TOKEN_LIFETIME.total_seconds() // 3600)
    return subject, _render_layout(
        subject,
        kicker='VOTRE COMPTE',
        title='Vérifiez votre email.',
        first_name=escape(user.first_name or user.username),
        intro='Un compte WilloBarber vient d’être créé avec cette adresse. Confirmez qu’elle est bien à vous '
              'en saisissant le mot de passe choisi à l’inscription.',
        rows=[],
        note=f'Ce lien est personnel et valable {hours} heures.',
        cta_label='Vérifier mon email',
        cta_url=url,
        policy="Si vous n'avez pas créé ce compte, ignorez cet email : il restera inactif.",
    )


def send_verification_email(user_id, to_email, subject, html):
    """Cible du thread. Ne lève jamais."""
    try:
        send_html_email(to_email, subject, html)
    except Exception:
        logger.exception("Échec email de vérification (client %s)", user_id)


def queue_verification_email(user, url):
    args = (user.pk, user.email, *render_verification_email(user, url))
    transaction.on_commit(lambda: threading.Thread(
        target=send_verification_email, args=args, daemon=True,
    ).start())


def send_html_email(to_email, subject, html, cc=None, attachments=()):
    """Envoi SendGrid. Lève une exception si SendGrid refuse (clé absente,
    expéditeur non vérifié → 403, etc.).
    attachments : (nom du fichier, type MIME, contenu en bytes)."""
    api_key = getattr(settings, 'SENDGRID_API_KEY', None)
    if not api_key:
        raise RuntimeError('SENDGRID_API_KEY absent')
    message = Mail(
        from_email=Email(settings.SENDGRID_FROM_EMAIL, settings.SENDGRID_FROM_NAME),
        to_emails=To(to_email),
        subject=subject,
        html_content=Content('text/html', html),
    )
    if cc:
        message.add_cc(Cc(cc))
    for filename, mime_type, content in attachments:
        message.add_attachment(Attachment(
            FileContent(base64.b64encode(content).decode()),
            FileName(filename), FileType(mime_type), Disposition('attachment'),
        ))
    return sendgrid.SendGridAPIClient(api_key=api_key).send(message)


def send_cancellation_email(reservation_id, refund_failed, to_email, first_name):
    """Cible du thread : relit la résa annulée, envoie. Ne lève jamais."""
    from .models import Reservation
    try:
        reservation = Reservation.objects.select_related('service').get(pk=reservation_id)
        if not to_email:
            logger.warning("Email d'annulation non envoyé : client %s sans adresse email", reservation.user_id)
            return
        subject, html = render_cancellation_email(reservation, first_name, refund_failed)
        response = send_html_email(to_email, subject, html)
        logger.info("Email d'annulation envoyé (réservation %s) — SendGrid status=%s", reservation_id, response.status_code)
    except Exception:
        logger.exception("Échec email d'annulation (réservation %s)", reservation_id)
    finally:
        connection.close()


def queue_cancellation_email(reservation, refund_failed=False):
    # Coordonnées lues tout de suite : la suppression de compte anonymise le client juste après.
    user = reservation.user
    args = (reservation.id, refund_failed, user.email, user.first_name or user.username)
    transaction.on_commit(lambda: threading.Thread(
        target=send_cancellation_email, args=args, daemon=True,
    ).start())


def send_refund_failure_alert(reservation_id, payment_intent_id, error):
    """Cible du thread : prévient l'admin qu'un remboursement est à traiter. Ne lève jamais."""
    try:
        subject = f"⚠️ Remboursement Stripe en échec — réservation {reservation_id}"
        html = (f"<p>Le remboursement de la réservation <b>{reservation_id}</b> a échoué.</p>"
                f"<p>PaymentIntent : {escape(payment_intent_id or '—')}<br>Erreur : {escape(error)}</p>"
                "<p>À relancer depuis l'admin Django (Refund attempts → « Retry refund ») dans les 24h.</p>")
        send_html_email(settings.ADMIN_EMAIL, subject, html)
    except Exception:
        logger.exception("Échec alerte admin remboursement (réservation %s)", reservation_id)
    finally:
        connection.close()


def queue_refund_failure_alert(reservation, error):
    transaction.on_commit(lambda: threading.Thread(
        target=send_refund_failure_alert,
        args=(reservation.id, reservation.payment_intent_id, error),
        daemon=True,
    ).start())


def send_reservation_email(reservation_id, kind, app_url, previous=None):
    """Cible du thread : relit la résa, rend le template, envoie. Ne lève jamais."""
    from .models import Reservation
    try:
        reservation = Reservation.objects.select_related('user', 'service').get(pk=reservation_id)
        if is_secondary_child(reservation):
            return
        if not reservation.user.email:
            logger.warning("Email RDV %s non envoyé : client %s sans adresse email", kind, reservation.user_id)
            return
        subject, html = render_reservation_email(reservation, kind, app_url, previous=previous)
        response = send_html_email(reservation.user.email, subject, html)
        logger.info("Email RDV %s envoyé (réservation %s) — SendGrid status=%s", kind, reservation_id, response.status_code)
    except Exception:
        # Body SendGrid (ex. « The from address does not match a verified Sender
        # Identity ») inclus dans l'exception HTTPError → visible dans les logs.
        logger.exception("Échec email RDV %s (réservation %s)", kind, reservation_id)
    finally:
        connection.close()


def queue_reservation_email(reservation, kind, app_url, **context):
    """Envoie après le commit, dans un thread : la réponse HTTP n'attend pas SendGrid."""
    transaction.on_commit(lambda: threading.Thread(
        target=send_reservation_email,
        args=(reservation.id, kind, app_url),
        kwargs=context,
        daemon=True,
    ).start())
