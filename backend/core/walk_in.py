"""Clients sans réservation (walk-in) : RDV créé par le salon, puis activation
du compte léger par le client grâce à un lien reçu par email ou SMS."""
import logging
import secrets
import unicodedata
from urllib.parse import urlencode

from django.conf import settings
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.shortcuts import render
from django.urls import reverse
from django.utils import translation
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_http_methods
from rest_framework import status
from rest_framework.exceptions import APIException
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from cart.availability import is_slot_held, reservation_on_slot

from . import fidelity, sse
from .barbers import resolve_barber
from .emails import render_activation_email, send_html_email
from .models import DEFAULT_BARBER, Reservation, Service, User
from .permissions import IsAdmin, IsBarber
from .phone import normalize_phone
from .recommendations import salon_now
from .serializers import ActivateAccountSerializer, ActivationLinkSerializer, QuickReservationSerializer
from .signals import reservation_payload
from .sms import send_activation_sms

logger = logging.getLogger(__name__)


class WalkInError(APIException):
    """Réponse {'error', 'code', …}. Levée dans un atomic(), elle annule tout."""

    def __init__(self, code, message, status_code=status.HTTP_400_BAD_REQUEST, **extra):
        super().__init__(message, code)
        self.status_code = status_code
        self.detail = {'error': message, 'code': code, **extra}


def _validated(serializer_class, request):
    serializer = serializer_class(data=request.data)
    if not serializer.is_valid():
        raise WalkInError('invalid_data', 'Données invalides.', details=serializer.errors)
    return serializer.validated_data


# ─── RDV rapide ──────────────────────────────────────────────────────────────

def _name_key(name):
    """« Jean-Noël » et « jean noel » sont le même prénom."""
    decomposed = unicodedata.normalize('NFKD', name).casefold()
    return ''.join(c for c in decomposed if c.isalnum())


def _create_walk_in(first_name, phone, phone_e164):
    max_length = User._meta.get_field('phone').max_length
    return User.objects.create_user(
        username=f'walkin-{secrets.token_hex(6)}',
        first_name=first_name,
        phone=phone if len(phone) <= max_length else phone_e164,
        account_status='walk_in',
    )


def _get_or_create_client(first_name, phone, phone_e164, confirm_existing):
    """(client, existait déjà). À appeler dans un atomic() : le client est verrouillé."""
    existing = User.objects.select_for_update().filter(phone_e164=phone_e164)
    client = existing.first()
    if client is None:
        try:
            with transaction.atomic():
                return _create_walk_in(first_name, phone, phone_e164), False
        except IntegrityError:
            # Même numéro créé au même instant par une autre requête.
            client = existing.first()
            if client is None:
                raise

    if client.role != 'client' or client.is_staff or client.is_superuser:
        raise WalkInError('staff_phone', "Ce numéro appartient à un membre de l'équipe.")
    if not confirm_existing and _name_key(client.first_name) != _name_key(first_name):
        raise WalkInError(
            'name_mismatch',
            'Ce numéro appartient déjà à un client avec un autre prénom. Confirmez pour utiliser son compte.',
            status.HTTP_409_CONFLICT,
            existing_first_name=client.first_name,
            existing_last_name=client.last_name,
        )
    if client.is_banned:
        logger.warning("[BAN] RDV rapide refusé : client banni %s", client.pk)
        # Réponse lue par le salon : le motif y figure, contrairement à
        # banned_client_response (views.py).
        raise WalkInError(
            'user_banned',
            f"Ce client est banni (raison : {client.ban_reason}). "
            "Débannissez-le d'abord ou créez un autre client.",
            status.HTTP_403_FORBIDDEN,
            user_id=client.pk,
            ban_reason=client.ban_reason,
            banned_at=client.banned_at.isoformat() if client.banned_at else None,
        )
    if client.is_deleted:
        # Supprimé par le salon (une suppression RGPD efface le numéro) : il revient.
        client.is_deleted = False
        client.deleted_at = None
        client.save(update_fields=['is_deleted', 'deleted_at'])
    return client, True


