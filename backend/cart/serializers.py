from rest_framework import serializers

from core.barbers import resolve_barber
from core.metrics import record_barber_input
from core.models import Service, ServiceVariant

from .availability import slot_problem
from .models import Cart, CartItem


class CartServiceSerializer(serializers.ModelSerializer):
    class Meta:
        model = Service
        fields = ['id', 'name', 'category', 'duration']


class CartItemSerializer(serializers.ModelSerializer):
    service = CartServiceSerializer(read_only=True)
    time = serializers.TimeField(format='%H:%M')
    # Chantier #16 Phase 3 Commit 4 — compat V1 lecture :
    # - `barber` (prénom) : SerializerMethodField depuis la FK, pas de champ modèle.
    # - `barber_name` : nom complet du Barber.
    # - `barber_id` : FK id.
    barber = serializers.SerializerMethodField(read_only=True)
    barber_name = serializers.SerializerMethodField(read_only=True)
    barber_id = serializers.IntegerField(source='barber_fk_id', read_only=True)
    # Chantier "service variantes V1.5" partie 2/2 — variante choisie à l'ajout.
    variant_id = serializers.IntegerField(read_only=True)
    variant_name = serializers.SerializerMethodField(read_only=True)

    class Meta:
        model = CartItem
        fields = ['id', 'service', 'barber', 'barber_id', 'barber_name',
                  'variant_id', 'variant_name',
                  'date', 'time', 'beneficiary_name',
                  'price_at_add', 'is_held', 'reservation_id']
        read_only_fields = fields

    def get_barber(self, obj):
        return obj.barber_fk.agenda_key if obj.barber_fk_id else ''

    def get_barber_name(self, obj):
        return obj.barber_fk.name if obj.barber_fk_id else ''

    def get_variant_name(self, obj):
        return obj.variant.name if obj.variant_id else ''


class CartItemCreateSerializer(serializers.Serializer):
    service_id = serializers.PrimaryKeyRelatedField(queryset=Service.objects.all(), source='service')
    # Chantier #16 Phase 3 Commit 4 — strict barber_id en entrée.
    barber_id = serializers.IntegerField(required=False, write_only=True, min_value=1)
    # Chantier "service variantes V1.5" partie 2/2 — variante optionnelle ; la
    # cohérence `variant.service == service` est vérifiée dans validate().
    variant_id = serializers.IntegerField(required=False, allow_null=True, write_only=True, min_value=1)
    date = serializers.DateField()
    time = serializers.TimeField()
    beneficiary_name = serializers.CharField(max_length=100, required=False, allow_blank=True, allow_null=True)

    def validate_beneficiary_name(self, value):
        value = (value or '').strip()
        return value or None

    def validate(self, attrs):
        barber_id = attrs.pop('barber_id', None)
        if barber_id is None:
            raise serializers.ValidationError({'barber_id': 'barber_id requis.'})
        resolved = resolve_barber(barber_id)
        if resolved is None:
            raise serializers.ValidationError({'barber_id': 'Barbier introuvable.'})
        attrs['barber_fk'] = resolved
        record_barber_input('write', 'id')

        variant_id = attrs.pop('variant_id', None)
        if variant_id in (None, ''):
            attrs['variant'] = None
        else:
            variant = ServiceVariant.objects.filter(pk=variant_id, is_active=True).first()
            if variant is None:
                raise serializers.ValidationError({'variant_id': 'Variante introuvable ou désactivée.'})
            if variant.service_id != attrs['service'].id:
                raise serializers.ValidationError({'variant_id': 'La variante ne correspond pas au service.'})
            attrs['variant'] = variant

        # Validation « statique » du créneau ; RDV existants et paniers concurrents
        # sont vérifiés par la vue, sous verrou.
        problem = slot_problem(resolved, attrs['date'], attrs['time'])
        if problem:
            raise serializers.ValidationError({'slot': problem})
        return attrs


class CartSerializer(serializers.ModelSerializer):
    items = CartItemSerializer(many=True, read_only=True)
    total_amount = serializers.SerializerMethodField()

    class Meta:
        model = Cart
        fields = ['id', 'status', 'created_at', 'expires_at', 'total_amount', 'items']
        read_only_fields = fields

    def get_total_amount(self, cart):
        # Figé au checkout (montant envoyé à Stripe) ; sinon recalculé à la volée.
        total = cart.total_amount if cart.total_amount is not None else cart.compute_total()
        return f"{total:.2f}"
