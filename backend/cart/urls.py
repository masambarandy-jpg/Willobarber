from django.urls import path

from . import views

urlpatterns = [
    path('current/', views.CurrentCartView.as_view(), name='cart-current'),
    path('items/', views.CartItemListView.as_view(), name='cart-items'),
    path('items/<int:pk>/', views.CartItemDetailView.as_view(), name='cart-item-detail'),
    path('checkout/', views.CheckoutView.as_view(), name='cart-checkout'),
    path('cancel/', views.CancelCartView.as_view(), name='cart-cancel'),
    path('webhook/', views.CartStripeWebhookView.as_view(), name='cart-stripe-webhook'),
]
