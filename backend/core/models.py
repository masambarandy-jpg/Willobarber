import hashlib
import secrets
import uuid
from datetime import timedelta

from django.core.exceptions import ValidationError
from django.db import models
from django.contrib.auth.models import AbstractUser
from django.conf import settings
from django.utils import timezone
from django.utils.crypto import constant_time_compare

from .phone import normalize_phone


class User(AbstractUser):
    ROLE_CHOICES = [
        ('client', 'Client'),
        ('barber', 'Coiffeur'),
        ('admin', 'Admin'),
    ]
    # Statut CRM choisi manuellement par le coiffeur (aucun calcul automatique).
    STATUS_CHOICES = [
        ('nouveau', 'Nouveau'),
        ('vip', 'VIP'),
        ('fidele', 'Fidèle'),
        ('inactif', 'Inactif'),
        ('a_risque', 'À risque'),
    ]
    # Cycle de vie du compte, sans rapport avec le statut CRM ci-dessus.
    ACCOUNT_STATUS_CHOICES = [
        ('walk_in', 'Walk-in (compte léger)'),
        ('pending_verification', 'Email à vérifier'),
        ('active', 'Actif'),
    ]
    ACTIVATION_TOKEN_LIFETIME = timedelta(days=7)
    EMAIL_VERIFICATION_TOKEN_LIFETIME = timedelta(hours=24)
    PHONE_TAKEN_MESSAGE = 'Ce numéro est déjà utilisé par un autre compte.'

    role = models.CharField(max_length=20, choices=ROLE_CHOICES, default='client')
    phone = models.CharField(max_length=20, blank=True, null=True)
    # Forme canonique de phone, calculée par save() : sert à dédupliquer.
    # NULL (jamais '') si le numéro est vide, invalide ou est un doublon
    # historique (cf. migration 0044) : l'unicité ignore les NULL.
    phone_e164 = models.CharField(max_length=16, unique=True, null=True, blank=True, editable=False)
    account_status = models.CharField(max_length=20, choices=ACCOUNT_STATUS_CHOICES, default='active')
    # SHA-256 du token : le token brut n'est jamais stocké.
    activation_token = models.CharField(max_length=64, unique=True, null=True, blank=True, editable=False)
    activation_token_expires_at = models.DateTimeField(null=True, blank=True, editable=False)
    profile_picture = models.URLField(max_length=500, blank=True, default='')
    # public_id Cloudinary de la photo de profil, pour pouvoir supprimer
    # l'ancien asset au remplacement. Vide pour les comptes historiques
    # créés avant la migration 0054 : dans ce cas, on skip le destroy().
    profile_picture_cloudinary_id = models.CharField(max_length=255, blank=True, default='')
    ai_recommendations = models.BooleanField(default=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='nouveau')
    # Archivage CRM par le coiffeur : distinct de is_deleted (suppression RGPD).
    is_archived = models.BooleanField(default=False)
    is_deleted = models.BooleanField(default=False)
    deleted_at = models.DateTimeField(null=True, blank=True)
    # '' = archivé par le staff (comportement historique), 'client' = suppression RGPD
    # initiée par le client lui-même via /auth/delete-account/.
    deletion_reason = models.CharField(max_length=20, blank=True, default='')
    two_factor_enabled = models.BooleanField(default=False)
    loyalty_points = models.IntegerField(default=0)
    # Club WilloBarber (fidélité V2) : compteur monotone qui dicte le tier et
    # l'attribution des récompenses (1 récompense -5 € tous les 1000 pts).
    # Contrairement à `loyalty_points`, n'est jamais décrémenté — ni aux
    # annulations ni à l'utilisation d'une récompense — pour que le tier ne
    # recule pas. Les points gagnés incrémentent les deux (cf. fidelity.award_points).
    lifetime_points = models.IntegerField(default=0)
    redemptions_claimed = models.PositiveIntegerField(default=0)
    # Code parrain unique, format `{PRENOM}-{4 chars A-Z0-9 sans 0/O/1/I}` ;
    # généré au premier save() si absent (cf. save()).
    referral_code = models.CharField(max_length=20, unique=True, null=True, blank=True)
    referred_by = models.ForeignKey(
        'self', null=True, blank=True, on_delete=models.SET_NULL, related_name='referrals',
    )
    # Verrou anti-double-crédit : posé à la 1ère coupe honorée du filleul.
    referral_bonus_credited_at = models.DateTimeField(null=True, blank=True)
    # Dernière notification de recommandation (recommendation ou
    # seasonal_reminder) envoyée par la tâche quotidienne : limite à 1 par semaine.
    last_reco_sent_at = models.DateTimeField(null=True, blank=True)
    # Customer Stripe du client (cartes mémorisées). Créé au 1er paiement.
    stripe_customer_id = models.CharField(max_length=100, blank=True, null=True)
    # Nombre de RDV marqués no-show par le salon (cf. cancellations.py).
    no_show_count = models.IntegerField(default=0)
    # Bannissement par un coiffeur : bloque la prise de RDV, sans rien supprimer.
    # V1 : global, car WilloBarber n'a qu'un salon. En multi-salons, ces champs
    # deviendraient une table (client, salon, motif, date, auteur).
    # RGPD : le client n'est pas notifié et l'API ne lui montre pas le motif.
    # S'il le demande, le salon (DPO) doit le lui communiquer par email.
    is_banned = models.BooleanField(default=False)
    ban_reason = models.TextField(blank=True, default='')
    banned_at = models.DateTimeField(null=True, blank=True)
    banned_by = models.ForeignKey(
        'self', null=True, blank=True, on_delete=models.SET_NULL, related_name='bans_given',
    )

    def __str__(self):
        return f"{self.username} ({self.role})"

    @classmethod
    def from_db(cls, db, field_names, values):
        user = super().from_db(db, field_names, values)
        if 'phone' in user.__dict__:
            user._saved_phone = user.phone
        return user

    def _phone_changed(self):
        # Un téléphone inchangé n'est jamais recalculé : sinon un doublon
        # historique (phone_e164 NULL) planterait à chaque save().
        if 'phone' not in self.__dict__:  # champ différé (.only / .defer)
            return False
        return not hasattr(self, '_saved_phone') or self.phone != self._saved_phone

    @classmethod
    def phone_is_taken(cls, phone, exclude_pk=None):
        phone_e164 = normalize_phone(phone)
        return phone_e164 is not None and (
            cls.objects.filter(phone_e164=phone_e164).exclude(pk=exclude_pk).exists()
        )

    def clean(self):
        super().clean()
        if self._phone_changed() and self.phone_is_taken(self.phone, exclude_pk=self.pk):
            raise ValidationError(self.PHONE_TAKEN_MESSAGE)

    def save(self, *args, **kwargs):
        update_fields = kwargs.get('update_fields')
        saves_phone = update_fields is None or 'phone' in update_fields
        if saves_phone and self._phone_changed():
            self.phone_e164 = normalize_phone(self.phone)
            if update_fields is not None:
                # Sans ça, effacer phone (suppression RGPD) laisserait le
                # numéro normalisé en base.
                kwargs['update_fields'] = {*update_fields, 'phone_e164'}
        # Code parrain généré au premier save complet (update_fields=None) : les
        # saves ciblés (ex. maj d'un token) n'en ont pas besoin, et le laisser
        # vide à la création du compte ne coûte qu'une seconde écriture.
        needs_referral_code = update_fields is None and not self.referral_code
        super().save(*args, **kwargs)
        if needs_referral_code:
            from .fidelity import generate_referral_code  # import circulaire
            self.referral_code = generate_referral_code(self)
            super().save(update_fields=['referral_code'])
        if saves_phone and 'phone' in self.__dict__:
            self._saved_phone = self.phone

    def is_walk_in(self):
        return self.account_status == 'walk_in'

    def is_pending_verification(self):
        return self.account_status == 'pending_verification'

    @staticmethod
    def hash_activation_token(raw_token):
        return hashlib.sha256(raw_token.encode()).hexdigest()

    def generate_activation_token(self):
        """Retourne le token brut, récupérable uniquement ici. Remplace le précédent."""
        if not self.is_walk_in():
            raise ValueError('Seul un compte walk-in peut être activé.')
        return self._issue_activation_token(self.ACTIVATION_TOKEN_LIFETIME)

    def generate_email_verification_token(self):
        """Comme generate_activation_token, pour un compte créé par register."""
        if not self.is_pending_verification():
            raise ValueError("Seul un compte en attente de vérification peut vérifier son email.")
        return self._issue_activation_token(self.EMAIL_VERIFICATION_TOKEN_LIFETIME)

    def _issue_activation_token(self, lifetime):
        raw_token = secrets.token_urlsafe(32)
        self.activation_token = self.hash_activation_token(raw_token)
        self.activation_token_expires_at = timezone.now() + lifetime
        self.save(update_fields=['activation_token', 'activation_token_expires_at'])
        return raw_token

    def matches_activation_token(self, raw_token):
        """Sans regarder l'expiration."""
        return bool(self.activation_token) and constant_time_compare(
            self.hash_activation_token(raw_token), self.activation_token,
        )

    def has_valid_activation_token(self, raw_token):
        return self.matches_activation_token(raw_token) and self.activation_token_expires_at > timezone.now()

    def activate(self, password):
        """Passe le compte à active. L'appelant doit avoir vérifié le token et
        son expiration, ainsi que la robustesse du mot de passe."""
        if not self.is_walk_in():
            raise ValueError('Seul un compte walk-in peut être activé.')
        self.set_password(password)
        self.account_status = 'active'
        self.activation_token = None
        self.activation_token_expires_at = None
        self.save(update_fields=[
            'password', 'account_status', 'activation_token', 'activation_token_expires_at',
        ])

    def verify_email(self):
        """Passe le compte à active. L'appelant doit avoir vérifié le token et
        son expiration."""
        if not self.is_pending_verification():
            raise ValueError("Seul un compte en attente de vérification peut vérifier son email.")
        self.account_status = 'active'
        self.activation_token = None
        self.activation_token_expires_at = None
        self.save(update_fields=['account_status', 'activation_token', 'activation_token_expires_at'])

    def is_bannable(self):
        return self.role == 'client' and not self.is_superuser

    def ban(self, by_user, reason):
        """Bannit le client. Sur un client déjà banni, met à jour motif, date et auteur.

        Ne touche pas aux RDV existants : le coiffeur les gère comme il
        l'entend via le flow d'annulation standard.
        """
        # Superuser : IsAdmin le laisse passer quel que soit son rôle.
        if by_user.role not in ('barber', 'admin') and not by_user.is_superuser:
            raise ValueError('Seul le salon peut bannir un client.')
        if not self.is_bannable():
            raise ValueError('Seul un client peut être banni.')
        self.is_banned = True
        self.ban_reason = reason
        self.banned_at = timezone.now()
        self.banned_by = by_user
        self.save(update_fields=['is_banned', 'ban_reason', 'banned_at', 'banned_by'])

    def unban(self):
        self.is_banned = False
        self.ban_reason = ''
        self.banned_at = None
        self.banned_by = None
        self.save(update_fields=['is_banned', 'ban_reason', 'banned_at', 'banned_by'])


