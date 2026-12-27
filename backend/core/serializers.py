import warnings

from django.utils import timezone
from rest_framework import serializers
from .barbers import resolve_barber, string_fallback
from .loyalty import reservation_points
from .metrics import record_barber_input
from .models import BARBER_CHOICES, DEFAULT_BARBER, BarberCancellationLog, User, Barbershop, Barber, Service, Reservation, ClientMedia, ClosedPeriod, OpeningHours, Review, WaitlistEntry, BarberLeave, Notification, NotificationPreference, PaymentCard


def _preresolve_barber_id(data):
    """Chantier #16 Phase 3 Commit 2 — à appeler depuis `to_internal_value`
    avant `super()`.

    Si `barber_id` est fourni, le résout et injecte le prénom dans
    `data['barber']` pour que l'UniqueTogetherValidator (basé sur la vieille
    unique_together `barber, date, time`) trouve la string requise. Retourne
    `(data, Barber|None)` — le `Barber` à poser sur `attrs['barber_fk']` après
    `super().to_internal_value(…)`.
    """
    barber_id_raw = data.get('barber_id')
    if barber_id_raw in (None, ''):
        return data, None
    try:
        bid = int(barber_id_raw)
    except (TypeError, ValueError):
        raise serializers.ValidationError({'barber_id': 'Barbier invalide.'})
    resolved = resolve_barber(bid)
    if resolved is None:
        raise serializers.ValidationError({'barber_id': 'Barbier introuvable.'})
    data = data.copy() if hasattr(data, 'copy') else dict(data)
    data['barber'] = string_fallback(resolved)
    record_barber_input('write', 'id')
    return data, resolved


def _apply_dual_barber_input(attrs, instance, context):
    """Chantier #16 Phase 3 Commit 2 — complète `attrs` avec `barber_fk`
    quand seule la string a été fournie (V1) ou quand rien n'a été fourni
    (default model) ; à appeler depuis `.validate(attrs)` après `super()`.
    Cas `barber_id` : déjà traité par `_preresolve_barber_id`, `attrs` contient
    alors `barber` (string) et sera complété par le serializer via
    `attrs['barber_fk']` posé directement par `to_internal_value`.
    """
    # `barber_id` n'est pas un champ modèle : on le retire au cas où super()
    # le remet dans attrs.
    attrs.pop('barber_id', None)
    if 'barber_fk' in attrs:
        return attrs
    barber_string = attrs.get('barber') or ''
    if barber_string:
        resolved = resolve_barber(barber_string)
        if resolved is not None:
            attrs['barber_fk'] = resolved
        # Dette release mobile suivante : les clients V1 ne connaissent que la
        # string. On trace une fois pour quantifier le trafic restant.
        warnings.warn(
            f"barber input is a string ({barber_string!r}); migrate client to barber_id",
            DeprecationWarning,
            stacklevel=2,
        )
        record_barber_input('write', 'string')
        return attrs
    # Create sans entrée barbier : Reservation a un default string ("Willo")
    # mais pas de default FK — on résout la default pour peupler la FK aussi.
    if instance is None:
        resolved = resolve_barber(DEFAULT_BARBER)
        if resolved is not None:
            attrs['barber_fk'] = resolved
    return attrs


class UniquePhoneMixin:
    def validate_phone(self, value):
        # L'app renvoie tout le profil à chaque modification : un numéro
        # inchangé reste accepté, même pour un doublon historique.
        if self.instance and value == self.instance.phone:
            return value
        if User.phone_is_taken(value, exclude_pk=self.instance.pk if self.instance else None):
            raise serializers.ValidationError(User.PHONE_TAKEN_MESSAGE)
        return value


class UserSerializer(UniquePhoneMixin, serializers.ModelSerializer):
    class Meta:
        model = User
        fields = [
            'id', 'username', 'email', 'first_name', 'last_name', 'role', 'phone',
            'profile_picture', 'ai_recommendations', 'loyalty_points',
            'lifetime_points', 'referral_code',
        ]
        read_only_fields = [
            'role', 'email', 'username', 'loyalty_points', 'lifetime_points', 'referral_code',
        ]


