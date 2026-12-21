import React, { memo, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { format, parseISO } from 'date-fns';
import { enGB, fr, nlBE } from 'date-fns/locale';
import { useLanguage } from '@/contexts/LanguageContext';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import type { Language } from '@/i18n/translations';
import { reservationsApi } from '@/services/api';
import type { WilloReservationCreatedAction } from '@/services/willo';
import type { Reservation } from '@/types';

const DATE_LOCALES = { fr, nl: nlBE, en: enGB } as const;

type Props = {
  action: WilloReservationCreatedAction;
  /** Payé depuis cette carte : affiché tout de suite, sans attendre le webhook Stripe. */
  paid?: boolean;
  onPayDeposit: (reservation: Reservation) => void;
  onPayFull: (reservation: Reservation) => void;
};

function ActionCardBase({ action, ...payment }: Props) {
  switch (action.type) {
    case 'reservation_created':
      return <ReservationCard reservationId={action.reservation_id} {...payment} />;
    default:
      return null; // type inconnu : rien à afficher
  }
}

// Callbacks ignorés : l'écran de chat les garde stables.
export const ActionCard = memo(
  ActionCardBase,
  (prev, next) =>
    prev.action.type === next.action.type &&
    prev.action.reservation_id === next.action.reservation_id &&
    prev.paid === next.paid,
);

// ─── Réservation créée par Willo (pending_payment) ───────────────────────────

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; reservation: Reservation }
  | { status: 'error' };

function formatDate(date: string, language: Language): string {
  try {
    const label = format(parseISO(date), 'EEEE d MMMM', { locale: DATE_LOCALES[language] });
    return label.charAt(0).toUpperCase() + label.slice(1);
  } catch {
    return date;
  }
}

function formatTime(time: string | undefined, language: Language): string {
  if (!time) return '';
  const hhmm = time.slice(0, 5);
  return language === 'fr' ? hhmm.replace(':', 'h') : hhmm;
}

function formatPrice(price: string | undefined): string | null {
  const value = Number(price);
  if (!price || !Number.isFinite(value)) return null;
  return Number.isInteger(value) ? `${value} €` : `${value.toFixed(2).replace('.', ',')} €`;
}

function ReservationCard({ reservationId, paid, onPayDeposit, onPayFull }: Omit<Props, 'action'> & { reservationId: number }) {
  const { t, language } = useLanguage();
  const [state, setState] = useState<LoadState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    reservationsApi
      .get(reservationId)
      .then((reservation) => {
        if (!cancelled) setState({ status: 'ready', reservation });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [reservationId]);

  if (state.status === 'loading') return <ReservationCardSkeleton />;

  if (state.status === 'error') {
    return (
      <View style={styles.card}>
        <Text style={styles.kicker}>{t('willo.action.reservation.kicker')}</Text>
        <Text style={styles.details}>{t('willo.action.reservation.loadError')}</Text>
      </View>
    );
  }

  const { reservation } = state;
  const payable = reservation.status === 'pending_payment' && !paid;
  const confirmed = paid || reservation.status === 'pending' || reservation.status === 'confirmed';
  const price = formatPrice(reservation.service_price);
  const when = [formatDate(reservation.date, language), formatTime(reservation.time ?? reservation.start_time, language)]
    .filter(Boolean)
    .join(' · ');
  const who = [t('willo.action.reservation.with').replace('{name}', reservation.barber), price]
    .filter(Boolean)
    .join(' · ');

  return (
    <View style={styles.card} testID="willo-action-reservation">
      <Text style={styles.kicker}>
        {t(
          payable
            ? 'willo.action.reservation.kicker'
            : confirmed
              ? 'willo.action.reservation.confirmed'
              : 'willo.action.reservation.cancelled',
        )}
      </Text>
      <Text style={styles.title}>{reservation.service_name}</Text>
      <Text style={styles.details}>{when}</Text>
      <Text style={styles.details}>{who}</Text>

      {payable && (
        <View style={styles.ctaRow}>
          <Pressable
            onPress={() => onPayDeposit(reservation)}
            accessibilityRole="button"
            style={[styles.cta, styles.ctaGold]}
            testID="willo-pay-deposit"
          >
            <Text style={styles.ctaGoldText}>{t('willo.action.reservation.payDeposit')}</Text>
          </Pressable>
          <Pressable
            onPress={() => onPayFull(reservation)}
            accessibilityRole="button"
            style={[styles.cta, styles.ctaGhost]}
            testID="willo-pay-full"
          >
            <Text style={styles.ctaGhostText}>{t('willo.action.reservation.payFull')}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

// ─── Skeleton (shimmer) ──────────────────────────────────────────────────────

const SHIMMER_WIDTH = 120;

function ReservationCardSkeleton() {
  const { t } = useLanguage();
  const reduceMotion = useReducedMotion();
  const progress = useRef(new Animated.Value(0)).current;
  const [cardWidth, setCardWidth] = useState(300);

  useEffect(() => {
    if (reduceMotion) return;
    const loop = Animated.loop(
      Animated.timing(progress, { toValue: 1, duration: 1200, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [progress, reduceMotion]);

  const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [-SHIMMER_WIDTH, cardWidth] });

  return (
    <View
      style={[styles.card, styles.skeleton]}
      onLayout={(e) => setCardWidth(e.nativeEvent.layout.width)}
      accessible
      accessibilityLabel={t('willo.action.reservation.kicker')}
      accessibilityState={{ busy: true }}
      testID="willo-action-skeleton"
    >
      <View style={[styles.bar, { width: '45%', height: 10 }]} />
      <View style={[styles.bar, { width: '70%', height: 16, marginTop: 10 }]} />
      <View style={[styles.bar, { width: '55%', height: 12, marginTop: 10 }]} />
      <View style={[styles.bar, { width: '40%', height: 12, marginTop: 8 }]} />
      <View style={styles.ctaRow}>
        <View style={[styles.bar, styles.barCta]} />
        <View style={[styles.bar, styles.barCta]} />
      </View>
      {!reduceMotion && (
        <Animated.View pointerEvents="none" style={[styles.shimmer, { transform: [{ translateX }] }]}>
          <LinearGradient
            colors={['rgba(255,255,255,0)', 'rgba(255,255,255,0.07)', 'rgba(255,255,255,0)']}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 16,
    marginVertical: 6,
    maxWidth: 420,
    backgroundColor: '#1E1E1E',
    borderWidth: 0.5,
    borderColor: '#333',
    borderRadius: 14,
    padding: 16,
  },
  kicker: { color: '#C9A14D', fontSize: 11, fontWeight: '600', letterSpacing: 1, textTransform: 'uppercase', marginBottom: 6 },
  title: { color: '#FFFFFF', fontSize: 17, fontWeight: '600', marginBottom: 6 },
  details: { color: '#9A9A9A', fontSize: 14, lineHeight: 20 },
  ctaRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  cta: { flex: 1, height: 40, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  ctaGold: { backgroundColor: '#C9A14D' },
  ctaGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: '#555' },
  ctaGoldText: { color: '#1A1200', fontSize: 14, fontWeight: '700' },
  ctaGhostText: { color: '#EFEFEF', fontSize: 14, fontWeight: '600' },
  skeleton: { overflow: 'hidden' },
  bar: { backgroundColor: '#2A2A2A', borderRadius: 6 },
  barCta: { flex: 1, height: 40, borderRadius: 999 },
  shimmer: { position: 'absolute', top: 0, bottom: 0, left: 0, width: SHIMMER_WIDTH },
});
