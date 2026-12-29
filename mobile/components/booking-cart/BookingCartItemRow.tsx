import React from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { Colors, Fonts } from '@/constants';
import { useLanguage } from '@/contexts/LanguageContext';
import type { BookingCartItem } from '@/types/bookingCart';
import { formatCartDate, formatCartPrice } from './format';

interface Props {
  item: BookingCartItem;
  // Absent = ligne en lecture seule (écran succès).
  onRemove?: (item: BookingCartItem) => void;
  removing?: boolean;
  // Article signalé par le backend (créneau devenu indisponible au paiement).
  highlighted?: boolean;
}

export function BookingCartItemRow({ item, onRemove, removing, highlighted }: Props) {
  const { t, language } = useLanguage();
  const beneficiary = item.beneficiary_name?.trim() || t('bookingCart.me');

  return (
    <View style={[styles.row, highlighted && styles.rowHighlighted]} testID={`booking-cart-item-${item.id}`}>
      <View style={styles.icon}>
        <Feather name="scissors" size={18} color={Colors.gold} />
      </View>

      <View style={styles.body}>
        <View style={styles.topLine}>
          <Text style={styles.service} numberOfLines={2}>
            {item.variant_name
              ? `${item.service.name} · ${item.variant_name}`
              : item.service.name}
          </Text>
          <Text style={styles.price}>{formatCartPrice(item.price_at_add)}</Text>
        </View>
        <Text style={styles.beneficiary}>
          {t('bookingCart.for')} <Text style={styles.beneficiaryName}>{beneficiary}</Text>
        </Text>
        <Text style={styles.meta}>
          {formatCartDate(item.date, language)} · {item.time} · {t('bookingCart.withBarber')} {item.barber}
        </Text>
      </View>

      {onRemove && (
        <TouchableOpacity
          style={styles.remove}
          onPress={() => onRemove(item)}
          disabled={removing}
          accessibilityRole="button"
          accessibilityLabel={t('bookingCart.remove')}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          testID={`booking-cart-remove-${item.id}`}
        >
          {removing
            ? <ActivityIndicator size="small" color={Colors.gold} />
            : <Feather name="trash-2" size={18} color="rgba(255,255,255,0.55)" />}
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: Colors.cardDark,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.06)',
    padding: 16,
    marginBottom: 12,
  },
  rowHighlighted: {
    borderColor: Colors.error,
  },
  icon: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1.5,
    borderColor: 'rgba(201,168,76,0.4)',
    backgroundColor: 'rgba(201,168,76,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1, gap: 3 },
  topLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  service: {
    flex: 1,
    fontFamily: Fonts.semiBold,
    fontSize: 18,
    color: '#FFFFFF',
  },
  price: {
    fontFamily: Fonts.bold,
    fontSize: 18,
    color: Colors.gold,
  },
  beneficiary: {
    fontSize: 13,
    color: Colors.textGray,
  },
  beneficiaryName: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
  meta: {
    fontSize: 12.5,
    color: 'rgba(255,255,255,0.55)',
  },
  remove: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