class RegisterSerializer(UniquePhoneMixin, serializers.ModelSerializer):
    password = serializers.CharField(write_only=True, min_length=8)
    password2 = serializers.CharField(write_only=True)
    # Obligation RGPD : impossible de créer un compte sans acceptation explicite
    # des CGU + politique de confidentialité. La vue RegisterView log ensuite
    # un `UserConsent` append-only avec IP/UA extraits de la request.
    consent_accepted = serializers.BooleanField(write_only=True)

    class Meta:
        model = User
        fields = ['first_name', 'last_name', 'username', 'email', 'password', 'password2', 'phone', 'consent_accepted']
        # Sans email, le compte ne pourrait jamais être vérifié.
        extra_kwargs = {'email': {'required': True, 'allow_blank': False}}

    def validate_email(self, value):
        # Google et « mot de passe oublié » retrouvent le compte par email :
        # un doublon leur ferait activer le compte d'un autre.
        if User.objects.filter(email__iexact=value).exists():
            raise serializers.ValidationError('Cet email est déjà utilisé par un autre compte.')
        return value

    def validate_consent_accepted(self, value):
        if not value:
            raise serializers.ValidationError(
                'Vous devez accepter la politique de confidentialité et les CGU pour continuer.'
            )
        return value

    def validate(self, attrs):
        if attrs['password'] != attrs.pop('password2'):
            raise serializers.ValidationError({'password2': 'Les mots de passe ne correspondent pas.'})
        return attrs

    def create(self, validated_data):
        # consent_accepted ne vit pas en base ; sa trace est posée par la vue
        # dans `UserConsent` pour conserver IP et user-agent de la requête.
        validated_data.pop('consent_accepted', None)
        return User.objects.create_user(**validated_data)


class BarbershopSerializer(serializers.ModelSerializer):
    class Meta:
        model = Barbershop
        fields = '__all__'


class BarberSerializer(serializers.ModelSerializer):
    class Meta:
        model = Barber
        fields = [
            'id', 'name', 'role', 'status', 'email', 'phone', 'specialties',
            'is_active', 'display_order',
        ]


class ServiceSerializer(serializers.ModelSerializer):
    barbershop_name = serializers.CharField(source='barbershop.name', read_only=True)

    class Meta:
        model = Service
        fields = ['id', 'name', 'category', 'price', 'duration', 'barbershop', 'barbershop_name']


