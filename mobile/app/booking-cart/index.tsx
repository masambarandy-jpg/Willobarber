import React, { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@/hooks/useAuth';
import { useAuthModal } from '@/contexts/AuthModalContext';
import { useBookingCart } from '@/contexts/BookingCartContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { Colors, Fonts } from '@/constants';
import { apiErrorMessage } from '@/services/api';
import { goBackOr } from '@/services/navigation';
import type { BookingCartItem } from '@/types/bookingCart';
import { BookingCartItemRow } from '@/components/booking-cart/BookingCartItemRow';
import { formatCartPrice, itemsLabel } from '@/components/booking-cart/format';
import {
  GoldButton, MAX_CONTENT_W, NoticeBanner, OutlineButton, ScreenHeader, notify,
} from '@/components/booking-cart/ui';

export default function BookingCartScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { isAuthenticated } = useAuth();
  const { showLoginModal } = useAuthModal();
  const { t } = useLanguage();
  const {
    cart, loading, error, notice, paymentInFlight, refresh, removeItem, cancel, dismissNotice,
  } = useBookingCart();
  const [removingId, setRemovingId] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh])
  );

  const goBooking = () => {
    dismissNotice();
    router.dismissTo('/(tabs)/book');
  };
  const goReservations = () => {
    dismissNotice();
    router.dismissTo('/(tabs)/reservations');
  };

  const handleRemove = async (item: BookingCartItem) => {
    setRemovingId(item.id);
    try {
      await removeItem(item.id);
    } catch (e) {
      notify(t('bookingCart.errorTitle'), apiErrorMessage(e, t('bookingCart.genericError')));
      refresh();
    } finally {
      setRemovingId(null);
    }
  };

  const handleCancelPayment = async () => {
    setCancelling(true);
    try {
      await cancel();
    } catch (e) {
      notify(t('bookingCart.errorTitle'), apiErrorMessage(e, t('bookingCart.genericError')));
      refresh();
    } finally {
      setCancelling(false);
    }
  };

  const noticeBanner = notice === 'expired' ? (
    <NoticeBanner
      text={t('bookingCart.expiredNotice')}
      actionLabel={t('bookingCart.newBooking')}
      onAction={goBooking}
      onDismiss={dismissNotice}
    />
  ) : notice === 'closed' ? (
    <NoticeBanner
      tone="info"
      text={t('bookingCart.closedNotice')}
      actionLabel={t('bookingCart.myReservations')}
      onAction={goReservations}
      onDismiss={dismissNotice}
    />
  ) : null;

  let body: React.ReactNode;
  let footer: React.ReactNode = null;

  if (!isAuthenticated) {
    body = (
      <CenteredState icon="lock" title={t('bookingCart.loginPrompt')}>
        <GoldButton label={t('bookingCart.login')} onPress={() => showLoginModal(() => refresh(), t('bookingCart.loginPrompt'))} />
      </CenteredState>
    );
  } else if (!cart && loading) {
    body = <View style={styles.center}><ActivityIndicator color={Colors.gold} size="large" /></View>;
  } else if (!cart) {
    body = (
      <CenteredState icon="wifi-off" title={error ? t('bookingCart.loadError') : ''}>
        <GoldButton label={t('bookingCart.retry')} onPress={() => refresh()} />
      </CenteredState>
    );
  } else if (cart.status === 'checkout' && !paymentInFlight) {
    // App relancée pendant un paiement : le contexte rafraîchit toutes les 3 s.
    body = (
      <CenteredState title={t('bookingCart.pendingText')} spinner testID="booking-cart-pending">
        <OutlineButton
          label={cancelling ? '…' : t('bookingCart.cancelPayment')}
          onPress={handleCancelPayment}
          disabled={cancelling}
          testID="btn-cancel-booking-cart-payment"
        />
      </CenteredState>
    );
  } else if (cart.items.length === 0) {
    body = (
      <CenteredState icon="scissors" title={t('bookingCart.emptyTitle')} text={t('bookingCart.emptyText')} testID="booking-cart-empty">
        <GoldButton label={t('bookingCart.backToBooking')} onPress={goBooking} testID="btn-back-to-booking" />
      </CenteredState>
    );
  } else {
    const holdElapsed = !!cart.expires_at && new Date(cart.expires_at).getTime() < Date.now();
    body = cart.items.map((item) => (
      <BookingCartItemRow
        key={item.id}
        item={item}
        onRemove={handleRemove}
        removing={removingId === item.id}
      />
    ));
    footer = (
      <View style={[styles.footer, { paddingBottom: insets.bottom + 16 }]}>
        <View style={styles.footerInner}>
          <View style={styles.recapRow}>
            <Text style={styles.recapLabel}>{t('bookingCart.itemsLabel')}</Text>
            <Text style={styles.recapValue}>{itemsLabel(cart.items.length, t)}</Text>
          </View>
          <View style={styles.recapRow}>
            <Text style={styles.totalLabel}>{t('bookingCart.total')}</Text>
            <Text style={styles.totalValue} testID="booking-cart-total">{formatCartPrice(cart.total_amount)}</Text>
          </View>
          <GoldButton
            label={t('bookingCart.checkoutCta')}
            onPress={() => router.push('/booking-cart/checkout')}
            disabled={cart.items.length === 0 || removingId !== null}
            testID="btn-booking-cart-checkout"
            style={{ marginTop: 14 }}
          />
          <Text style={styles.holdHint}>
            {holdElapsed ? t('bookingCart.holdExpiredHint') : t('bookingCart.holdHint')}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <ScreenHeader title={t('bookingCart.title')} onBack={() => goBackOr('/(tabs)')} />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        <View style={styles.inner}>
          {noticeBanner}
          {body}
        </View>
      </ScrollView>
      {footer}
    </View>
  );
}

