"""Analyse morphologique photo via Claude Vision + Cloudinary.

Flow : image uploadée -> resize Pillow (max 1024px, JPEG) -> upload Cloudinary
pour archive + partage barbier -> appel Vision avec image en base64 et catalogue
de services -> parsing JSON strict (avec retry une fois sur JSON invalide) ->
recommandations filtrées sur les services qui existent réellement.
"""
import base64
import io
import json
import logging

import anthropic
import cloudinary.uploader
from django.conf import settings
from PIL import Image

from core.models import Service

from .client import WilloAPIError, WilloConfigError, get_client
from .vision_prompt import RETRY_INSTRUCTION, VISION_SYSTEM_PROMPT, build_vision_messages

logger = logging.getLogger(__name__)

MAX_DIMENSION = 1024
JPEG_QUALITY = 85
VISION_MAX_TOKENS = 1024
MAX_RECOMMENDATIONS = 4

FACE_SHAPES = {'ovale', 'rond', 'carré', 'rectangle', 'triangle', 'cœur', 'diamant'}
HAIR_TYPES = {'raides', 'ondulés', 'bouclés', 'crépus', 'rasés', 'clairsemés'}
DENSITIES = {'fine', 'moyenne', 'épaisse'}


class VisionError(Exception):
    """Erreur attendue (image invalide, Cloudinary KO, Claude refuse l'analyse)."""
    def __init__(self, code, message, http_status=400):
        super().__init__(message)
        self.code = code
        self.user_message = message
        self.http_status = http_status


def normalize_image(raw_bytes):
    """Lit les octets uploadés, redimensionne à MAX_DIMENSION, renvoie des octets JPEG.

    Raises VisionError si l'image est illisible.
    """
    max_bytes = settings.WILLO_MAX_IMAGE_BYTES
    if len(raw_bytes) > max_bytes:
        raise VisionError(
            'image_too_large',
            f"Image trop volumineuse (max {max_bytes // (1024 * 1024)} Mo).",
            http_status=413,
        )
    try:
        img = Image.open(io.BytesIO(raw_bytes))
        img.load()
    except Exception as exc:
        logger.warning('[WILLO VISION] Image illisible : %s', exc)
        raise VisionError('invalid_image', "Image illisible, essayez une autre photo.")

    if img.mode not in ('RGB', 'L'):
        img = img.convert('RGB')
    img.thumbnail((MAX_DIMENSION, MAX_DIMENSION), Image.LANCZOS)
    buffer = io.BytesIO()
    img.save(buffer, format='JPEG', quality=JPEG_QUALITY, optimize=True)
    return buffer.getvalue()


def upload_to_cloudinary(jpeg_bytes):
    """Upload l'image resizée dans Cloudinary (dossier dédié analyse Willo)."""
    try:
        result = cloudinary.uploader.upload(
            jpeg_bytes,
            resource_type='image',
            folder='willobarber/willo_vision',
        )
    except Exception as exc:
        logger.error('[WILLO VISION] Upload Cloudinary KO : %s', exc)
        raise VisionError(
            'cloudinary_error',
            "Impossible d'enregistrer la photo, réessayez.",
            http_status=502,
        )
    return result.get('secure_url'), result.get('public_id')


def _extract_text(response):
    return ''.join(b.text for b in response.content if b.type == 'text' and b.text).strip()


def _parse_json(text):
    """Essaie json.loads ; en fallback cherche le 1er objet { ... } dans le texte."""
    try:
        return json.loads(text)
    except (ValueError, TypeError):
        pass
    start = text.find('{')
    end = text.rfind('}')
    if start != -1 and end > start:
        try:
            return json.loads(text[start:end + 1])
        except ValueError:
            return None
    return None