class ReservationSerializer(serializers.ModelSerializer):
    user = serializers.PrimaryKeyRelatedField(read_only=True)
    user_username = serializers.CharField(source='user.username', read_only=True)
    client_display_name = serializers.SerializerMethodField()
    service_name = serializers.CharField(source='service.name', read_only=True)
    service_price = serializers.DecimalField(source='service.price', max_digits=6, decimal_places=2, read_only=True)
    service_category = serializers.CharField(source='service.category', read_only=True)
    qr_code = serializers.CharField(read_only=True)
    # Chantier #16 Phase 3 Commit 2 — dual-input barber :
    # - `barber` (string) : compat V1, choices relâchés pour accueillir les
    #   barbiers dynamiques (commit 4). Default pour satisfaire
    #   UniqueTogetherValidator quand le client V1 ne l'envoie pas.
    # - `barber_id` : nouveau canal préféré (lu, FK résolue, prénom écrit).
    # - `barber_name` : miroir lecture du `Barber.name` complet.
    barber = serializers.CharField(required=False, allow_blank=True, default=DEFAULT_BARBER)
    barber_id = serializers.IntegerField(required=False, write_only=True, min_value=1)
    barber_name = serializers.SerializerMethodField(read_only=True)
    # Points gagnés avec ce RDV (historique fidélité de l'app).
    loyalty_points = serializers.SerializerMethodField()
    # Bouton « Appeler le client » du dashboard coiffeur.
    client_phone = serializers.CharField(source='user.phone', read_only=True)
    # Récompense Club WilloBarber que le client veut utiliser sur ce RDV.
    # Null tant qu'elle n'existe pas ; porte l'id + le montant quand il faut
    # afficher le bouton "Confirmer réduction" côté dashboard coiffeur.
    pending_redemption = serializers.SerializerMethodField()

    def get_client_display_name(self, obj):
        user = obj.user
        if user.is_deleted:
            return 'Client supprimé'
        return f'{user.first_name} {user.last_name}'.strip() or user.username

    def get_loyalty_points(self, obj):
        return reservation_points(obj)

    def get_pending_redemption(self, obj):
        # Importation locale : évite une circulaire avec core.models au chargement.
        from .models import RewardRedemption

        pending = RewardRedemption.objects.filter(user_id=obj.user_id, status='pending').first()
        if not pending:
            return None
        return {'id': pending.id, 'amount_eur': float(pending.amount_eur)}

    def get_barber_name(self, obj):
        if obj.barber_fk_id and obj.barber_fk is not None:
            return obj.barber_fk.name
        return obj.barber or ''

    def to_internal_value(self, data):
        data, resolved = _preresolve_barber_id(data)
        attrs = super().to_internal_value(data)
        if resolved is not None:
            attrs['barber_fk'] = resolved
        return attrs

    def validate(self, attrs):
        return _apply_dual_barber_input(attrs, self.instance, self.context)

    def validate_parent_reservation(self, parent):
        # Lien fixé une fois pour toutes à la création, vers un RDV actif du même
        # client. 'pending_payment' est inclus pour supporter le flow book.tsx
        # qui crée les N coupes enfants en pending_payment puis laisse le webhook
        # Stripe tout flipper d'un coup (cf. confirm_reservation_payment).
        if parent is None:
            return parent
        user = self.context['request'].user
        if (
            self.instance is not None
            or parent.user_id != user.id
            or parent.parent_reservation_id
            or parent.status not in ('pending', 'confirmed', 'pending_payment')
        ):
            raise serializers.ValidationError('Réservation principale invalide.')
        return parent

    class Meta:
        model = Reservation
        fields = [
            'id',
            'user',
            'user_username',
            'client_display_name',
            'service',
            'service_name',
            'service_price',
            'service_category',
            'loyalty_points',
            'date',
            'time',
            'status',
            'payment_intent_id',
            'payment_status',
            'payment_method',
            'amount_paid',
            'child_count',
            'barber',
            'barber_id',
            'barber_name',
            'qr_code',
            'checked_in',
            'checked_in_at',
            'hidden_by_client',
            'client_phone',
            'parent_reservation',
            'refund_amount',
            'refunded_at',
            'refund_confirmed_at',
            'cancelled_at',
            'cancelled_by',
            'cancellation_reason',
            'discount_eur',
            'pending_redemption',
        ]
        # hidden_by_client ne se modifie que via PATCH /reservations/<id>/hide/
        # (propriétaire + RDV passé, cf. views.hide_reservation).
        # Les champs d'annulation ne s'écrivent que via cancellations.py.
        read_only_fields = [
            'qr_code', 'checked_in', 'checked_in_at', 'hidden_by_client',
            'refund_amount', 'refunded_at', 'refund_confirmed_at',
            'cancelled_at', 'cancelled_by', 'cancellation_reason',
            'discount_eur',
        ]


class QuickReservationSerializer(serializers.Serializer):
    first_name = serializers.CharField(max_length=150)
    phone = serializers.CharField(max_length=40)
    service_id = serializers.IntegerField()
    date = serializers.DateField()
    time = serializers.TimeField()
    barber = serializers.ChoiceField(choices=BARBER_CHOICES, required=False)
    # Rattacher le RDV au compte trouvé même si son prénom est différent.
    confirm_existing = serializers.BooleanField(default=False)

    def validate_time(self, value):
        # L'unicité du créneau porte sur l'heure exacte.
        return value.replace(second=0, microsecond=0)


class ActivationLinkSerializer(serializers.Serializer):
    email = serializers.EmailField(required=False, allow_blank=True, default='')


class ActivateAccountSerializer(serializers.Serializer):
    user_id = serializers.IntegerField()
    token = serializers.CharField(max_length=100)
    # Sert aussi de username, limité à 150 caractères.
    email = serializers.EmailField(max_length=150)
    password = serializers.CharField(max_length=128, trim_whitespace=False)


class VerifyEmailSerializer(serializers.Serializer):
    user_id = serializers.IntegerField()
    token = serializers.CharField(max_length=100)
    # Espaces de bord retirés, comme à l'inscription (RegisterSerializer).
    password = serializers.CharField(max_length=128)


class ResendVerificationSerializer(serializers.Serializer):
    email = serializers.EmailField()


class CancelReservationSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=500, required=False, allow_blank=True, default='')


class CancelByBarberSerializer(serializers.Serializer):
    reason = serializers.ChoiceField(choices=BarberCancellationLog.REASON_CHOICES)
    notes = serializers.CharField(max_length=500, required=False, allow_blank=True, default='')


class DelayReservationSerializer(serializers.Serializer):
    # Borné à ±120 min : au-delà, c'est une reprogrammation, pas un retard
    # (évite aussi de passer un RDV d'un jour à l'autre par erreur de clic).
    minutes = serializers.IntegerField(min_value=-120, max_value=120)

    def validate_minutes(self, value):
        if value == 0:
            raise serializers.ValidationError('Décalage nul.')
        return value


class ClosedPeriodSerializer(serializers.ModelSerializer):
    created_by_username = serializers.CharField(source='created_by.username', read_only=True)

    class Meta:
        model = ClosedPeriod
        fields = ['id', 'start_date', 'end_date', 'reason', 'created_by', 'created_by_username', 'created_at']
        read_only_fields = ['created_by']

    def validate(self, attrs):
        start = attrs.get('start_date', getattr(self.instance, 'start_date', None))
        end = attrs.get('end_date', getattr(self.instance, 'end_date', None))
        if start and end and end < start:
            raise serializers.ValidationError({'end_date': 'La date de fin doit être après la date de début.'})
        return attrs


class OpeningHoursSerializer(serializers.ModelSerializer):
    open_time = serializers.TimeField(format='%H:%M')
    close_time = serializers.TimeField(format='%H:%M')

    class Meta:
        model = OpeningHours
        fields = ['weekday', 'is_closed', 'open_time', 'close_time']

    def validate(self, attrs):
        if attrs.get('is_closed'):
            return attrs
        open_time = attrs.get('open_time', getattr(self.instance, 'open_time', None))
        close_time = attrs.get('close_time', getattr(self.instance, 'close_time', None))
        # 00:00 en fermeture = minuit, donc toujours après l'ouverture.
        if open_time and close_time and close_time.hour + close_time.minute and close_time <= open_time:
            raise serializers.ValidationError({'close_time': "L'heure de fermeture doit être après l'heure d'ouverture."})
        return attrs


class BarberLeaveSerializer(serializers.ModelSerializer):
    # Chantier #16 Phase 3 Commit 2 — dual-input barber (cf. ReservationSerializer).
    barber = serializers.CharField(required=False, allow_blank=True)
    barber_id = serializers.IntegerField(required=False, write_only=True, min_value=1)
    barber_name = serializers.SerializerMethodField(read_only=True)

    class Meta:
        model = BarberLeave
        fields = ['id', 'barber', 'barber_id', 'barber_name', 'start_date', 'end_date', 'reason', 'created_at']

    def get_barber_name(self, obj):
        if obj.barber_fk_id and obj.barber_fk is not None:
            return obj.barber_fk.name
        return obj.barber or ''

    def to_internal_value(self, data):
        data, resolved = _preresolve_barber_id(data)
        attrs = super().to_internal_value(data)
        if resolved is not None:
            attrs['barber_fk'] = resolved
        return attrs

    def validate(self, attrs):
        start = attrs.get('start_date', getattr(self.instance, 'start_date', None))
        end = attrs.get('end_date', getattr(self.instance, 'end_date', None))
        if start and end and end < start:
            raise serializers.ValidationError({'end_date': 'La date de fin doit être après la date de début.'})
        return _apply_dual_barber_input(attrs, self.instance, self.context)