class Barbershop(models.Model):
    name = models.CharField(max_length=255)
    address = models.CharField(max_length=255)
    phone = models.CharField(max_length=20)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    commission_rate = models.DecimalField(max_digits=4, decimal_places=1, default=4.0)

    def __str__(self):
        return self.name


class Service(models.Model):
    CATEGORY_CHOICES = [
        ('coupe_homme', 'Coupe Homme'),
        ('barbe', 'Barbe'),
        ('package', 'Package'),
        ('coloration', 'Coloration'),
        ('soin', 'Soin'),
        ('enfant', 'Enfant'),
    ]

    name = models.CharField(max_length=100)
    category = models.CharField(max_length=30, choices=CATEGORY_CHOICES, default='coupe_homme')
    price = models.DecimalField(max_digits=6, decimal_places=2)
    duration = models.IntegerField(help_text="Durée en minutes")
    barbershop = models.ForeignKey(Barbershop, on_delete=models.CASCADE)

    def __str__(self):
        return f"{self.name} - {self.price}€"


class Barber(models.Model):
    STATUS_CHOICES = [
        ('Actif', 'Actif'),
        ('Absent', 'Absent'),
    ]

    name = models.CharField(max_length=100)
    role = models.CharField(max_length=100, blank=True, default='Barbier')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Actif')
    email = models.EmailField(blank=True, default='')
    phone = models.CharField(max_length=30, blank=True, default='')
    specialties = models.JSONField(default=list, blank=True)
    # Soft-delete : DELETE /api/barbers/<id>/ bascule is_active=False plutôt que
    # supprimer la ligne. BARBER_CHOICES/Reservation.barber référencent encore
    # le prénom en dur (dette technique, Phase 3), donc un hard delete serait
    # dangereux pour l'historique.
    is_active = models.BooleanField(default=True)
    # Ordre d'affichage côté site/mobile. Les 3 barbiers seed gardent l'ordre
    # historique (backfill migration 0055), les suivants prennent la fin.
    display_order = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['display_order', 'id']

    def __str__(self):
        return f"{self.name} ({self.role})"


