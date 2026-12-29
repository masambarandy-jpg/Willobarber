from decimal import Decimal

from django.conf import settings
from django.db import models
from django.db.models import Sum

from core.models import Reservation, Service


class Cart(models.Model):
    """Panier multi-prestations : plusieurs créneaux (le payeur + ses enfants…)
    réglés par un seul PaymentIntent. L'ancien flow « 1 réservation = 1
    paiement » ne passe pas par ici."""

    STATUS_OPEN = 'open'
    STATUS_CHECKOUT = 'checkout'
    STATUS_PAID = 'paid'
    STATUS_CANCELLED = 'cancelled'
    STATUS_EXPIRED = 'expired'
    STATUS_CHOICES = [
        (STATUS_OPEN, 'Ouvert'),
        # Paiement en cours : le panier est figé (plus d'ajout ni de retrait),
        # le montant envoyé à Stripe ne doit plus bouger.
        (STATUS_CHECKOUT, 'Paiement en cours'),
        (STATUS_PAID, 'Payé'),
        (STATUS_CANCELLED, 'Annulé'),
        (STATUS_EXPIRED, 'Expiré'),
    ]
    ACTIVE_STATUSES = (STATUS_OPEN, STATUS_CHECKOUT)

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='carts')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_OPEN)
    # Un PaymentIntent ne règle qu'un seul panier — NULL tant qu'il n'est pas créé
    # (même convention que boutique.Order).
    stripe_payment_intent_id = models.CharField(max_length=255, unique=True, null=True, blank=True)
    # Figé au checkout via compute_total() (somme des price_at_add, côté
    # serveur) : c'est exactement le montant débité par Stripe. Jamais fourni
    # par le client.
    total_amount = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    expires_at = models.DateTimeField(null=True, blank=True)
    paid_at = models.DateTimeField(null=True, blank=True)
    # Remboursement automatique quand un paiement réussi ne peut pas donner ses
    # RDV (créneau pris entre-temps, panier déjà annulé/expiré) : sert aussi de
    # garde d'idempotence si Stripe renvoie le webhook.
    refund_id = models.CharField(max_length=255, null=True, blank=True)

    class Meta:
        ordering = ['-created_at']
        constraints = [
            # Un seul panier actif (ouvert ou en paiement) par utilisateur.
            models.UniqueConstraint(
                fields=['user'],
                condition=models.Q(status__in=['open', 'checkout']),
                name='unique_active_cart_per_user',
            ),
        ]
        indexes = [
            # Tâche périodique d'expiration des paniers abandonnés.
            models.Index(fields=['status', 'expires_at'], name='cart_status_expires_idx'),
        ]

    def compute_total(self):
        """Total recalculé côté serveur à partir des prix figés des items."""
        total = self.items.aggregate(total=Sum('price_at_add'))['total']
        return total if total is not None else Decimal('0.00')

    def __str__(self):
        return f"Panier #{self.pk} — {self.user} ({self.status})"


class CartItem(models.Model):
    """Une prestation du panier, pour un bénéficiaire, sur un créneau précis.
    Au paiement, chaque item donne naissance à une Reservation (lien
    `reservation`) ; Reservation elle-même n'est pas modifiée."""

    cart = models.ForeignKey(Cart, on_delete=models.CASCADE, related_name='items')
    service = models.ForeignKey(Service, on_delete=models.PROTECT, related_name='cart_items')
    # Chantier "service variantes V1.5" partie 2/2 — propagée de bout en bout
    # dans le panier (même prix que `service`, pour conserver price_at_add
    # inchangé). Nullable : certaines prestations n'ont pas de variantes.
    variant = models.ForeignKey(
        'core.ServiceVariant', on_delete=models.SET_NULL, null=True, blank=True, related_name='cart_items',
    )
    # Chantier #16 Phase 3 Commit 4 — source de vérité unique du barbier.
    barber_fk = models.ForeignKey(
        'core.Barber', on_delete=models.PROTECT, related_name='+',
    )
    # date + time séparés, comme Reservation (heure locale Bruxelles).
    date = models.DateField()
    time = models.TimeField()
    # Nom libre du bénéficiaire (« Lucas »…) ; vide = le payeur lui-même.
    beneficiary_name = models.CharField(max_length=100, null=True, blank=True)
    # Prix du service au moment de l'ajout : une hausse de tarif ne change pas
    # un panier déjà constitué.
    price_at_add = models.DecimalField(max_digits=6, decimal_places=2)
    # Créneau bloqué pour ce panier dès l'ajout. Le blocage n'est effectif que
    # tant que le panier est actif et non expiré (cf. availability.active_holds) ;
    # un blocage périmé est libéré à la volée par le prochain qui vise le créneau.
    is_held = models.BooleanField(default=False)
    # Rempli au paiement. Accès inverse : reservation.cart_item.beneficiary_name.
    reservation = models.OneToOneField(
        Reservation, on_delete=models.SET_NULL, null=True, blank=True, related_name='cart_item',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['date', 'time']
        constraints = [
            # Pas deux fois le même créneau du même barbier dans un panier.
            models.UniqueConstraint(
                fields=['cart', 'barber_fk', 'date', 'time'],
                name='unique_cart_item_slot',
            ),
            # Un créneau ne peut être bloqué que par un seul panier à la fois :
            # deux ajouts simultanés → IntegrityError pour le second.
            models.UniqueConstraint(
                fields=['barber_fk', 'date', 'time'],
                condition=models.Q(is_held=True),
                name='unique_held_slot',
            ),
        ]

    def __str__(self):
        who = self.beneficiary_name or 'payeur'
        return f"{self.service.name} — {who} — {self.barber} {self.date} {self.time:%H:%M}"

    @property
    def barber(self):
        """Compat V1 : prénom (premier mot du nom complet de la FK)."""
        return self.barber_fk.agenda_key if self.barber_fk_id else ''
