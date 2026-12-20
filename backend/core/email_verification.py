"""Double opt-in : un compte créé par register reste pending_verification tant
que le lien reçu par email n'a pas été confirmé avec le mot de passe choisi."""
from django.core.cache import cache
from django.db import transaction
from django.shortcuts import render
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_http_methods
from rest_framework import status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from .emails import queue_verification_email
from .models import User
from .serializers import ResendVerificationSerializer, VerifyEmailSerializer
from .walk_in import WalkInError, _activation_url, _validated

MAX_PASSWORD_ATTEMPTS = 5
PASSWORD_ATTEMPTS_WINDOW = 15 * 60
MAX_RESENDS = 5
RESENDS_WINDOW = 60 * 60


def _over_limit(key, limit, window):
    """Compte un essai ; True si la limite est dépassée. Cache en mémoire,
    propre au processus : suffisant avec le worker unique de railway.toml."""
    cache.add(key, 0, window)
    try:
        return cache.incr(key) > limit
    except ValueError:  # expiré entre les deux appels
        cache.set(key, 1, window)
        return False


def send_verification_link(request, user):
    raw_token = user.generate_email_verification_token()
    queue_verification_email(user, _activation_url(request, user, raw_token, page='verify-email-page'))


def _check_verification_link(user, token):
    invalid = WalkInError('invalid_token', 'Lien invalide', status.HTTP_404_NOT_FOUND)
    if user is None or user.is_deleted or user.is_walk_in():
        raise invalid
    if not user.is_pending_verification():
        raise WalkInError('already_active', 'Ce compte est déjà actif')
    if not user.matches_activation_token(token):
        raise invalid
    if not user.has_valid_activation_token(token):
        raise WalkInError('expired_token', 'Lien expiré', status.HTTP_410_GONE)


def _verify(user_id, token, password):
    """Le mot de passe est redemandé : sinon, la victime d'une inscription
    faite avec son email activerait d'un clic le compte de l'attaquant."""
    with transaction.atomic():
        # Verrou : un lien ne sert qu'une fois, même cliqué deux fois.
        user = User.objects.select_for_update().filter(pk=user_id).first()
        _check_verification_link(user, token)
        # Compté après le token : sans le lien, on ne peut pas bloquer le compte d'un autre.
        attempts_key = f'verify-email-attempts:{user.pk}'
        if _over_limit(attempts_key, MAX_PASSWORD_ATTEMPTS, PASSWORD_ATTEMPTS_WINDOW):
            raise WalkInError(
                'too_many_attempts', 'Trop de tentatives. Réessayez dans 15 minutes.',
                status.HTTP_429_TOO_MANY_REQUESTS,
            )
        if not user.check_password(password):
            raise WalkInError('wrong_password', 'Mot de passe incorrect.', status.HTTP_401_UNAUTHORIZED)
        user.verify_email()
    cache.delete(attempts_key)
    return user


class VerifyEmailView(APIView):
    permission_classes = [AllowAny]
    # Un vieux JWT envoyé par l'app ne doit pas provoquer de 401 ici.
    authentication_classes = []

    def post(self, request):
        user = _verify(**_validated(VerifyEmailSerializer, request))
        return Response({
            'verified': True,
            'user_id': user.id,
            'message': 'Email vérifié. Vous pouvez maintenant vous connecter.',
        })


class ResendVerificationView(APIView):
    """Toujours la même réponse 200, que le compte existe ou non, que l'email
    soit valide ou non, et même au-delà de la limite d'envois."""
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = ResendVerificationSerializer(data=request.data)
        if serializer.is_valid():
            user = User.objects.filter(
                email__iexact=serializer.validated_data['email'],
                account_status='pending_verification', is_deleted=False,
            ).first()
            if user and not _over_limit(f'verify-email-resends:{user.pk}', MAX_RESENDS, RESENDS_WINDOW):
                send_verification_link(request, user)
        return Response({
            'message': 'Si un compte est en attente de vérification avec cet email, un nouveau lien vient d’être envoyé.',
        })


@never_cache
@require_http_methods(['GET', 'POST'])
def verify_email_page(request):
    """Page ouverte depuis le lien. L'afficher ne consomme pas le token (les
    messageries ouvrent les liens pour en faire un aperçu)."""
    token = request.GET.get('token', '')
    user_id = request.GET.get('user_id', '')
    context = {}
    status_code = 200
    try:
        user = User.objects.filter(pk=user_id).first() if user_id.isdecimal() and len(user_id) < 19 else None
        _check_verification_link(user, token)
        context = {'show_form': True}
        if request.method == 'POST':
            serializer = VerifyEmailSerializer(data={
                'user_id': user_id, 'token': token, 'password': request.POST.get('password', ''),
            })
            if not serializer.is_valid():
                raise WalkInError('invalid_data', 'Saisissez votre mot de passe.')
            _verify(**serializer.validated_data)
            context = {'verified': True}
    except WalkInError as e:
        context['error'] = e.detail['error']
        status_code = e.status_code
    response = render(request, 'verify_email.html', context, status=status_code)
    # Même raison que walk_in.activation_page : le token est dans l'URL.
    response['Referrer-Policy'] = 'same-origin'
    return response