# Le barbier d'un RDV n'est pas lié à un User Django, même avec le rôle 'barber' :
# partout dans l'app (planning coiffeur, réservations, congés), il est identifié
# par ce prénom.
BARBER_CHOICES = [
    ('Willo', 'Willo'),
    ('Malik', 'Malik'),
    ('Idris', 'Idris'),
]
# Barbier par défaut : réservations antérieures à l'agenda par barbier et
# versions de l'app qui n'envoient pas encore de barbier.
DEFAULT_BARBER = 'Willo'

# Tout statut d'annulation libère le créneau et retire le RDV des visites.
CANCELLED_STATUSES = (
    'cancelled', 'cancelled_client',
    'cancelled_and_refunded', 'cancelled_late_partial_refund',
    'cancelled_no_show', 'cancelled_by_salon_refunded',
)

# Statuts qui occupent un créneau. 'pending_payment' (pré-réservation faite par
# l'assistant Willo, paiement à venir) bloque le créneau comme un RDV actif,
# mais n'est ni annulé ni une visite : il reste hors CANCELLED_STATUSES et hors
# des listes 'pending'/'confirmed' utilisées pour les visites, la fidélité et
# les annulations.
SLOT_BLOCKING_STATUSES = ('pending', 'pending_payment', 'confirmed')


