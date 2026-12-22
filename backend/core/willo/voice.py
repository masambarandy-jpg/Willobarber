"""Transcription audio pour les messages vocaux Willo (Whisper via OpenAI).

Isolé du client Anthropic : la clé OpenAI ne sert qu'à Whisper, et les erreurs
sont remappées en VoiceError / WilloConfigError / WilloAPIError — mêmes classes
que le reste du chatbot pour que la vue puisse les traiter uniformément.
"""
import io
import logging

from django.conf import settings

from .client import WilloAPIError, WilloConfigError

logger = logging.getLogger(__name__)

# Envoyé avec le fichier à l'API : OpenAI accepte m4a/mp3/wav/webm/mp4/mpga/ogg
# (cf. https://platform.openai.com/docs/guides/speech-to-text). Expo Audio
# enregistre en m4a sur iOS/Android, webm en Expo Web.
ALLOWED_CONTENT_TYPES = (
    'audio/m4a', 'audio/mp4', 'audio/x-m4a',
    'audio/mpeg', 'audio/mp3', 'audio/mpga',
    'audio/wav', 'audio/wave', 'audio/x-wav',
    'audio/webm', 'audio/ogg',
)
# Rejet côté serveur : garde-fou si le client dépasse les limites UX (60 s).
MAX_AUDIO_BYTES = 5 * 1024 * 1024
REQUEST_TIMEOUT_SECONDS = 30.0
MODEL = 'whisper-1'


class VoiceError(Exception):
    """Erreur métier remontée telle quelle au client mobile."""

    def __init__(self, code, user_message, http_status=400):
        super().__init__(user_message)
        self.code = code
        self.user_message = user_message
        self.http_status = http_status


_client = None
_client_key = None


def _get_openai_client():
    """Client SDK partagé ; recréé si la clé change (tests, rotation)."""
    global _client, _client_key
    api_key = getattr(settings, 'OPENAI_API_KEY', None)
    if not api_key:
        raise WilloConfigError('OPENAI_API_KEY absente des settings.', code='missing_openai_key')
    if _client is None or _client_key != api_key:
        # Import tardif : le SDK n'est chargé que si la transcription est utilisée
        # (démarrage de Django inchangé pour les déploiements sans vocal).
        import openai
        _client = openai.OpenAI(api_key=api_key, timeout=REQUEST_TIMEOUT_SECONDS)
        _client_key = api_key
    return _client


def transcribe(audio_bytes, filename, content_type, language='fr'):
    """Renvoie le texte transcrit. Lève VoiceError / WilloConfigError / WilloAPIError.

    filename sert à OpenAI pour détecter le conteneur ; content_type est
    uniquement vérifié ici.
    """
    if not audio_bytes:
        raise VoiceError('empty_audio', 'Message vocal vide.')
    if len(audio_bytes) > MAX_AUDIO_BYTES:
        raise VoiceError(
            'audio_too_large',
            'Message vocal trop long (60 s maximum).',
            http_status=413,
        )
    if content_type and content_type.lower() not in ALLOWED_CONTENT_TYPES:
        raise VoiceError(
            'invalid_audio_type',
            'Format audio non reconnu.',
        )

    client = _get_openai_client()
    # Import tardif : évite une dépendance dure à openai au chargement du module.
    import openai
    file_tuple = (filename or 'voice.m4a', io.BytesIO(audio_bytes), content_type or 'audio/m4a')
    try:
        response = client.audio.transcriptions.create(
            model=MODEL,
            file=file_tuple,
            language=language,
            response_format='text',
        )
    except openai.AuthenticationError as exc:
        logger.error('Willo voice : clé OpenAI refusée (%s)', exc)
        raise WilloConfigError('Clé OpenAI refusée.', code='invalid_openai_key') from exc
    except openai.PermissionDeniedError as exc:
        logger.error('Willo voice : accès OpenAI refusé (%s)', exc)
        raise WilloConfigError('Accès Whisper refusé.', code='openai_permission_denied') from exc
    except openai.RateLimitError as exc:
        logger.warning('Willo voice : quota OpenAI atteint (%s)', exc)
        raise WilloAPIError(
            'Quota Whisper atteint.', code='voice_rate_limited', status_code=429,
            user_message="Trop de messages vocaux reçus. Réessayez dans une minute.",
        ) from exc
    except openai.BadRequestError as exc:
        # Audio illisible côté Whisper : nouveau envoi ne changera rien.
        logger.warning('Willo voice : audio refusé par Whisper (%s)', exc)
        raise WilloAPIError(
            'Audio refusé par Whisper.', code='voice_bad_audio', retryable=False, status_code=400,
            user_message="Message vocal illisible. Réenregistrez-le.",
        ) from exc
    except openai.APITimeoutError as exc:
        logger.warning('Willo voice : délai dépassé (%s s)', REQUEST_TIMEOUT_SECONDS)
        raise WilloAPIError('Délai Whisper dépassé.', code='voice_timeout') from exc
    except openai.APIConnectionError as exc:
        logger.warning('Willo voice : OpenAI injoignable (%s)', exc)
        raise WilloAPIError('API OpenAI injoignable.', code='voice_network') from exc
    except openai.APIStatusError as exc:
        logger.error('Willo voice : erreur OpenAI %s (%s)', exc.status_code, exc)
        raise WilloAPIError(
            f'Erreur Whisper {exc.status_code}.', code='voice_api_error', status_code=exc.status_code,
        ) from exc

    text = response if isinstance(response, str) else getattr(response, 'text', '')
    cleaned = (text or '').strip()
    if not cleaned:
        raise VoiceError('empty_transcription', "Je n'ai pas compris, réessayez.")
    return cleaned
