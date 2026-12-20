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
from core.models import WilloConversation, WilloMessage
from core.permissions import IsClientRole

from .chat import WilloTooManyIterations, build_history, run_turn
from .client import WilloAPIError, WilloConfigError

logger = logging.getLogger(__name__)

MAX_MESSAGE_LENGTH = 2000
PREVIEW_LENGTH = 80
RATE_LIMIT_WINDOW_SECONDS = 60 * 60

CONFIG_ERROR_MESSAGE = "Chatbot indisponible, contactez le salon."
OVERLOADED_MESSAGE = "Service temporairement surchargé, réessayez."
RATE_LIMIT_MESSAGE = "Vous avez envoyé beaucoup de messages. Réessayez dans un moment."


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
            tool_calls=turn.tool_calls, tool_results=turn.tool_results,
        )
        conversation.save(update_fields=['updated_at'])
        return Response({'conversation_id': conversation.pk, 'reply': turn.reply, 'actions': turn.actions})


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
                {'role': m.role, 'content': m.content, 'created_at': m.created_at} for m in messages
            ],
        })