class Reservation(models.Model):
    STATUS_CHOICES = [
        ('pending', 'En attente'),
        ('pending_payment', 'En attente de paiement'),
        ('confirmed', 'Confirmé'),
        ('cancelled', 'Annulé'),
        ('cancelled_client', 'Annulé par le client'),
        ('no_show', 'No-show'),
        ('cancelled_and_refunded', 'Annulé et remboursé'),
        ('cancelled_late_partial_refund', 'Annulé tardivement, frais de 5 € retenus'),
        ('cancelled_no_show', 'Annulé pour no-show'),
        ('cancelled_by_salon_refunded', 'Annulé par le salon et remboursé'),
    ]

    CANCELLED_BY_CHOICES = [
        ('client', 'Client'),
        ('barber', 'Coiffeur'),
    ]

    PAYMENT_STATUS_CHOICES = [
        ('unpaid', 'Non payé'),
        ('paid_onsite', 'Payé au salon'),
        ('paid_online', 'Payé en ligne'),
    ]

    PAYMENT_METHOD_CHOICES = [
        ('cash', 'Espèces'),
        ('card', 'Carte'),
    ]

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    service = models.ForeignKey(Service, on_delete=models.CASCADE)
    date = models.DateField()
    time = models.TimeField()
    status = models.CharField(max_length=30, choices=STATUS_CHOICES, default='pending')
    payment_intent_id = models.CharField(max_length=255, blank=True, default='')
    payment_status = models.CharField(max_length=20, choices=PAYMENT_STATUS_CHOICES, default='unpaid')
    payment_method = models.CharField(max_length=20, choices=PAYMENT_METHOD_CHOICES, blank=True, default='')
    amount_paid = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True)
    child_count = models.PositiveSmallIntegerField(default=1)
    barber = models.CharField(max_length=20, choices=BARBER_CHOICES, default=DEFAULT_BARBER)
    # Chantier #16 Phase 3 : FK vers Barber, co-existe avec `barber` (string) le
    # temps de la migration. Nullable pour laisser passer d'anciennes lignes et
    # des flows V1 qui n'envoient que le prénom. PROTECT pour ne pas perdre
    # l'historique si on tente de supprimer un barbier référencé (le CRUD fait
    # du soft-delete, cf. is_active).
    barber_fk = models.ForeignKey(
        'Barber', null=True, blank=True, on_delete=models.PROTECT, related_name='+',
    )
    qr_code = models.UUIDField(default=uuid.uuid4, editable=False, unique=True)
    checked_in = models.BooleanField(default=False)
    checked_in_at = models.DateTimeField(null=True, blank=True)
    # Coupe passée retirée de l'historique « Mon espace » du client (soft
    # delete) : le salon la voit toujours et les points fidélité restent acquis.
    hidden_by_client = models.BooleanField(default=False)
    # Groupe d'enfants (cf. book.tsx) : la 1re réservation porte le paiement et
    # les suivantes pointent vers elle. Annuler la 1re annule tout le groupe.
    parent_reservation = models.ForeignKey(
        'self', on_delete=models.SET_NULL, null=True, blank=True, related_name='child_reservations',
    )
    refund_id = models.CharField(max_length=255, null=True, blank=True)
    refund_amount = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    refunded_at = models.DateTimeField(null=True, blank=True)
    # Renseigné par le webhook Stripe : refunded_at = demande acceptée, ceci = fonds rendus.
    refund_confirmed_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.CharField(max_length=10, choices=CANCELLED_BY_CHOICES, null=True, blank=True)
    cancellation_reason = models.TextField(null=True, blank=True)
    # Expiration des pré-réservations non payées (cf. expire_pending_payments).
    # RDV antérieurs à la migration 0048 : date de la migration.
    created_at = models.DateTimeField(auto_now_add=True)
    # Club WilloBarber : réduction fidélité appliquée au RDV (ligne distincte sur
    # la facture pour que la compta reflète le cash reçu = price - discount_eur).
    # Posé par RewardRedemption.confirm() quand le barbier valide la réduction.
    discount_eur = models.DecimalField(max_digits=6, decimal_places=2, default=0)
    # Lifecycle (dashboard « Clients du jour ») : `started_at` posé par le
    # bouton « Commencer » du planning, `completed_at` par « Terminer ». Un RDV
    # peut être `completed` sans avoir été `started` (passage manuel sur un
    # vieux RDV) — les deux champs sont indépendants.
    started_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        # Un seul créneau actif (pending/confirmed) par date+heure — le salon
        # n'a pas de champ barbier sur Reservation, tout le monde partage le
        # même agenda côté backend (cf. fallback "Willo" dans planning.tsx).
        # cancelled/no_show ne comptent pas : le créneau redevient réservable.
        constraints = [
            # Un agenda par barbier : un seul RDV actif par barbier et par créneau.
            models.UniqueConstraint(
                fields=['barber', 'date', 'time'],
                condition=models.Q(status__in=SLOT_BLOCKING_STATUSES),
                name='unique_active_reservation_slot_per_barber',
            ),
            # Chantier #16 Phase 3 : dual constraint sur la FK pour éviter la
            # fenêtre de double-booking pendant la migration string → FK.
            # L'ancienne contrainte string disparaîtra au commit 4, quand tous
            # les writes passeront par `barber_fk`.
            models.UniqueConstraint(
                fields=['barber_fk', 'date', 'time'],
                condition=models.Q(status__in=SLOT_BLOCKING_STATUSES, barber_fk__isnull=False),
                name='unique_active_reservation_slot_per_barber_fk',
            ),
        ]

    def __str__(self):
        return f"{self.user} - {self.date} {self.time}"


