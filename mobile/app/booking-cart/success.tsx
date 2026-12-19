import React, { useEffect, useRef } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useBookingCart } from '@/contexts/BookingCartContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { Colors, Fonts } from '@/constants';
import { BookingCartItemRow } from '@/components/booking-cart/BookingCartItemRow';
import { formatCartPrice } from '@/components/booking-cart/format';
import { GoldButton, MAX_CONTENT_W } from '@/components/booking-cart/ui';

export default function BookingCartSuccessScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useLanguage();
  const { lastPaidCart, clearLastPaidCart } = useBookingCart();
  const leaving = useRef(false);

  // Accès direct (URL, rafraîchissement web) sans paiement dans la session.
  useEffect(() => {
    if (!lastPaidCart && !leaving.current) router.replace('/booking-cart');
  }, [lastPaidCart, router]);

  if (!lastPaidCart) return <View style={styles.root} />;

  const goReservations = () => {
    leaving.current = true; // clearLastPaidCart ne doit pas déclencher la redirection ci-dessus
    router.dismissTo('/(tabs)/reservations');
    clearLastPaidCart();
  };

  return (
    <View style={styles.root}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 40, paddingBottom: insets.bottom + 32 }]}
      >
        <View style={styles.inner} testID="booking-cart-success">
          <View style={styles.badge}>
            <Feather name="check" size={30} color={Colors.textDark} />
          </View>
          <Text style={styles.title}>{t('bookingCart.successTitle')}</Text>
          <Text style={styles.text}>{t('bookingCart.successText')}</Text>

          <View style={styles.list}>
            {lastPaidCart.items.map((item) => (
              <BookingCartItemRow key={item.id} item={item} />
            ))}
          </View>

          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>{t('bookingCart.paidTotal')}</Text>
            <Text style={styles.totalValue}>{formatCartPrice(lastPaidCart.total_amount)}</Text>
          </View>

          <GoldButton label={t('bookingCart.myReservations')} onPress={goReservations} testID="btn-booking-cart-reservations" />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },
  content: { paddingHorizontal: 20 },
  inner: { width: '100%', maxWidth: MAX_CONTENT_W, alignSelf: 'center' },
  badge: {
    alignSelf: 'center', width: 64, height: 64, borderRadius: 32, backgroundColor: Colors.gold,
    alignItems: 'center', justifyContent: 'center', marginBottom: 20,
  },
  title: { fontFamily: Fonts.semiBold, fontSize: 32, color: '#FFFFFF', textAlign: 'center', marginBottom: 8 },
  text: { fontSize: 14, lineHeight: 20, color: Colors.textGray, textAlign: 'center', marginBottom: 28 },
  list: { marginBottom: 8 },
  totalRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.08)', paddingTop: 14, marginBottom: 24,
  },
  totalLabel: { fontSize: 11, fontWeight: '600', letterSpacing: 1.5, color: Colors.gold, textTransform: 'uppercase' },
  totalValue: { fontFamily: Fonts.bold, fontSize: 26, color: Colors.gold },
});
