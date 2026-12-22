"""Endpoints de l'assistant Willo (/api/willo/)."""
import logging

from django.conf import settings
from django.db.models import Count, OuterRef, Subquery
from django.shortcuts import get_object_or_404
from rest_framework import serializers, status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from core.email_verification import _over_limit
from core.models import ClientMedia, PhotoAnalysis, WilloConversation, WilloMessage
from core.permissions import IsClientRole

from .chat import WilloTooManyIterations, build_history, run_turn
from .client import WilloAPIError, WilloConfigError
from .vision import VisionError, analyze_photo, normalize_image, summary_text, upload_to_cloudinary
from .voice import MAX_AUDIO_BYTES, VoiceError, transcribe

logger = logging.getLogger(__name__)

MAX_MESSAGE_LENGTH = 2000
PREVIEW_LENGTH = 80
RATE_LIMIT_WINDOW_SECONDS = 60 * 60
VISION_RATE_LIMIT_WINDOW_SECONDS = 24 * 60 * 60
VOICE_RATE_LIMIT_WINDOW_SECONDS = 60 * 60

CONFIG_ERROR_MESSAGE = "Chatbot indisponible, contactez le salon."
OVERLOADED_MESSAGE = "Service temporairement surchargé, réessayez."
RATE_LIMIT_MESSAGE = "Vous avez envoyé beaucoup de messages. Réessayez dans un moment."
VISION_RATE_LIMIT_MESSAGE = "Vous avez atteint la limite d'analyses photo du jour. Réessayez demain."
VOICE_RATE_LIMIT_MESSAGE = "Vous avez envoyé beaucoup de messages vocaux. Réessayez plus tard."


def _error(message, code, http_status, **extra):
    return Response({'error': message, 'code': code, **extra}, status=http_status)


class ChatSerializer(serializers.Serializer):
    conversation_id = serializers.IntegerField(required=False, allow_null=True)
    message = serializers.CharField(max_length=MAX_MESSAGE_LENGTH, trim_whitespace=True)


class ChatView(APIView):
    """POST /api/willo/chat/ : un message client -> la réponse de Willo."""
    permission_classes = [IsAuthenticated, IsClientRole]

    def post(self, request):
        serializer = ChatSerializer(data=request.data)
        if not serializer.is_valid():
            errors = serializer.errors
            if 'message' in errors:
                too_long = any(e.code == 'max_length' for e in errors['message'])
                if too_long:
                    return _error(f"Message trop long ({MAX_MESSAGE_LENGTH} caractères maximum).",
                                  'message_too_long', status.HTTP_400_BAD_REQUEST)
                return _error('Message vide.', 'empty_message', status.HTTP_400_BAD_REQUEST)
            return _error('conversation_id invalide.', 'invalid_conversation_id', status.HTTP_400_BAD_REQUEST)
        data = serializer.validated_data
        user = request.user

        conversation = None
        if data.get('conversation_id') is not None:
            conversation = get_object_or_404(WilloConversation, pk=data['conversation_id'])
            if conversation.user_id != user.pk:
                logger.warning('[WILLO] user=%s a tenté la conversation %s', user.pk, conversation.pk)
                return _error('Conversation inaccessible.', 'forbidden', status.HTTP_403_FORBIDDEN)

        if _over_limit(f'willo-messages:{user.pk}', settings.WILLO_MAX_MESSAGES_PER_HOUR, RATE_LIMIT_WINDOW_SECONDS):
            logger.info('[WILLO] Limite horaire atteinte user=%s', user.pk)
            return _error(RATE_LIMIT_MESSAGE, 'rate_limited', status.HTTP_429_TOO_MANY_REQUESTS)

        if conversation is None:
            conversation = WilloConversation.objects.create(user=user)
        WilloMessage.objects.create(conversation=conversation, role='user', content=data['message'])
        conversation.save(update_fields=['updated_at'])

        try:
            turn = run_turn(user, build_history(conversation))
        except WilloTooManyIterations as exc:
            return _error(exc.user_message, exc.code, status.HTTP_503_SERVICE_UNAVAILABLE,
                          conversation_id=conversation.pk, actions=exc.actions)
        except WilloConfigError as exc:
            logger.error('[WILLO] Configuration : %s (%s)', exc, exc.code)
            return _error(CONFIG_ERROR_MESSAGE, exc.code, status.HTTP_503_SERVICE_UNAVAILABLE,
                          conversation_id=conversation.pk)
        except WilloAPIError as exc:
            if exc.retryable:
                return _error(OVERLOADED_MESSAGE, exc.code, status.HTTP_503_SERVICE_UNAVAILABLE,
                              conversation_id=conversation.pk)
            return _error(exc.user_message, exc.code, status.HTTP_400_BAD_REQUEST, conversation_id=conversation.pk)

        WilloMessage.objects.create(
            conversation=conversation, role='assistant', content=turn.reply,
            tool_calls=turn.tool_calls, tool_results=turn.tool_results, actions=turn.actions,
        )
        conversation.save(update_fields=['updated_at'])
        # tts_provider expose au mobile le moteur de voix côté serveur : 'native'
        # (expo-speech) aujourd'hui, 'openai' (TTS OpenAI) à l'avenir — bascule
        # sans redeploy mobile.
        return Response({
            'conversation_id': conversation.pk,
            'reply': turn.reply,
            'actions': turn.actions,
            'tts_provider': getattr(settings, 'WILLO_TTS_PROVIDER', 'native'),
        })