function CenteredState({
  icon, title, text, spinner, children, testID,
}: {
  icon?: React.ComponentProps<typeof Feather>['name'];
  title: string;
  text?: string;
  spinner?: boolean;
  children?: React.ReactNode;
  testID?: string;
}) {
  return (
    <View style={styles.state} testID={testID}>
      {spinner
        ? <ActivityIndicator color={Colors.gold} size="large" style={{ marginBottom: 18 }} />
        : icon && (
          <View style={styles.stateIcon}>
            <Feather name={icon} size={26} color={Colors.gold} />
          </View>
        )}
      {!!title && <Text style={styles.stateTitle}>{title}</Text>}
      {text ? <Text style={styles.stateText}>{text}</Text> : null}
      <View style={styles.stateActions}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 24, flexGrow: 1 },
  inner: { width: '100%', maxWidth: MAX_CONTENT_W, alignSelf: 'center', flexGrow: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 60 },

  state: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 48, paddingHorizontal: 12 },
  stateIcon: {
    width: 64, height: 64, borderRadius: 32, borderWidth: 1.5, borderColor: 'rgba(201,168,76,0.4)',
    backgroundColor: 'rgba(201,168,76,0.08)', alignItems: 'center', justifyContent: 'center', marginBottom: 18,
  },
  stateTitle: { fontFamily: Fonts.semiBold, fontSize: 24, color: '#FFFFFF', textAlign: 'center', marginBottom: 8 },
  stateText: { fontSize: 14, lineHeight: 20, color: Colors.textGray, textAlign: 'center', maxWidth: 340 },
  stateActions: { marginTop: 24, width: '100%', maxWidth: 320 },

  footer: {
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.08)',
    backgroundColor: 'rgba(13,12,10,0.95)',
    paddingHorizontal: 20,
    paddingTop: 16,
  },
  footerInner: { width: '100%', maxWidth: MAX_CONTENT_W, alignSelf: 'center' },
  recapRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 3 },
  recapLabel: { fontSize: 13, color: Colors.textGray },
  recapValue: { fontSize: 13, color: '#FFFFFF' },
  totalLabel: {
    fontSize: 11, fontWeight: '600', letterSpacing: 1.5, color: Colors.gold, textTransform: 'uppercase',
  },
  totalValue: { fontFamily: Fonts.bold, fontSize: 28, color: Colors.gold },
  holdHint: { fontSize: 12, color: Colors.textGray, textAlign: 'center', marginTop: 10 },
});
