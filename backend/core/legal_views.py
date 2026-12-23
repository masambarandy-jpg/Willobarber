"""Endpoints RGPD : lecture des politiques versionnées + enregistrement du consentement.

Les textes sont servis depuis backend/core/legal/{privacy,cgu}_{version}_{lang}.md,
avec substitution des placeholders {{SALON_BCE}} et {{SALON_VAT_NUMBER}}
depuis settings. L'acceptation est tracée dans `UserConsent` (append-only).
"""
from pathlib import Path

from django.conf import settings
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import UserConsent


LEGAL_DIR = Path(__file__).resolve().parent / 'legal'
SUPPORTED_LANGS = {'fr', 'nl', 'en'}


def _client_ip(request):
    """IP du client en respectant X-Forwarded-For (Railway place son proxy devant)."""
    xff = request.META.get('HTTP_X_FORWARDED_FOR', '')
    if xff:
        return xff.split(',')[0].strip()
    return request.META.get('REMOTE_ADDR') or None


def _load_document(kind: str, lang: str, version: str) -> str | None:
    """Lit le markdown versionné et substitue les placeholders. None si absent."""
    path = LEGAL_DIR / f'{kind}_{version}_{lang}.md'
    if not path.exists():
        return None
    text = path.read_text(encoding='utf-8')
    return (
        text
        .replace('{{SALON_BCE}}', settings.SALON_BCE or '—')
        .replace('{{SALON_VAT_NUMBER}}', settings.SALON_VAT_NUMBER or '—')
    )


def _serve(request, kind: str, version_setting: str):
    lang = (request.query_params.get('lang') or 'fr').lower()
    if lang not in SUPPORTED_LANGS:
        lang = 'fr'
    version = getattr(settings, version_setting)
    body = _load_document(kind, lang, version)
    if body is None:
        # Fallback FR si la langue demandée n'a pas (encore) été traduite.
        body = _load_document(kind, 'fr', version)
        lang = 'fr' if body is not None else lang
    if body is None:
        return Response({'detail': 'Document introuvable.'}, status=status.HTTP_404_NOT_FOUND)
    return Response({'version': version, 'lang': lang, 'kind': kind, 'markdown': body})


@api_view(['GET'])
@permission_classes([AllowAny])
def privacy_document(request):
    return _serve(request, 'privacy', 'LEGAL_PRIVACY_VERSION')


@api_view(['GET'])
@permission_classes([AllowAny])
def cgu_document(request):
    return _serve(request, 'cgu', 'LEGAL_CGU_VERSION')


class UserConsentView(APIView):
    """`POST /api/auth/consent/` : enregistre une acceptation RGPD explicite.

    Append-only : chaque appel crée une nouvelle ligne. Les versions sont
    toujours celles courantes du serveur (dette V1, cf. CLAUDE.md).
    """
    permission_classes = [IsAuthenticated]

    def post(self, request):
        consent = UserConsent.objects.create(
            user=request.user,
            version_privacy=settings.LEGAL_PRIVACY_VERSION,
            version_cgu=settings.LEGAL_CGU_VERSION,
            ip_address=_client_ip(request),
            user_agent=(request.META.get('HTTP_USER_AGENT') or '')[:512],
        )
        return Response(
            {
                'id': consent.id,
                'version_privacy': consent.version_privacy,
                'version_cgu': consent.version_cgu,
                'consented_at': consent.consented_at.isoformat(),
            },
            status=status.HTTP_201_CREATED,
        )