def _serialize_assistant_message(message):
    return {
        'id': message.pk,
        'role': message.role,
        'content': message.content,
        'actions': message.actions,
        'created_at': message.created_at,
    }


class PhotoAnalysisView(APIView):
    """POST /api/willo/photo-analysis/ : analyse morphologique d'une photo client.

    Reçoit `image` (multipart) + éventuellement `conversation_id`. Resize, upload
    Cloudinary, appelle Claude Vision, crée une `ClientMedia` (partage barbier)
    et un `WilloMessage` d'action `photo_analysis_result` si une conversation
    est fournie.
    """
    permission_classes = [IsAuthenticated, IsClientRole]

    def post(self, request):
        user = request.user
        uploaded = request.FILES.get('image')
        if uploaded is None:
            return _error('Photo manquante.', 'missing_image', status.HTTP_400_BAD_REQUEST)
        content_type = (uploaded.content_type or '').lower()
        if not content_type.startswith('image/'):
            return _error('Fichier non reconnu comme image.', 'invalid_image',
                          status.HTTP_400_BAD_REQUEST)

        conversation = None
        conv_id = request.data.get('conversation_id')
        if conv_id not in (None, '', 'null'):
            try:
                conv_id = int(conv_id)
            except (TypeError, ValueError):
                return _error('conversation_id invalide.', 'invalid_conversation_id',
                              status.HTTP_400_BAD_REQUEST)
            conversation = get_object_or_404(WilloConversation, pk=conv_id)
            if conversation.user_id != user.pk:
                return _error('Conversation inaccessible.', 'forbidden', status.HTTP_403_FORBIDDEN)

        limit = getattr(settings, 'WILLO_MAX_ANALYSES_PER_USER_PER_DAY', 3)
        if _over_limit(f'willo-vision:{user.pk}', limit, VISION_RATE_LIMIT_WINDOW_SECONDS):
            logger.info('[WILLO VISION] Limite quotidienne atteinte user=%s', user.pk)
            return _error(VISION_RATE_LIMIT_MESSAGE, 'rate_limited',
                          status.HTTP_429_TOO_MANY_REQUESTS)

        try:
            jpeg_bytes = normalize_image(uploaded.read())
        except VisionError as exc:
            return _error(exc.user_message, exc.code, exc.http_status)

        try:
            cloudinary_url, cloudinary_public_id = upload_to_cloudinary(jpeg_bytes)
        except VisionError as exc:
            return _error(exc.user_message, exc.code, exc.http_status)

        try:
            result = analyze_photo(jpeg_bytes)
        except VisionError as exc:
            return _error(exc.user_message, exc.code, exc.http_status)
        except WilloConfigError as exc:
            logger.error('[WILLO VISION] Config : %s (%s)', exc, exc.code)
            return _error(CONFIG_ERROR_MESSAGE, exc.code, status.HTTP_503_SERVICE_UNAVAILABLE)
        except WilloAPIError as exc:
            if exc.retryable:
                return _error(OVERLOADED_MESSAGE, exc.code, status.HTTP_503_SERVICE_UNAVAILABLE)
            return _error(exc.user_message, exc.code, status.HTTP_400_BAD_REQUEST)

        # ClientMedia partagée avec le coiffeur (reservation=None pour l'instant,
        # liée dans execute_create_pending_reservation si une résa suit).
        media = ClientMedia.objects.create(
            client=user,
            media_type='photo',
            cloudinary_url=cloudinary_url,
            cloudinary_public_id=cloudinary_public_id,
            caption='Analyse Willo',
            shared_with_client=True,
        )
        analysis = PhotoAnalysis.objects.create(
            user=user,
            conversation=conversation,
            media=media,
            cloudinary_url=cloudinary_url,
            cloudinary_public_id=cloudinary_public_id,
            result=result,
        )

        action = {
            'type': 'photo_analysis_result',
            'analysis_id': analysis.pk,
            'photo_url': cloudinary_url,
            'result': result,
        }
        response_payload = {
            'analysis_id': analysis.pk,
            'photo_url': cloudinary_url,
            'result': result,
        }
        if conversation is not None:
            message = WilloMessage.objects.create(
                conversation=conversation,
                role='assistant',
                content=summary_text(result),
                actions=[action],
            )
            conversation.save(update_fields=['updated_at'])
            response_payload['conversation_id'] = conversation.pk
            response_payload['message'] = _serialize_assistant_message(message)
        return Response(response_payload, status=status.HTTP_201_CREATED)