class RefundAttempt(models.Model):
    """Audit des remboursements Stripe ; les échecs se relancent depuis l'admin."""
    STATUS_CHOICES = [
        ('pending', 'Pending'),
        ('succeeded', 'Succeeded'),
        ('failed', 'Failed'),
    ]

    reservation = models.ForeignKey(Reservation, on_delete=models.CASCADE)
    attempt_number = models.IntegerField(default=1)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES)
    stripe_refund_id = models.CharField(max_length=255, null=True, blank=True)
    error_message = models.TextField(null=True, blank=True)
    # Montant conservé par le salon sur une annulation tardive (CGV art. 3.2).
    cancellation_fee = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f"Réservation {self.reservation_id} — tentative {self.attempt_number} ({self.status})"


class BarberCancellationLog(models.Model):
    """Trace anti-fraude de chaque annulation faite par le salon."""
    REASON_CHOICES = [
        ('client_no_show', 'Client absent'),
        ('client_requested', 'Demande du client'),
        ('salon_unavailable', 'Indisponibilité salon'),
    ]

    reservation = models.ForeignKey(Reservation, on_delete=models.CASCADE)
    barber_user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)
    reason = models.CharField(max_length=20, choices=REASON_CHOICES)
    notes = models.TextField(blank=True, max_length=500)
    client_was_refunded = models.BooleanField(default=False)
    refund_amount = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f"Réservation {self.reservation_id} — {self.reason}"