class QuickReservationView(APIView):
    """RDV confirmé créé par le salon pour un client, inscrit ou non. Comme pour
    toute résa du staff, les horaires d'ouverture ne sont pas imposés."""
    permission_classes = [IsAuthenticated, IsBarber | IsAdmin]

    def post(self, request):
        data = _validated(QuickReservationSerializer, request)
        day, at = data['date'], data['time']

        phone_e164 = normalize_phone(data['phone'])
        if phone_e164 is None:
            raise WalkInError('invalid_phone', 'Numéro de téléphone invalide')
        # Aucun lien en base entre un compte barbier et son agenda.
        barber = data.get('barber') or (DEFAULT_BARBER if IsAdmin().has_permission(request, self) else None)
        if barber is None:
            raise WalkInError('barber_required', 'Précisez le barbier.')
        # Un créneau déjà commencé aujourd'hui reste permis : le client est là.
        if day < salon_now().date():
            raise WalkInError('past_date', 'Cette date est déjà passée.')
        service = Service.objects.filter(pk=data['service_id']).first()
        if service is None:
            raise WalkInError('service_not_found', 'Prestation introuvable.', status.HTTP_404_NOT_FOUND)

        slot_taken = WalkInError('slot_taken', 'Créneau indisponible', status.HTTP_409_CONFLICT)
        with transaction.atomic():
            if reservation_on_slot(barber, day, at, lock=True) or is_slot_held(barber, day, at):
                raise slot_taken
            client, was_existing = _get_or_create_client(
                data['first_name'], data['phone'], phone_e164, data['confirm_existing'],
            )
            try:
                with transaction.atomic():
                    # Chantier #16 Phase 3 Commit 2 — résolution FK à partir
                    # du prénom choisi par le salon (None toléré si barbier
                    # pas encore seedé, le commit 4 l'imposera).
                    reservation = Reservation.objects.create(
                        user=client, service=service, date=day, time=at, barber=barber,
                        barber_fk=resolve_barber(barber),
                        status='confirmed', payment_status='unpaid',
                    )
            except IntegrityError:
                # Créneau pris entre-temps (unique_active_reservation_slot_per_barber).
                raise slot_taken
            # Au client, pas au coiffeur : l'annulation les retire au client.
            fidelity.award_reservation_points(client, reservation)
            # Un walk-in est un 'confirmed' immédiat : post_save déclencherait
            # bien un 'new_reservation', mais le dashboard interprète alors la
            # notification comme un RDV pris par un client, pas un ajout manuel.
            # L'événement dédié permet aux clients SSE (planning, toast) de
            # distinguer les deux cas. Publication après commit : sinon le
            # coiffeur rechargerait le planning sans y trouver le RDV.
            transaction.on_commit(
                lambda payload=reservation_payload(reservation): sse.publish('walkin_added', payload)
            )

        return Response({
            'reservation_id': reservation.id,
            'user_id': client.id,
            'user_first_name': client.first_name,
            'user_was_existing': was_existing,
            'user_account_status': client.account_status,
        }, status=status.HTTP_201_CREATED)


# ─── Activation du compte ────────────────────────────────────────────────────

def _activation_url(request, client, raw_token, page='activation-page'):
    query = urlencode({'token': raw_token, 'user_id': client.pk})
    url = request.build_absolute_uri(f"{reverse(page)}?{query}")
    # Derrière le proxy Railway, Django se croit en http : le token ne doit pas
    # circuler en clair.
    return url if settings.DEBUG else url.replace('http://', 'https://', 1)


def _send_activation_link(client, email, url):
    """Canal utilisé ('email' / 'sms'), ou None si rien n'est parti."""
    if not email:
        return 'sms' if send_activation_sms(client, url) else None
    try:
        send_html_email(email, *render_activation_email(client, url))
        return 'email'
    except Exception:
        logger.exception("Échec email d'activation (client %s)", client.pk)
        return None