class ReviewSerializer(serializers.ModelSerializer):
    """Commentaire client sur un RDV passé (note facultative) + réponse du barbier."""
    client_name = serializers.SerializerMethodField()
    service_name = serializers.SerializerMethodField()
    reservation_date = serializers.SerializerMethodField()
    # Chantier #16 Phase 3 Commit 2 — préfère le Barber.name (FK) à la string
    # historique quand la FK est peuplée.
    barber_name = serializers.SerializerMethodField(read_only=True)
    reply = serializers.CharField(read_only=True, allow_null=True)
    replied_at = serializers.DateTimeField(read_only=True, allow_null=True)

    class Meta:
        model = Review
        fields = [
            'id', 'rating', 'comment', 'created_at', 'updated_at', 'client_name', 'service_name',
            'reservation_date', 'reservation', 'barber_name', 'reply', 'replied_at',
        ]

    def get_client_name(self, obj):
        return f"{obj.user.first_name} {obj.user.last_name}".strip() or obj.user.username

    def get_service_name(self, obj):
        return obj.reservation.service.name if obj.reservation and obj.reservation.service else ""

    def get_reservation_date(self, obj):
        return obj.reservation.date if obj.reservation else None

    def get_barber_name(self, obj):
        reservation = obj.reservation
        if reservation is None:
            return ''
        if reservation.barber_fk_id and reservation.barber_fk is not None:
            return reservation.barber_fk.name
        return reservation.barber or ''


class WaitlistEntrySerializer(serializers.ModelSerializer):
    # Chantier #16 Phase 3 Commit 2 — dual-input barber (cf. ReservationSerializer).
    barber = serializers.CharField(required=False, allow_blank=True)
    barber_id = serializers.IntegerField(required=False, write_only=True, min_value=1)
    barber_name = serializers.SerializerMethodField(read_only=True)

    class Meta:
        model = WaitlistEntry
        fields = [
            'id', 'barber', 'barber_id', 'barber_name', 'date', 'time', 'service_name', 'created_at', 'notified_at',
            'offer_sent_at', 'offer_expires_at', 'offer_accepted_at', 'position_snapshot',
        ]
        read_only_fields = [
            'created_at', 'notified_at',
            'offer_sent_at', 'offer_expires_at', 'offer_accepted_at', 'position_snapshot',
        ]

    def get_barber_name(self, obj):
        if obj.barber_fk_id and obj.barber_fk is not None:
            return obj.barber_fk.name
        return obj.barber or ''

    def to_internal_value(self, data):
        data, resolved = _preresolve_barber_id(data)
        attrs = super().to_internal_value(data)
        if resolved is not None:
            attrs['barber_fk'] = resolved
        return attrs

    def validate(self, attrs):
        return _apply_dual_barber_input(attrs, self.instance, self.context)


class NotificationSerializer(serializers.ModelSerializer):
    # time/section/unread sont dérivés de created_at/is_read pour coller au
    # format attendu par CoiffeurNotificationsContext côté mobile, sans
    # dupliquer ces informations en base.
    time = serializers.SerializerMethodField()
    section = serializers.SerializerMethodField()
    unread = serializers.SerializerMethodField()

    class Meta:
        model = Notification
        fields = ['id', 'type', 'title', 'desc', 'data', 'time', 'section', 'unread', 'is_read', 'created_at']
        read_only_fields = ['type', 'title', 'desc', 'data', 'created_at']

    def get_time(self, obj):
        return timezone.localtime(obj.created_at).strftime('%H:%M')

    def get_section(self, obj):
        today = timezone.localtime(timezone.now()).date()
        return "AUJOURD'HUI" if timezone.localtime(obj.created_at).date() == today else 'HIER'

    def get_unread(self, obj):
        return not obj.is_read


class ClientMediaSerializer(serializers.ModelSerializer):
    class Meta:
        model = ClientMedia
        fields = [
            'id',
            'client',
            'reservation',
            'media_type',
            'cloudinary_url',
            'cloudinary_public_id',
            'caption',
            'shared_with_client',
            'created_at',
        ]
        read_only_fields = ['cloudinary_url', 'cloudinary_public_id', 'shared_with_client']


class NotificationPreferenceSerializer(serializers.ModelSerializer):
    class Meta:
        model = NotificationPreference
        fields = [
            'new_rdv_email', 'new_rdv_sms', 'new_rdv_push',
            'cancellation_email', 'cancellation_sms', 'cancellation_push',
            'new_review_email', 'new_review_sms', 'new_review_push',
            'daily_reminder_email', 'daily_reminder_sms', 'daily_reminder_push',
            'weekly_report_email', 'weekly_report_sms', 'weekly_report_push',
        ]


class PaymentCardSerializer(serializers.ModelSerializer):
    class Meta:
        model = PaymentCard
        fields = ['id', 'brand', 'last4', 'exp_month', 'exp_year', 'is_primary', 'created_at']
        read_only_fields = ['id', 'is_primary', 'created_at']