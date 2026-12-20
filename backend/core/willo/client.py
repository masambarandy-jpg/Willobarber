"""Appels à l'API Anthropic pour Willo.

Le client SDK est créé à la première utilisation (aucun accès réseau ni lecture
de clé à l'import). Toute erreur du SDK ressort en WilloConfigError (problème
de configuration serveur) ou WilloAPIError (échec ponctuel de l'appel), chacune
avec un message prêt à renvoyer au client mobile.
"""
import logging

import anthropic
from django.conf import settings

logger = logging.getLogger(__name__)

# Une réponse Willo fait 1 à 3 phrases : 30 s couvre largement un tour, et
# l'app mobile n'attend pas plusieurs minutes.
REQUEST_TIMEOUT_SECONDS = 30.0
# Le SDK réessaie lui-même (backoff, en-tête retry-after) les 429, 5xx et
# coupures réseau : 1 nouvel essai suffit pour une requête interactive.
MAX_RETRIES = 1
MAX_TOKENS = 2048

UNAVAILABLE_MESSAGE = "Willo est momentanément indisponible. Réessayez dans quelques instants."


class WilloError(Exception):
    """Base des erreurs Willo. user_message est destiné au client."""
    code = 'willo_error'
    user_message = UNAVAILABLE_MESSAGE

    def __init__(self, detail='', *, code=None, user_message=None):
        super().__init__(detail or self.user_message)
        if code:
            self.code = code
        if user_message:
            self.user_message = user_message


class WilloConfigError(WilloError):
    """Configuration serveur absente ou refusée (clé API manquante ou invalide)."""
    code = 'config_error'


class WilloAPIError(WilloError):
    """L'appel à l'API a échoué (quota, délai, réseau, erreur serveur)."""
    code = 'api_error'

    def __init__(self, detail='', *, code=None, user_message=None, retryable=True, status_code=None):
        super().__init__(detail, code=code, user_message=user_message)
        self.retryable = retryable
        self.status_code = status_code


_client = None
_client_key = None


def get_client():
    """Client SDK partagé, recréé si la clé change (tests, rotation)."""
    global _client, _client_key
    api_key = getattr(settings, 'ANTHROPIC_API_KEY', None)
    if not api_key:
        raise WilloConfigError('ANTHROPIC_API_KEY absente des settings.')
    if _client is None or _client_key != api_key:
        _client = anthropic.Anthropic(api_key=api_key, timeout=REQUEST_TIMEOUT_SECONDS, max_retries=MAX_RETRIES)
        _client_key = api_key
    return _client


def call_willo(messages, tools, system_prompt):
    """Un appel à l'API Messages. Renvoie l'objet Message brut du SDK
    (content, stop_reason, usage...) ; la boucle d'outils est gérée par l'appelant.

    system_prompt : str, ou liste de blocs texte (cf. system_prompt.build_system).
    """
    client = get_client()
    try:
        return client.messages.create(
            model=settings.WILLO_MODEL,
            max_tokens=MAX_TOKENS,
            system=system_prompt,
            messages=messages,
            tools=tools,
        )
    # Du plus précis au plus général : APITimeoutError hérite d'APIConnectionError,
    # et toutes les erreurs HTTP d'APIStatusError.
    except anthropic.AuthenticationError as exc:
        logger.error('Willo : clé API refusée par Anthropic (%s)', exc)
        raise WilloConfigError('Clé API Anthropic refusée.', code='invalid_api_key') from exc
    except anthropic.PermissionDeniedError as exc:
        logger.error('Willo : accès refusé par Anthropic (%s)', exc)
        raise WilloConfigError("Clé API sans accès à ce modèle.", code='permission_denied') from exc
    except anthropic.RateLimitError as exc:
        logger.warning('Willo : quota Anthropic atteint (%s)', exc)
        raise WilloAPIError(
            'Quota API Anthropic atteint.', code='rate_limited', status_code=429,
            user_message="Willo reçoit beaucoup de demandes. Réessayez dans une minute.",
        ) from exc
    except anthropic.BadRequestError as exc:
        # Requête mal formée (historique, schéma d'outil...) : bug de notre côté, réessayer n'y change rien.
        logger.error('Willo : requête refusée par Anthropic (%s)', exc)
        raise WilloAPIError(
            f'Requête invalide : {exc.message}', code='bad_request', retryable=False, status_code=400,
        ) from exc
    except anthropic.APIStatusError as exc:
        logger.error('Willo : erreur API Anthropic %s (%s)', exc.status_code, exc)
        code = 'overloaded' if exc.status_code == 529 else 'api_error'
        raise WilloAPIError(f'Erreur API {exc.status_code}.', code=code, status_code=exc.status_code) from exc
    except anthropic.APITimeoutError as exc:
        logger.warning('Willo : délai dépassé (%s s)', REQUEST_TIMEOUT_SECONDS)
        raise WilloAPIError('Délai de réponse dépassé.', code='timeout') from exc
    except anthropic.APIConnectionError as exc:
        logger.warning('Willo : API Anthropic injoignable (%s)', exc)
        raise WilloAPIError('API Anthropic injoignable.', code='network') from exc
