import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View,
} from 'react-native';
import { fmtPrice, ACOMPTE_FIXE } from '@/components/booking/data';
import { formatSavedCard } from '@/components/booking/Step4Payment';
import { StripeCardField } from '@/components/booking/StripeCardField';
import type { CardInputDetails, StripeCardFieldHandle } from '@/components/booking/StripeCardField.types';
import { useIsTablet } from '@/components/client/useIsTablet';
import { NotificationToast, type ToastData } from '@/components/NotificationToast';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/hooks/useAuth';
import {
  apiErrorMessage, apiErrorStatus, paymentMethodsApi, paymentsApi,
  type PaymentIntentResponse, type ReservationPaymentType,
} from '@/services/api';
import type { Reservation, SavedPaymentMethod } from '@/types';

const GOLD = '#C9A14D';
const ERROR = '#C0392B';

export type WilloPaymentRequest = { reservation: Reservation; type: ReservationPaymentType };

type Props = {
  request: WilloPaymentRequest;
  /** Fermé sans payer. */
  onCancel: () => void;
  onPaid: (reservationId: number) => void;
};

/** Paiement d'une pré-réservation Willo. À monter seulement quand un paiement est demandé. */
export function WilloPaymentSheet({ request: { reservation, type }, onCancel, onPaid }: Props) {
  const { t } = useLanguage();
  const { user } = useAuth();
  const isTablet = useIsTablet();
  const cardFieldRef = useRef<StripeCardFieldHandle>(null);
  // Paiement déjà ouvert : un nouvel essai le réutilise, pour ne pas débiter deux fois.
  const intentRef = useRef<PaymentIntentResponse | null>(null);
  const [savedCards, setSavedCards] = useState<SavedPaymentMethod[]>([]);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null); // null = nouvelle carte
  const [cardDetails, setCardDetails] = useState<CardInputDetails>();
  const [paying, setPaying] = useState(false);
  const [toast, setToast] = useState<ToastData | null>(null);

  useEffect(() => {
    let cancelled = false;
    paymentMethodsApi
      .list()
      .then((cards) => {
        if (cancelled || !cards.length) return;
        setSavedCards(cards);
        setSelectedCardId(cards[0].id);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Indicatif : le montant débité est calculé par le backend.
  const price = Number(reservation.service_price) || 0;
  const amount = fmtPrice(type === 'full' ? price : ACOMPTE_FIXE);

  const errorMessage = (e: unknown): string => {
    const code = (e as { response?: { data?: { code?: string } } })?.response?.data?.code;
    if (code === 'reservation_not_payable') return t('willo.payment.expired');
    if (apiErrorStatus(e) !== undefined) return apiErrorMessage(e, t('willo.payment.failed'));
    return e instanceof Error && e.message ? e.message : t('willo.payment.failed');
  };

  const pay = async () => {
    if (paying) return;
    if (!selectedCardId && !cardDetails?.complete) {
      setToast({ message: t('step4.cardIncomplete'), color: ERROR });
      return;
    }
    setPaying(true);
    const savedPaymentMethodId = selectedCardId ?? undefined;
    try {
      const intent =
        intentRef.current ?? (await paymentsApi.createReservationPayment(reservation.id, type, savedPaymentMethodId));
      if (intent.status !== 'succeeded') {
        intentRef.current = intent;
        if (!cardFieldRef.current) throw new Error(t('willo.payment.failed'));
        await cardFieldRef.current.confirm(intent.clientSecret, {
          cardForm: {
            prenom: user?.first_name ?? '',
            nom: user?.last_name ?? '',
            email: user?.email ?? '',
            phone: user?.phone ?? '',
            cardNumber: '',
            expiry: '',
            cvc: '',
          },
          savedPaymentMethodId,
        });
      }
    } catch (e) {
      setToast({ message: errorMessage(e), color: ERROR });
      setPaying(false);
      return;
    }
    onPaid(reservation.id);
  };

  const close = () => {
    if (!paying) onCancel();
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={close}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.overlay, isTablet && styles.overlayTablet]}>
          <View style={[styles.sheet, isTablet && styles.sheetTablet]} testID="willo-payment-sheet">
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <Text style={styles.title} accessibilityRole="header">
                {t(type === 'full' ? 'willo.payment.titleFull' : 'willo.payment.titleDeposit')}
              </Text>
              <Text style={styles.subtitle}>
                {reservation.service_name} · {amount}
              </Text>
              {type === 'deposit' && (
                <Text style={styles.hint}>
                  {t('willo.payment.balance').replace('{amount}', fmtPrice(Math.max(price - ACOMPTE_FIXE, 0)))}
                </Text>
              )}

              {savedCards.length > 0 && (
                <View style={styles.options}>
                  {savedCards.map((card) => (
                    <CardOption
                      key={card.id}
                      label={formatSavedCard(card, t('step4.savedCardExp'))}
                      selected={selectedCardId === card.id}
                      disabled={paying}
                      onPress={() => setSelectedCardId(card.id)}
                    />
                  ))}
                  <CardOption
                    label={t('step4.useNewCard')}
                    selected={selectedCardId === null}
                    disabled={paying}
                    onPress={() => setSelectedCardId(null)}
                  />
                </View>
              )}
              {/* Toujours monté : Stripe en a besoin pour le 3DS d'une carte enregistrée. */}
              <View style={!selectedCardId && styles.cardForm}>
                <StripeCardField
                  ref={cardFieldRef}
                  incompleteMessage={t('step4.cardIncomplete')}
                  onChange={setCardDetails}
                  hideForm={!!selectedCardId}
                />
              </View>

              <Pressable
                onPress={pay}
                disabled={paying}
                accessibilityRole="button"
                accessibilityState={{ disabled: paying, busy: paying }}
                style={[styles.payBtn, paying && styles.disabled]}
                testID="willo-payment-submit"
              >
                {paying ? (
                  <ActivityIndicator color="#1A1200" />
                ) : (
                  <Text style={styles.payText}>{t('willo.payment.pay').replace('{amount}', amount)}</Text>
                )}
              </Pressable>
              <Pressable
                onPress={close}
                disabled={paying}
                accessibilityRole="button"
                style={[styles.cancelBtn, paying && styles.disabled]}
                testID="willo-payment-cancel"
              >
                <Text style={styles.cancelText}>{t('common.cancel')}</Text>
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>
      {/* Dans la modale : le toast du chat serait caché derrière. */}
      <NotificationToast toast={toast} onHide={() => setToast(null)} />
    </Modal>
  );
}

function CardOption({ label, selected, disabled, onPress }: {
  label: string;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      style={[styles.option, selected && styles.optionSelected]}
    >
      <View style={[styles.radio, selected && styles.radioSelected]} />
      <Text style={styles.optionText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  overlayTablet: { justifyContent: 'center', alignItems: 'center' },
  sheet: {
    backgroundColor: '#1A1A1A',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderColor: '#2E2E2E',
    padding: 24,
    paddingBottom: Platform.OS === 'ios' ? 40 : 24,
    maxHeight: '85%',
  },
  sheetTablet: { borderRadius: 24, width: '90%', maxWidth: 480, paddingBottom: 24 },
  title: { color: '#FFFFFF', fontSize: 20, fontWeight: '600', marginBottom: 6 },
  subtitle: { color: '#EFEFEF', fontSize: 15 },
  hint: { color: '#9A9A9A', fontSize: 13, marginTop: 4 },
  options: { marginTop: 18, gap: 8 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#333',
  },
  optionSelected: { borderColor: GOLD },
  optionText: { color: '#EFEFEF', fontSize: 14, flexShrink: 1 },
  radio: { width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, borderColor: '#666' },
  radioSelected: { borderWidth: 5, borderColor: GOLD },
  cardForm: { marginTop: 18 },
  payBtn: {
    height: 48,
    borderRadius: 999,
    backgroundColor: GOLD,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 20,
  },
  payText: { color: '#1A1200', fontSize: 15, fontWeight: '700' },
  cancelBtn: { height: 44, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  cancelText: { color: '#9A9A9A', fontSize: 14, fontWeight: '600' },
  disabled: { opacity: 0.5 },
});
