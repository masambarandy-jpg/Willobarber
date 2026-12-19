from rest_framework import serializers

from core.models import BARBER_CHOICES, Service

from .availability import slot_problem
from .models import Cart, CartItem


class CartServiceSerializer(serializers.ModelSerializer):
    class Meta:
        model = Service
        fields = ['id', 'name', 'category', 'duration']


class CartItemSerializer(serializers.ModelSerializer):
    service = CartServiceSerializer(read_only=True)
    time = serializers.TimeField(format='%H:%M')

    class Meta:
        model = CartItem
        fields = ['id', 'service', 'barber', 'date', 'time', 'beneficiary_name',
                  'price_at_add', 'is_held', 'reservation_id']
        read_only_fields = fields


class CartItemCreateSerializer(serializers.Serializer):
    service_id = serializers.PrimaryKeyRelatedField(queryset=Service.objects.all(), source='service')
    barber = serializers.ChoiceField(choices=BARBER_CHOICES)
    date = serializers.DateField()
    time = serializers.TimeField()
    beneficiary_name = serializers.CharField(max_length=100, required=False, allow_blank=True, allow_null=True)

    def validate_beneficiary_name(self, value):
        value = (value or '').strip()
        return value or None

    def validate(self, attrs):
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
