import warnings

from rest_framework import serializers

from core.barbers import resolve_barber, string_fallback
from core.metrics import record_barber_input
from core.models import Service

from .availability import slot_problem
from .models import Cart, CartItem


class CartServiceSerializer(serializers.ModelSerializer):
    class Meta:
        model = Service
        fields = ['id', 'name', 'category', 'duration']


class CartItemSerializer(serializers.ModelSerializer):
    service = CartServiceSerializer(read_only=True)
    time = serializers.TimeField(format='%H:%M')
    # Chantier #16 Phase 3 Commit 2 — exposition lecture du barbier résolu (FK).
    # `barber` (string) reste exposé pour la compat V1 ; `barber_name` reflète
    # le nom complet du Barber quand la FK est peuplée.
    barber_name = serializers.SerializerMethodField(read_only=True)
    barber_id = serializers.IntegerField(source='barber_fk_id', read_only=True)

    class Meta:
        model = CartItem
        fields = ['id', 'service', 'barber', 'barber_id', 'barber_name', 'date', 'time', 'beneficiary_name',
                  'price_at_add', 'is_held', 'reservation_id']
        read_only_fields = fields

    def get_barber_name(self, obj):
        if obj.barber_fk_id and obj.barber_fk is not None:
            return obj.barber_fk.name
        return obj.barber or ''


class CartItemCreateSerializer(serializers.Serializer):
    service_id = serializers.PrimaryKeyRelatedField(queryset=Service.objects.all(), source='service')
    # Chantier #16 Phase 3 Commit 2 — dual-input, cf. core.serializers.
    # ChoiceField relâché : `barber_id` (prioritaire) ou `barber` (string compat V1).
    barber = serializers.CharField(required=False, allow_blank=True)
    barber_id = serializers.IntegerField(required=False, write_only=True, min_value=1)
    date = serializers.DateField()
    time = serializers.TimeField()
    beneficiary_name = serializers.CharField(max_length=100, required=False, allow_blank=True, allow_null=True)

    def validate_beneficiary_name(self, value):
        value = (value or '').strip()
        return value or None

    def validate(self, attrs):
        barber_id = attrs.pop('barber_id', None)
        barber_string = attrs.get('barber') or ''
        if barber_id is not None:
            resolved = resolve_barber(barber_id)
            if resolved is None:
                raise serializers.ValidationError({'barber_id': 'Barbier introuvable.'})
            attrs['barber_fk'] = resolved
            attrs['barber'] = string_fallback(resolved)
            record_barber_input('write', 'id')
        elif barber_string:
            resolved = resolve_barber(barber_string)
            if resolved is not None:
                attrs['barber_fk'] = resolved
            warnings.warn(
                f"CartItem barber input is a string ({barber_string!r}); migrate to barber_id",
                DeprecationWarning,
                stacklevel=2,
            )
            record_barber_input('write', 'string')
        else:
            raise serializers.ValidationError({'barber': 'barber ou barber_id requis.'})

        # Validation « statique » du créneau ; RDV existants et paniers concurrents
        # sont vérifiés par la vue, sous verrou.
        problem = slot_problem(attrs['barber'], attrs['date'], attrs['time'])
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
