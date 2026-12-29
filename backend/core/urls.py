from django.urls import path, include
from rest_framework.routers import DefaultRouter
from rest_framework_simplejwt.views import TokenRefreshView
from . import checkin as checkin_module
from . import dashboard_today
from . import email_verification, fidelity_views, legal_views, sse, views, walk_in
from .service_variants_views import ServiceVariantViewSet
from .views import (
    BarbershopViewSet, BarberViewSet, ServiceViewSet, ReservationViewSet, ClosedPeriodViewSet,
    BarberLeaveViewSet, NotificationViewSet, ClientNotificationViewSet,
)

router = DefaultRouter()
router.register(r'barbershops', BarbershopViewSet)
router.register(r'barbers', BarberViewSet)
router.register(r'services', ServiceViewSet)
router.register(r'service-variants', ServiceVariantViewSet, basename='service-variant')
router.register(r'reservations', ReservationViewSet)
router.register(r'closed-periods', ClosedPeriodViewSet)
router.register(r'barber-leaves', BarberLeaveViewSet)
router.register(r'notifications', NotificationViewSet)
router.register(r'client-notifications', ClientNotificationViewSet, basename='client-notification')

urlpatterns = [
    path('export/pdf/', views.export_reservations_pdf, name='export-pdf'),
    path('export/excel/', views.export_reservations_excel, name='export-excel'),
    path('reservations/<int:pk>/acompte-invoice/', views.generate_invoice, name='invoice'),
    path('reservations/<int:pk>/qr/', views.reservation_qr_code, name='reservation-qr'),
    path('reservations/<int:pk>/hide/', views.hide_reservation, name='reservation-hide'),
    path('reservations/<int:pk>/cancel/', views.CancelReservationView.as_view(), name='reservation-cancel'),
    path('reservations/<int:pk>/cancel-by-barber/', views.CancelReservationByBarberView.as_view(), name='reservation-cancel-by-barber'),
    path('reservations/<int:pk>/delay/', views.DelayReservationView.as_view(), name='reservation-delay'),
    path('checkin/<uuid:qr_code>/', views.checkin_reservation, name='checkin'),
    # Check-in QR entrée du salon (geoloc-based, cf. core/checkin.py).
    path('checkin/', checkin_module.CheckinView.as_view(), name='salon-checkin'),
    # Dashboard « Clients du jour » et transitions de lifecycle (cf.
    # core/dashboard_today.py).
    path('dashboard/clients-du-jour/', dashboard_today.clients_du_jour, name='dashboard-clients-du-jour'),
    path('reservations/<int:pk>/start/', dashboard_today.StartReservationView.as_view(), name='reservation-start'),
    path('reservations/<int:pk>/complete/', dashboard_today.CompleteReservationView.as_view(), name='reservation-complete'),
    path('slots/available/', views.available_slots, name='available-slots'),
    path('reservations/nearest-slots/', views.nearest_slots, name='reservations-nearest-slots'),
    path('opening-hours/', views.opening_hours, name='opening-hours'),
    # Avant le router : sinon 'availability' serait pris pour un pk de /barbers/<pk>/.
    path('barbers/availability/', views.barbers_week_availability, name='barbers-week-availability'),
    path('waitlist/', views.waitlist_create, name='waitlist-create'),
    path('waitlist/mine/', views.waitlist_mine, name='waitlist-mine'),
    path('waitlist/for-slot/', views.waitlist_for_slot, name='waitlist-for-slot'),
    path('waitlist/<int:pk>/accept-offer/', views.waitlist_accept_offer, name='waitlist-accept-offer'),
    path('waitlist/<int:pk>/decline-offer/', views.waitlist_decline_offer, name='waitlist-decline-offer'),
    path('waitlist/<int:pk>/', views.waitlist_delete, name='waitlist-delete'),
    # Avant le router : sinon 'quick-create' serait pris pour un pk de /reservations/<pk>/.
    path('reservations/quick-create/', walk_in.QuickReservationView.as_view(), name='reservation-quick-create'),
    path('', include(router.urls)),
    path('auth/register/', views.RegisterView.as_view(), name='register'),
    # RGPD : lecture des textes légaux versionnés + enregistrement du
    # consentement post-register (cf. core/legal_views.py).
    path('legal/privacy/', legal_views.privacy_document, name='legal-privacy'),
    path('legal/cgu/', legal_views.cgu_document, name='legal-cgu'),
    path('auth/consent/', legal_views.UserConsentView.as_view(), name='auth-consent'),
    path('auth/login/', views.LoginView.as_view(), name='login'),
    path('auth/logout/', views.LogoutView.as_view(), name='logout'),
    path('auth/me/', views.MeView.as_view(), name='me'),
    path('auth/me/photo/', views.upload_profile_picture, name='me-photo'),
    path('auth/me/payment-methods/', views.my_payment_methods, name='me-payment-methods'),
    path('auth/me/payment-methods/<str:pm_id>/', views.delete_my_payment_method, name='me-payment-method-delete'),
    path('auth/change-password/', views.ChangePasswordView.as_view(), name='change-password'),
    path('auth/delete-account/', views.DeleteAccountView.as_view(), name='delete-account'),
    path('auth/password-reset/', views.PasswordResetRequestView.as_view(), name='password-reset'),
    path('auth/password-reset/confirm/', views.PasswordResetConfirmView.as_view(), name='password-reset-confirm'),
    path(
        'auth/password-reset/confirm-page/<uidb64>/<token>/',
        views.password_reset_confirm_page,
        name='password-reset-confirm-page',
    ),
    path('auth/activate/', walk_in.ActivateAccountView.as_view(), name='activate-account'),
    path('auth/activate/page/', walk_in.activation_page, name='activation-page'),
    path('auth/verify-email/', email_verification.VerifyEmailView.as_view(), name='verify-email'),
    path('auth/verify-email/page/', email_verification.verify_email_page, name='verify-email-page'),
    path('auth/resend-verification/', email_verification.ResendVerificationView.as_view(), name='resend-verification'),
    path('auth/oauth-login/', views.OAuthLoginView.as_view(), name='oauth-login'),
    path('auth/token/refresh/', TokenRefreshView.as_view(), name='token_refresh'),
    path('appointments/check-client/', views.CheckClientView.as_view(), name='check-client'),
    path('recommendations/', views.recommendations, name='recommendations'),
    path('tasks/run-recommendations/', views.run_recommendations_task, name='run-recommendations'),
    path('invoices/<str:token>/', views.download_online_invoice, name='online-invoice-download'),
    path('loyalty/redeem/', views.redeem_loyalty, name='redeem-loyalty'),
    path('fidelity/me/', fidelity_views.fidelity_me, name='fidelity-me'),
    path('fidelity/redeem/', fidelity_views.fidelity_redeem, name='fidelity-redeem'),
    path(
        'fidelity/redemption/<int:pk>/confirm/',
        fidelity_views.fidelity_confirm_redemption,
        name='fidelity-redemption-confirm',
    ),
    path('auth/apply-referral/', fidelity_views.apply_referral, name='apply-referral'),
    path('payments/create-payment-intent/', views.create_payment_intent, name='create-payment-intent'),
    path('payments/stripe-webhook/', views.StripeWebhookView.as_view(), name='stripe-webhook'),
    path('reservations/<int:pk>/send-final-invoice/', views.send_final_invoice, name='send-final-invoice'),
    path('reservations/<int:pk>/invoice/', views.download_final_invoice, name='reservation-invoice'),
    path('media/upload/', views.upload_client_media, name='media-upload'),
    path('media/<int:pk>/share/', views.share_client_media, name='media-share'),
    path('clients/deleted/', views.deleted_client_list, name='client-deleted-list'),
    path('clients/', views.client_list, name='client-list'),
    path('clients/<int:pk>/media/', views.client_media_list, name='client-media-list'),
    path('clients/<int:pk>/restore/', views.restore_client, name='client-restore'),
    path('clients/<int:pk>/archive/', views.archive_client, name='client-archive'),
    path('clients/<int:pk>/unarchive/', views.unarchive_client, name='client-unarchive'),
    path(
        'clients/<int:pk>/send-activation-link/',
        walk_in.SendActivationLinkView.as_view(),
        name='client-send-activation-link',
    ),
    path('clients/<int:pk>/status/', views.update_client_status, name='client-status'),
    path('clients/<int:pk>/', views.delete_client, name='client-delete'),
    path('users/banned/', views.banned_user_list, name='user-banned-list'),
    path('users/<int:pk>/ban/', views.ban_user, name='user-ban'),
    path('users/<int:pk>/unban/', views.unban_user, name='user-unban'),
    path('reminders/send/', views.send_reminders, name='reminders-send'),
    path('sse/coiffeur/<int:barber_id>/', sse.coiffeur_stream, name='sse-coiffeur'),
    path('sse/client/', sse.client_stream, name='sse-client'),
    path('reviews/client/', views.my_reviews, name='reviews-client'),
    path('reservations/<int:pk>/comment/', views.ReservationCommentView.as_view(), name='reservation-comment'),
    path('reservations/<int:pk>/comment/reply/', views.reply_to_reservation_comment, name='reservation-comment-reply'),
    path('coiffeur/comments/', views.coiffeur_comments, name='coiffeur-comments'),
    path('reviews/<int:pk>/reply/', views.reply_to_review, name='review-reply'),
    path('reviews/', views.ReviewListCreateView.as_view(), name='reviews'),
    path('settings/notifications/', views.notification_preferences, name='notification-preferences'),
    path('settings/commission/', views.commission_settings, name='commission-settings'),
    path('settings/security/2fa/', views.toggle_two_factor, name='toggle-two-factor'),
    path('settings/security/', views.security_settings, name='security-settings'),
    path('payment/cards/<int:pk>/set-primary/', views.payment_card_set_primary, name='payment-card-set-primary'),
    path('payment/cards/<int:pk>/', views.payment_card_delete, name='payment-card-delete'),
    path('payment/cards/', views.payment_cards, name='payment-cards'),
    path('auth/sessions/<int:pk>/', views.session_delete, name='session-delete'),
    path('auth/sessions/', views.session_list, name='session-list'),
]