class WaitlistEntry(models.Model):
    """Alerte « Me prévenir » sur un créneau précis déjà pris (barbier + date +
    heure). Une alerte reste active tant que le créneau est à venir et
    que le client ne l'a pas réservé (cf. waitlist.py)."""
    client = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='waitlist_entries')
    barber = models.CharField(max_length=20, choices=BARBER_CHOICES)
    # Chantier #16 Phase 3 : FK cohabite avec `barber` (string) le temps de la
    # migration (cf. commentaire Reservation.barber_fk).
    barber_fk = models.ForeignKey(
        'Barber', null=True, blank=True, on_delete=models.PROTECT, related_name='+',
    )
    date = models.DateField()
    time = models.TimeField()
    service_name = models.CharField(max_length=100, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    # Remis à NULL quand le créneau est repris par quelqu'un d'autre : l'alerte
    # se réarme pour la prochaine libération.
    notified_at = models.DateTimeField(null=True, blank=True)
    # Waitlist V2 : offre « premier arrivé premier servi » avec TTL. Une seule
    # offre active par créneau à la fois (cf. waitlist.rotate_to_next).
    offer_sent_at = models.DateTimeField(null=True, blank=True)
    offer_expires_at = models.DateTimeField(null=True, blank=True)
    offer_accepted_at = models.DateTimeField(null=True, blank=True)
    # Position au moment de la 1ère offre (gelée pour affichage mobile) ; la
    # position dynamique est calculée par /api/waitlist/me/.
    position_snapshot = models.PositiveIntegerField(null=True, blank=True)

    class Meta:
        unique_together = ('client', 'barber', 'date', 'time')
        ordering = ['created_at']

    def __str__(self):
        return f"{self.client} → {self.barber} {self.date} {self.time}"


class BarberLeave(models.Model):
    BARBER_CHOICES = BARBER_CHOICES

    barber = models.CharField(max_length=20, choices=BARBER_CHOICES)
    # Chantier #16 Phase 3 : FK cohabite avec `barber` (string) le temps de la
    # migration (cf. commentaire Reservation.barber_fk).
    barber_fk = models.ForeignKey(
        'Barber', null=True, blank=True, on_delete=models.PROTECT, related_name='+',
    )
    start_date = models.DateField()
    end_date = models.DateField()
    reason = models.CharField(max_length=200, blank=True, default='Congé')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['start_date']

    def __str__(self):
        return f"{self.barber} — {self.reason} ({self.start_date} → {self.end_date})"


class ClosedPeriod(models.Model):
    start_date = models.DateField()
    end_date = models.DateField()
    reason = models.CharField(max_length=255)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['start_date']

    def __str__(self):
        return f"{self.reason} ({self.start_date} → {self.end_date})"


class OpeningHours(models.Model):
    """Horaires hebdomadaires du salon (une ligne par jour), réglés par le
    coiffeur dans Paramètres › Établissement. Ils définissent la grille de
    créneaux proposée au client (cf. slots.py). close_time = 00:00 signifie
    minuit."""
    WEEKDAY_CHOICES = [
        (0, 'Lundi'), (1, 'Mardi'), (2, 'Mercredi'), (3, 'Jeudi'),
        (4, 'Vendredi'), (5, 'Samedi'), (6, 'Dimanche'),
    ]

    # datetime.weekday() : lundi = 0.
    weekday = models.PositiveSmallIntegerField(choices=WEEKDAY_CHOICES, unique=True)
    is_closed = models.BooleanField(default=False)
    open_time = models.TimeField(default='11:00')
    close_time = models.TimeField(default='21:00')

    class Meta:
        ordering = ['weekday']

    def __str__(self):
        label = self.get_weekday_display()
        if self.is_closed:
            return f"{label} : fermé"
        return f"{label} : {self.open_time:%H:%M} – {self.close_time:%H:%M}"


class ClientMedia(models.Model):
    MEDIA_TYPE_CHOICES = [
        ('photo', 'Photo'),
        ('video', 'Vidéo'),
    ]

    client = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='media_items')
    reservation = models.ForeignKey(Reservation, on_delete=models.SET_NULL, null=True, blank=True, related_name='media_items')
    media_type = models.CharField(max_length=10, choices=MEDIA_TYPE_CHOICES)
    cloudinary_url = models.URLField(max_length=500)
    cloudinary_public_id = models.CharField(max_length=255)
    caption = models.CharField(max_length=255, blank=True, default='')
    shared_with_client = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f"{self.media_type} - {self.client} ({self.created_at:%Y-%m-%d})"


