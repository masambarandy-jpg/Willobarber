from django.urls import path

from . import views

urlpatterns = [
    path('chat/', views.ChatView.as_view(), name='willo-chat'),
    path('photo-analysis/', views.PhotoAnalysisView.as_view(), name='willo-photo-analysis'),
    path('voice-transcribe/', views.VoiceTranscribeView.as_view(), name='willo-voice-transcribe'),
    path('conversations/', views.ConversationListView.as_view(), name='willo-conversations'),
    path('conversations/<int:pk>/', views.ConversationDetailView.as_view(), name='willo-conversation-detail'),
]