def _validate_payload(payload, service_index):
    """Normalise la réponse de Claude. Renvoie le dict final ou None si invalide."""
    if not isinstance(payload, dict):
        return None
    if payload.get('error') == 'unusable_photo':
        raise VisionError(
            'unusable_photo',
            "La photo ne permet pas d'analyse. Prenez-la de face, en lumière naturelle.",
        )
    face = str(payload.get('face_shape') or '').strip().lower()
    hair = str(payload.get('hair_type') or '').strip().lower()
    density = str(payload.get('density') or '').strip().lower()
    if face not in FACE_SHAPES or hair not in HAIR_TYPES or density not in DENSITIES:
        return None
    raw_recs = payload.get('recommendations') or []
    if not isinstance(raw_recs, list):
        return None
    recommendations = []
    for entry in raw_recs:
        if not isinstance(entry, dict):
            continue
        try:
            service_id = int(entry.get('service_id'))
        except (TypeError, ValueError):
            continue
        service = service_index.get(service_id)
        if service is None:
            continue
        justification = str(entry.get('justification') or '').strip()
        if not justification:
            continue
        recommendations.append({
            'service_id': service_id,
            'service_name': service.name,
            'justification': justification[:200],
        })
        if len(recommendations) >= MAX_RECOMMENDATIONS:
            break
    if len(recommendations) < 3:
        return None
    return {
        'face_shape': face,
        'hair_type': hair,
        'density': density,
        'recommendations': recommendations,
    }


def _call_vision(messages):
    client = get_client()
    model = getattr(settings, 'WILLO_VISION_MODEL', settings.WILLO_MODEL)
    try:
        return client.messages.create(
            model=model,
            max_tokens=VISION_MAX_TOKENS,
            system=VISION_SYSTEM_PROMPT,
            messages=messages,
        )
    except anthropic.AuthenticationError as exc:
        raise WilloConfigError('Clé API Anthropic refusée.', code='invalid_api_key') from exc
    except anthropic.PermissionDeniedError as exc:
        raise WilloConfigError("Clé API sans accès à ce modèle.", code='permission_denied') from exc
    except anthropic.RateLimitError as exc:
        raise WilloAPIError('Quota API Anthropic atteint.', code='rate_limited', status_code=429) from exc
    except anthropic.BadRequestError as exc:
        logger.error('[WILLO VISION] BadRequest Anthropic : %s', exc)
        raise WilloAPIError(f'Requête invalide : {exc.message}', code='bad_request', retryable=False) from exc
    except anthropic.APIStatusError as exc:
        code = 'overloaded' if exc.status_code == 529 else 'api_error'
        raise WilloAPIError(f'Erreur API {exc.status_code}.', code=code, status_code=exc.status_code) from exc
    except anthropic.APITimeoutError as exc:
        raise WilloAPIError('Délai dépassé.', code='timeout') from exc
    except anthropic.APIConnectionError as exc:
        raise WilloAPIError('API Anthropic injoignable.', code='network') from exc


def analyze_photo(jpeg_bytes):
    """Appelle Claude Vision avec la photo + le catalogue de services.

    Un retry avec prompt renforcé si le premier JSON n'est pas parsable.
    Lève VisionError (image inexploitable, pas de recommandations valides),
    WilloConfigError / WilloAPIError en cas de problème SDK.
    """
    services = list(Service.objects.order_by('price', 'name'))
    if not services:
        raise VisionError('no_services', "Aucun service disponible pour l'analyse.", http_status=503)
    service_index = {s.pk: s for s in services}
    image_b64 = base64.b64encode(jpeg_bytes).decode('ascii')
    messages = build_vision_messages('image/jpeg', image_b64, services)

    response = _call_vision(messages)
    text = _extract_text(response)
    parsed = _parse_json(text)
    result = _validate_payload(parsed, service_index) if parsed is not None else None

    if result is None:
        logger.info('[WILLO VISION] JSON invalide, retry : %r', text[:200])
        retry_messages = messages + [
            {'role': 'assistant', 'content': text or ' '},
            {'role': 'user', 'content': RETRY_INSTRUCTION},
        ]
        response = _call_vision(retry_messages)
        text = _extract_text(response)
        parsed = _parse_json(text)
        result = _validate_payload(parsed, service_index) if parsed is not None else None

    if result is None:
        raise VisionError('invalid_analysis', "Analyse indisponible, réessayez avec une autre photo.")
    return result


def summary_text(result):
    """Résumé court de l'analyse pour le content de WilloMessage (vu par Claude aux tours suivants)."""
    recos = ', '.join(r['service_name'] for r in result['recommendations'])
    return (
        f"Analyse photo : visage {result['face_shape']}, cheveux {result['hair_type']} "
        f"({result['density']}). Suggestions : {recos}."
    )