class Notification(models.Model):
    TYPE_CHOICES = [
        ('rdv', 'Rendez-vous'),
        ('avis', 'Avis'),
        ('paiement', 'Paiement'),
        ('annulation', 'Annulation'),
        ('rappel', 'Rappel'),
        # Notifications client (user renseigné).
        ('recommendation', 'Recommandation'),
        ('seasonal_reminder', 'Rappel de visite'),
        ('invoice', 'Facture'),
        ('boutique_invoice', 'Facture boutique'),
        ('order_status', 'Suivi de commande'),
        ('comment_reply', 'Réponse du barbier'),
        ('waitlist_available', 'Créneau libéré'),
        # Notification coiffeur (user NULL) : commande boutique payée.
        ('boutique_order', 'Commande boutique'),
        # Check-in QR entrée du salon (cf. /api/checkin/) :
        #   client_checked_in : client arrivé avec RDV du jour
        #   walkin_scanned     : client arrivé sans RDV du jour (walk-in)
        ('client_checked_in', 'Arrivée client (RDV)'),
        ('walkin_scanned', 'Arrivée client (walk-in)'),
    ]

    # user NULL = notification du coiffeur/gérant (dashboard IsStaffRole, comportement
    # historique) ; user renseigné = notification destinée à ce client uniquement.
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, null=True, blank=True,
        related_name='client_notifications',
    )
    type = models.CharField(max_length=20, choices=TYPE_CHOICES)
    title = models.CharField(max_length=255)
    desc = models.CharField(max_length=500)
    # Détails structurés affichés dans la modale (client, prestation, date…).
    # Vide ({}) pour les notifications créées avant son ajout.
    data = models.JSONField(default=dict, blank=True)
    is_read = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f"{self.type} — {self.title}"


class Review(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='reviews')
    reservation = models.OneToOneField(Reservation, on_delete=models.CASCADE, related_name='review')
    # Note facultative : le client peut laisser un simple mot sans étoiles.
    rating = models.IntegerField(null=True, blank=True)
    comment = models.TextField(blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    reply = models.TextField(blank=True, null=True)
    replied_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f"{self.user} - {self.rating}★"


class NotificationPreference(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='notification_preferences')

    new_rdv_email = models.BooleanField(default=True)
    new_rdv_sms = models.BooleanField(default=True)
    new_rdv_push = models.BooleanField(default=True)

    cancellation_email = models.BooleanField(default=True)
    cancellation_sms = models.BooleanField(default=True)
    cancellation_push = models.BooleanField(default=False)

    new_review_email = models.BooleanField(default=True)
    new_review_sms = models.BooleanField(default=False)
    new_review_push = models.BooleanField(default=True)

    daily_reminder_email = models.BooleanField(default=False)
    daily_reminder_sms = models.BooleanField(default=True)
    daily_reminder_push = models.BooleanField(default=True)

    weekly_report_email = models.BooleanField(default=True)
    weekly_report_sms = models.BooleanField(default=False)
    weekly_report_push = models.BooleanField(default=False)

    def __str__(self):
        return f"Préférences notifications — {self.user}"


class PaymentCard(models.Model):
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='payment_cards')
    brand = models.CharField(max_length=20)
    last4 = models.CharField(max_length=4)
    exp_month = models.IntegerField()
    exp_year = models.IntegerField()
    is_primary = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-is_primary', '-created_at']

    def __str__(self):
        return f"{self.brand} •••• {self.last4} ({self.owner})"


class UserSession(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='sessions')
    device = models.CharField(max_length=255, blank=True, default='')
    access_token = models.TextField()
    refresh_token = models.TextField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f"{self.user} — {self.device or 'Appareil inconnu'}"