class SendActivationLinkView(APIView):
    permission_classes = [IsAuthenticated, IsBarber | IsAdmin]

    def post(self, request, pk):
        # Adresse non enregistrée sur le compte : une faute de frappe donnerait
        # accès au compte à un inconnu (connexion Google, mot de passe oublié).
        email = _validated(ActivationLinkSerializer, request)['email']
        client = User.objects.filter(pk=pk, role='client', is_deleted=False).first()
        if client is None:
            raise WalkInError('client_not_found', 'Client introuvable.', status.HTTP_404_NOT_FOUND)
        if not client.is_walk_in():
            raise WalkInError('already_active', 'Ce compte est déjà actif')

        raw_token = client.generate_activation_token()
        channel = _send_activation_link(client, email, _activation_url(request, client, raw_token))
        return Response({
            'activation_link_sent': channel is not None,
            'channel': channel,
            'expires_at': client.activation_token_expires_at,
        })


def _check_activation_link(user, token):
    invalid = WalkInError('invalid_token', 'Lien invalide ou expiré')
    if user is None or user.is_deleted:
        raise invalid
    if not user.is_walk_in():
        raise WalkInError('already_active', 'Ce compte est déjà actif')
    if not user.has_valid_activation_token(token):
        raise invalid


def _activate(user_id, token, email, password):
    email_taken = WalkInError('email_taken', 'Cet email est déjà utilisé par un autre compte.')
    with transaction.atomic():
        # Verrou : un lien ne sert qu'une fois, même cliqué deux fois.
        user = User.objects.select_for_update().filter(pk=user_id).first()
        _check_activation_link(user, token)
        if User.objects.filter(Q(email__iexact=email) | Q(username__iexact=email)).exclude(pk=user.pk).exists():
            raise email_taken

        # L'app se connecte avec l'email comme username.
        user.email = user.username = email
        with translation.override('fr'):
            try:
                validate_password(password, user=user)
            except ValidationError as e:
                raise WalkInError('weak_password', ' '.join(e.messages))
        try:
            with transaction.atomic():
                user.save(update_fields=['email', 'username'])
        except IntegrityError:
            raise email_taken
        user.activate(password)
    return user


class ActivateAccountView(APIView):
    permission_classes = [AllowAny]
    # Un vieux JWT envoyé par l'app ne doit pas provoquer de 401 ici.
    authentication_classes = []

    def post(self, request):
        user = _activate(**_validated(ActivateAccountSerializer, request))
        return Response({
            'activated': True,
            'user_id': user.id,
            'message': 'Compte activé. Vous pouvez maintenant vous connecter.',
        })


@never_cache
@require_http_methods(['GET', 'POST'])
def activation_page(request):
    """Page ouverte depuis le lien. L'afficher ne consomme pas le token (les
    messageries ouvrent les liens pour en faire un aperçu)."""
    token = request.GET.get('token', '')
    user_id = request.GET.get('user_id', '')
    context = {}
    status_code = 200
    try:
        user = User.objects.filter(pk=user_id).first() if user_id.isdecimal() and len(user_id) < 19 else None
        _check_activation_link(user, token)
        context = {'show_form': True, 'first_name': user.first_name, 'email': request.POST.get('email', '')}
        if request.method == 'POST':
            password = request.POST.get('password', '')
            if password != request.POST.get('password2', ''):
                raise WalkInError('password_mismatch', 'Les mots de passe ne correspondent pas.')
            serializer = ActivateAccountSerializer(data={
                'user_id': user_id, 'token': token, 'email': context['email'], 'password': password,
            })
            if not serializer.is_valid():
                raise WalkInError('invalid_data', 'Vérifiez votre email et votre mot de passe.')
            _activate(**serializer.validated_data)
            context = {'activated': True}
    except WalkInError as e:
        context['error'] = e.detail['error']
        status_code = e.status_code
    response = render(request, 'activation.html', context, status=status_code)
    # Le token est dans l'URL : ne pas le transmettre à un autre site. Pas
    # 'no-referrer' : le navigateur enverrait « Origin: null », refusé par le CSRF.
    response['Referrer-Policy'] = 'same-origin'
    return response
