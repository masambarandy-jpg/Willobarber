import React, { useCallback } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import Svg, { Line, Path, Rect } from 'react-native-svg';
import { useAuth } from '@/hooks/useAuth';
import { useBookingCart } from '@/contexts/BookingCartContext';
import { useLanguage } from '@/contexts/LanguageContext';

// Icône « presse-papiers » du header d'accueil : panier de réservations
// multi-prestations (distincte du sac boutique et du calendrier de l'onglet Réserver).
export function BookingCartHeaderButton() {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  const { itemCount, refresh } = useBookingCart();
  const { t } = useLanguage();

  // Badge à jour à chaque retour sur l'accueil (ajout, expiration…).
  useFocusEffect(
    useCallback(() => {
      if (isAuthenticated) refresh();
    }, [isAuthenticated, refresh])
  );

  if (!isAuthenticated) return null;

  return (
    <TouchableOpacity
      style={styles.btn}
      onPress={() => router.push('/booking-cart')}
      accessibilityRole="button"
      accessibilityLabel={t('bookingCart.headerA11y')}
      testID="btn-booking-cart"
    >
      <Svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1"
           strokeLinecap="round" strokeLinejoin="round">
        {/* Presse-papiers listé : « mes RDV en attente » — distinct du calendrier
            de l'onglet Réserver et du sac du panier boutique. */}
        <Path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
        <Rect x="8" y="2" width="8" height="4" rx="1" ry="1" />
        <Line x1="9" y1="11" x2="16" y2="11" />
        <Line x1="9" y1="15" x2="16" y2="15" />
        <Line x1="9" y1="19" x2="13" y2="19" />
      </Svg>
      {itemCount > 0 && (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{itemCount > 9 ? '9+' : itemCount}</Text>
        </View>
      )}
    </TouchableOpacity>
  );
}

// Mêmes dimensions que cartIconBtn / cartBadge de l'accueil.
const styles = StyleSheet.create({
  btn: { position: 'relative', width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  badge: {
    position: 'absolute', top: -4, right: -6, backgroundColor: '#C9A84C', borderRadius: 8,
    minWidth: 16, height: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3,
  },
  badgeText: { fontSize: 9, fontWeight: '700', color: '#1A1208' },
});