class WilloConversation(models.Model):
    """Conversation entre un client et l'assistant Willo."""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='willo_conversations')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-updated_at']

    def __str__(self):
        return f"Willo #{self.pk} — {self.user}"


class WilloMessage(models.Model):
    ROLE_CHOICES = [
        ('user', 'Client'),
        ('assistant', 'Willo'),
    ]
    conversation = models.ForeignKey(WilloConversation, on_delete=models.CASCADE, related_name='messages')
    role = models.CharField(max_length=20, choices=ROLE_CHOICES)
    content = models.TextField()
    # Appels d'outils faits par le modèle pendant ce tour, et leurs résultats.
    tool_calls = models.JSONField(default=list, blank=True)
    tool_results = models.JSONField(default=list, blank=True)
    # Actions UI rattachées au message (ex: reservation_created, photo_analysis_result)
    # pour que le mobile reconstruise les cartes au rechargement de la conversation.
    actions = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['created_at']

    def __str__(self):
        return f"{self.get_role_display()} — {self.content[:40]}"


class PhotoAnalysis(models.Model):
    """Analyse morphologique d'une photo client via Claude Vision (étape 4/5 chatbot)."""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='photo_analyses')
    conversation = models.ForeignKey(
        WilloConversation, on_delete=models.SET_NULL, null=True, blank=True, related_name='photo_analyses',
    )
    # Média Cloudinary partagé avec le barbier via ClientMedia.media_items.
    media = models.OneToOneField(
        ClientMedia, on_delete=models.SET_NULL, null=True, blank=True, related_name='photo_analysis',
    )
    cloudinary_url = models.URLField(max_length=500)
    cloudinary_public_id = models.CharField(max_length=255)
    # {face_shape, hair_type, density, recommendations:[{service_id, service_name, justification}]}
    result = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f"PhotoAnalysis #{self.pk} — {self.user} ({self.created_at:%Y-%m-%d})"


class RewardRedemption(models.Model):
    """Récompense fidélité Club WilloBarber : -5 € sur un RDV.

    Flow : le client déclenche `pending` → le barbier confirme sur le RDV du
    client → `confirmed` + `discount_eur` posé sur la Reservation. Statut
    `cancelled` réservé à un usage futur (expiration ou annulation manuelle).
    """
    STATUS_CHOICES = [
        ('pending', 'En attente'),
        ('confirmed', 'Appliquée'),
        ('cancelled', 'Annulée'),
    ]

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='reward_redemptions',
    )
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='pending')
    amount_eur = models.DecimalField(max_digits=6, decimal_places=2, default=5)
    reservation_applied_to = models.ForeignKey(
        Reservation, on_delete=models.SET_NULL, null=True, blank=True, related_name='reward_redemptions',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    confirmed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-created_at']
        constraints = [
            # Un client ne peut pas avoir deux récompenses en attente simultanément
            # (sinon available_rewards serait sous-estimée côté mobile).
            models.UniqueConstraint(
                fields=['user'], condition=models.Q(status='pending'),
                name='unique_pending_redemption_per_user',
            ),
        ]

    def __str__(self):
        return f"RewardRedemption #{self.pk} — {self.user} ({self.status})"


class UserConsent(models.Model):
    """Trace append-only d'une acceptation RGPD (Politique + CGU) par un utilisateur.

    Une ligne par acceptation : si l'utilisateur ré-accepte une v3 plus tard, on
    append, on n'écrase pas. Dette V1 connue : les versions stockées sont celles
    du serveur au moment de la demande (`settings.LEGAL_PRIVACY_VERSION` /
    `LEGAL_CGU_VERSION`), pas forcément celles que le client mobile a vues si son
    cache est en retard — cf. CLAUDE.md.
    """
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='legal_consents',
    )
    version_privacy = models.CharField(max_length=16)
    version_cgu = models.CharField(max_length=16)
    consented_at = models.DateTimeField(auto_now_add=True)
    # IPv4 ou IPv6. Sert à prouver le consentement en cas de litige RGPD.
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.CharField(max_length=512, blank=True, default='')

    class Meta:
        ordering = ['-consented_at']
        indexes = [
            models.Index(fields=['user', '-consented_at']),
        ]

    def __str__(self):
        return (
            f"UserConsent #{self.pk} — {self.user} "
            f"(privacy={self.version_privacy}, cgu={self.version_cgu})"
        )
