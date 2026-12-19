import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@/hooks/useAuth';
import { useBookingCart } from '@/contexts/BookingCartContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { Colors, Fonts } from '@/constants';
import { apiErrorMessage, apiErrorStatus, paymentMethodsApi } from '@/services/api';
import { goBackOr } from '@/services/navigation';
import type { SavedPaymentMethod } from '@/types';
import { StripeCardField } from '@/components/booking/StripeCardField';
import type { CardInputDetails, StripeCardFieldHandle } from '@/components/booking/StripeCardField.types';
import type { CardForm } from '@/components/booking/data';
import { formatCartPrice, itemsLabel } from '@/components/booking-cart/format';
import {
  GoldButton, MAX_CONTENT_W, OutlineButton, ScreenHeader, notify,
} from '@/components/booking-cart/ui';

type Phase = 'idle' | 'paying' | 'confirming' | 'timeout' | 'error';

const BRAND_LABELS: Record<string, string> = { visa: 'Visa', mastercard: 'Mastercard', amex: 'Amex' };

export default function BookingCartCheckoutScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const { t } = useLanguage();
  const {
    cart, paymentInFlight, refresh, checkout, cancel, waitForPaid, endPayment,
  } = useBookingCart();

  const [savedCards, setSavedCards] = useState<SavedPaymentMethod[]>([]);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null); // null = nouvelle carte
  const [cardDetails, setCardDetails] = useState<CardInputDetails>();
  const [phase, setPhase] = useState<Phase>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const cardFieldRef = useRef<StripeCardFieldHandle>(null);
  // PaymentIntent déjà créé par /checkout/ : un nouvel essai le réutilise
  // (le panier reste « checkout » côté serveur, un 2e /checkout/ serait refusé).
  const intentRef = useRef<{ clientSecret: string; cartId: number } | null>(null);
  const succeeded = useRef(false);

  const cardForm: CardForm = useMemo(() => ({
    prenom: user?.first_name ?? '',
    nom: user?.last_name ?? '',
    email: user?.email ?? '',
    phone: user?.phone ?? '',
    cardNumber: '', expiry: '', cvc: '',
  }), [user]);

  // Cartes enregistrées : la plus récente présélectionnée ; aucune → nouvelle carte.
  useEffect(() => {
    let cancelled = false;
    paymentMethodsApi.list()
      .then((cards) => {
        if (cancelled || !cards.length) return;
        setSavedCards(cards);
        setSelectedCardId(cards[0].id);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Quitter l'écran sans succès : le contexte reprend le suivi du panier
  // (écran « paiement en cours » si un PaymentIntent est ouvert).
  useEffect(() => () => {
    if (!succeeded.current) endPayment();
  }, [endPayment]);

  // Panier déjà en paiement ailleurs (app relancée, autre appareil) → écran panier.
  const foreignCheckout = cart?.status === 'checkout' && !paymentInFlight && !intentRef.current;
  useEffect(() => {
    if (foreignCheckout) router.replace('/booking-cart');
  }, [foreignCheckout, router]);

  const busy = phase === 'paying' || phase === 'confirming';
  const total = cart ? formatCartPrice(cart.total_amount) : '';

  const finishPaid = async () => {
    succeeded.current = true;
    endPayment();
    router.replace('/booking-cart/success');
    refresh();
  };

  const awaitConfirmation = async (cartId: number, attempts?: number) => {
    setPhase('confirming');
    const result = await waitForPaid(cartId, attempts);
    if (result === 'paid') await finishPaid();
    else setPhase('timeout');
  };

  const handlePay = async () => {
    if (busy) return;
    if (!selectedCardId && !cardDetails?.complete) {
      setErrorMsg(t('step4.cardIncomplete'));
      return;
    }
    setErrorMsg(null);
    setPhase('paying');
    const savedPaymentMethodId = selectedCardId ?? undefined;

    try {
      let intent = intentRef.current;
      if (!intent) {
        const res = await checkout({ paymentMethodId: savedPaymentMethodId });
        if (res.status === 'succeeded') {
          // Carte enregistrée sans 3DS : panier déjà payé côté serveur.
          await finishPaid();
          return;
        }
        intent = { clientSecret: res.client_secret, cartId: res.cart.id };
        intentRef.current = intent;
      }
      if (!cardFieldRef.current) throw new Error(t('bookingCart.genericError'));
      await cardFieldRef.current.confirm(intent.clientSecret, { cardForm, savedPaymentMethodId });
      await awaitConfirmation(intent.cartId);
    } catch (e: any) {
      const status = apiErrorStatus(e);
      if (status === 409) {
        // Créneau devenu indisponible ou paiement déjà en cours : retour au panier.
        notify(t('bookingCart.slotTakenTitle'), apiErrorMessage(e, t('bookingCart.genericError')));
        endPayment();
        router.replace('/booking-cart');
        return;
      }
      const message = status !== undefined
        ? apiErrorMessage(e, t('bookingCart.genericError'))
        : e?.message || t('bookingCart.genericError');
      setErrorMsg(message);
      setPhase('error');
    }
  };

  const handleCancelPayment = async () => {
    setPhase('paying');
    try {
      await cancel();
      intentRef.current = null;
      router.replace('/booking-cart');
    } catch (e) {
      setErrorMsg(apiErrorMessage(e, t('bookingCart.genericError')));
      setPhase('error');
    }
  };

  if (!cart || cart.items.length === 0) {
    return (
      <View style={styles.root}>
        <ScreenHeader title={t('bookingCart.paymentTitle')} onBack={() => goBackOr('/booking-cart')} />
        <View style={styles.center}>
          {!cart || succeeded.current
            ? <ActivityIndicator color={Colors.gold} size="large" />
            : <OutlineButton label={t('bookingCart.backToCart')} onPress={() => router.replace('/booking-cart')} />}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <ScreenHeader
        title={t('bookingCart.paymentTitle')}
        onBack={busy ? undefined : () => goBackOr('/booking-cart')}
      />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
      >
        <View style={styles.inner}>
          <Text style={styles.subtitle}>{t('bookingCart.paymentSubtitle')}</Text>

          <View style={styles.card}>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>{itemsLabel(cart.items.length, t)}</Text>
              <Text style={styles.summaryTotal} testID="booking-cart-checkout-total">{total}</Text>
            </View>
          </View>

          {phase === 'confirming' || phase === 'timeout' ? (
            <View style={[styles.card, styles.statusCard]} testID="booking-cart-confirming">
              {phase === 'confirming' ? (
                <>
                  <ActivityIndicator color={Colors.gold} size="large" />
                  <Text style={styles.statusText}>{t('bookingCart.confirming')}</Text>
                </>
              ) : (
                <>
                  <Text style={styles.statusText}>{t('bookingCart.timeout')}</Text>
                  <GoldButton
                    label={t('bookingCart.refresh')}
                    onPress={() => intentRef.current && awaitConfirmation(intentRef.current.cartId, 3)}
                    style={styles.fullWidth}
                  />
                  <OutlineButton
                    label={t('bookingCart.myReservations')}
                    onPress={() => router.dismissTo('/(tabs)/reservations')}
                    style={styles.fullWidth}
                  />
                </>
              )}
            </View>
          ) : (
            <>
              <View style={styles.card}>
                {savedCards.length > 0 && (
                  <View style={styles.options}>
                    {savedCards.map((c) => (
                      <OptionRow
                        key={c.id}
                        on={selectedCardId === c.id}
                        disabled={busy}
                        onPress={() => setSelectedCardId(c.id)}
                        label={`${t('bookingCart.paySaved')} (${BRAND_LABELS[c.brand] ?? c.brand} •••• ${c.last4})`}
                        testID="booking-cart-saved-card"
                      />
                    ))}
                    <OptionRow
                      on={selectedCardId === null}
                      disabled={busy}
                      onPress={() => setSelectedCardId(null)}
                      label={t('bookingCart.payNew')}
                      testID="booking-cart-new-card"
                    />
                  </View>
                )}
                {/* Toujours monté : instance Stripe requise aussi pour le 3DS d'une carte enregistrée. */}
                <StripeCardField
                  ref={cardFieldRef}
                  incompleteMessage={t('step4.cardIncomplete')}
                  onChange={setCardDetails}
                  hideForm={!!selectedCardId}
                />
              </View>

              {phase === 'error' && errorMsg ? (
                <View style={styles.errorBox} testID="booking-cart-payment-error">
                  <Text style={styles.errorTitle}>{t('bookingCart.paymentErrorTitle')}</Text>
                  <Text style={styles.errorText}>{errorMsg}</Text>
                </View>
              ) : errorMsg ? (
                <Text style={styles.inlineError}>{errorMsg}</Text>
              ) : null}

              <GoldButton
                label={phase === 'paying'
                  ? t('bookingCart.paying')
                  : phase === 'error' ? t('bookingCart.retry') : `${t('bookingCart.payCta')} ${total}`}
                onPress={handlePay}
                loading={phase === 'paying'}
                testID="btn-booking-cart-pay"
              />
              {phase === 'error' && intentRef.current && (
                <OutlineButton
                  label={t('bookingCart.cancelPayment')}
                  onPress={handleCancelPayment}
                  style={{ marginTop: 12 }}
                />
              )}
              <Text style={styles.holdHint}>{t('bookingCart.holdHint')}</Text>
            </>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

function OptionRow({
  on, label, onPress, disabled, testID,
}: { on: boolean; label: string; onPress: () => void; disabled?: boolean; testID?: string }) {
  return (
    <TouchableOpacity
      style={[styles.option, on && styles.optionOn]}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.85}
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      testID={testID}
    >
      <View style={[styles.radio, on && styles.radioOn]}>{on && <View style={styles.radioDot} />}</View>
      <Text style={styles.optionText}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 20, paddingTop: 20 },
  inner: { width: '100%', maxWidth: MAX_CONTENT_W, alignSelf: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  subtitle: { fontSize: 13, lineHeight: 19, color: Colors.textGray, marginBottom: 16 },
  card: { backgroundColor: Colors.cardDark, borderRadius: 16, padding: 18, marginBottom: 16 },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  summaryLabel: { fontSize: 14, color: '#FFFFFF' },
  summaryTotal: { fontFamily: Fonts.bold, fontSize: 28, color: Colors.gold },
  options: { gap: 8, marginBottom: 16 },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13, paddingHorizontal: 14,
    borderRadius: 12, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.08)', backgroundColor: 'rgba(255,255,255,0.03)',
  },
  optionOn: { borderColor: Colors.gold, backgroundColor: 'rgba(201,168,76,0.08)' },
  optionText: { flex: 1, fontSize: 14, fontWeight: '500', color: '#FFFFFF' },
  radio: {
    width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.35)',
    alignItems: 'center', justifyContent: 'center',
  },
  radioOn: { borderColor: Colors.gold },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: Colors.gold },
  statusCard: { alignItems: 'center', gap: 16, paddingVertical: 28 },
  statusText: { fontSize: 14, lineHeight: 20, color: '#FFFFFF', textAlign: 'center' },
  fullWidth: { alignSelf: 'stretch' },
  errorBox: {
    backgroundColor: 'rgba(192,57,43,0.12)', borderWidth: 1, borderColor: 'rgba(192,57,43,0.4)',
    borderRadius: 12, padding: 14, marginBottom: 16,
  },
  errorTitle: { fontSize: 14, fontWeight: '700', color: '#E57373', marginBottom: 4 },
  errorText: { fontSize: 13, lineHeight: 18, color: '#FFFFFF' },
  inlineError: { fontSize: 13, color: '#E57373', marginBottom: 12 },
  holdHint: { fontSize: 12, color: Colors.textGray, textAlign: 'center', marginTop: 12 },
});