class ConversationListView(APIView):
    """GET /api/willo/conversations/ : conversations du client, la plus récente d'abord."""
    permission_classes = [IsAuthenticated, IsClientRole]

    def get(self, request):
        first_user_message = (
            WilloMessage.objects.filter(conversation=OuterRef('pk'), role='user')
            .order_by('created_at', 'id').values('content')[:1]
        )
        conversations = (
            WilloConversation.objects.filter(user=request.user)
            .annotate(message_count=Count('messages'), first_message=Subquery(first_user_message))
            .order_by('-updated_at', '-id')
        )
        return Response([
            {
                'id': c.pk,
                'updated_at': c.updated_at,
                'first_message': (c.first_message or '')[:PREVIEW_LENGTH],
                'message_count': c.message_count,
            }
            for c in conversations
        ])


class VoiceTranscribeView(APIView):
    """POST /api/willo/voice-transcribe/ : audio multipart -> texte transcrit.

    Reçoit `audio` (multipart, m4a/webm/mp3...). Le mobile envoie ensuite le
    texte sur /api/willo/chat/ comme un message normal, avec un drapeau local
    `was_voice:true` pour déclencher la lecture TTS de la réponse.
    """
    permission_classes = [IsAuthenticated, IsClientRole]

    def post(self, request):
        user = request.user
        uploaded = request.FILES.get('audio')
        if uploaded is None:
            return _error('Audio manquant.', 'missing_audio', status.HTTP_400_BAD_REQUEST)
        # Budget sanity check avant de lire tout le fichier en mémoire : le
        # mobile limite la durée mais rien n'empêche un payload forgé plus gros.
        if uploaded.size is not None and uploaded.size > MAX_AUDIO_BYTES:
            return _error(
                'Message vocal trop long (60 s maximum).',
                'audio_too_large', status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            )

        limit = getattr(settings, 'WILLO_MAX_VOICE_MESSAGES_PER_HOUR', 30)
        if _over_limit(f'willo-voice:{user.pk}', limit, VOICE_RATE_LIMIT_WINDOW_SECONDS):
            logger.info('[WILLO VOICE] Limite horaire atteinte user=%s', user.pk)
            return _error(VOICE_RATE_LIMIT_MESSAGE, 'rate_limited', status.HTTP_429_TOO_MANY_REQUESTS)

        try:
            text = transcribe(
                uploaded.read(),
                filename=uploaded.name or 'voice.m4a',
                content_type=uploaded.content_type or '',
            )
        except VoiceError as exc:
            return _error(exc.user_message, exc.code, exc.http_status)
        except WilloConfigError as exc:
            logger.error('[WILLO VOICE] Config : %s (%s)', exc, exc.code)
            return _error(CONFIG_ERROR_MESSAGE, exc.code, status.HTTP_503_SERVICE_UNAVAILABLE)
        except WilloAPIError as exc:
            if exc.retryable:
                return _error(OVERLOADED_MESSAGE, exc.code, status.HTTP_503_SERVICE_UNAVAILABLE)
            return _error(exc.user_message, exc.code, status.HTTP_400_BAD_REQUEST)

        return Response({'text': text})


class ConversationDetailView(APIView):
    """GET /api/willo/conversations/<id>/ : tous les messages, dans l'ordre."""
    permission_classes = [IsAuthenticated, IsClientRole]

    def get(self, request, pk):
        conversation = get_object_or_404(WilloConversation, pk=pk)
        if conversation.user_id != request.user.pk:
            return _error('Conversation inaccessible.', 'forbidden', status.HTTP_403_FORBIDDEN)
        messages = conversation.messages.order_by('created_at', 'id')
        return Response({
            'id': conversation.pk,
            'created_at': conversation.created_at,
            'updated_at': conversation.updated_at,
            'messages': [
                {
                    'id': m.pk,
                    'role': m.role,
                    'content': m.content,
                    'actions': m.actions,
                    'created_at': m.created_at,
                }
                for m in messages
            ],
        })
