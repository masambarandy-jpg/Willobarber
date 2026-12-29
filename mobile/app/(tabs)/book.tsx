import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@/hooks/useAuth';
import { useAuthModal } from '@/contexts/AuthModalContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { Fonts } from '@/constants';
import { reservationsApi, servicesApi } from '@/services/api';
import { useIsTablet } from '@/components/client/useIsTablet';
import type { TranslationKey } from '@/i18n/translations';

import { BookingHeader }      from '@/components/booking/BookingHeader';
import { BookingStepper }     from '@/components/booking/BookingStepper';
import { Step1Service }       from '@/components/booking/Step1Service';
import { Step2Barber }        from '@/components/booking/Step2Barber';
import { Step3Date, type Step3DateHandle } from '@/components/booking/Step3Date';
import { Step4Payment, type Step4PaymentHandle } from '@/components/booking/Step4Payment';
import { BookingConfirmation } from '@/components/booking/BookingConfirmation';
import { BeneficiaryModal } from '@/components/booking-cart/BeneficiaryModal';
import { notify } from '@/components/booking-cart/ui';
import { useBookingCart } from '@/contexts/BookingCartContext';
import { apiErrorMessage, apiErrorStatus } from '@/services/api';

import {
  ACOMPTE_FIXE,
  BARBERS,
  fetchServiceVariants,
  fmtPrice,
  formatDateShortFr,
  formatSlot,
  getServiceDurationMinutes,
  type AmountChoice,
  type ApiServiceVariant,
  type BookingState,
  type CardForm,
  type PaymentMethod,
  SERVICES,
  consecutiveSlots,
  serviceSlugFromName,
  type StaticBarber,
  type StaticService,
} from '@/components/booking/data';
import { API_BASE_URL } from '@/constants';
import { goBackOr } from '@/services/navigation';
import type { BarberName } from '@/types';

const GOLD = '#C9A84C';

function RecapSidebar({
  step,
  booking,
  totalPrice,
  amountChoice,
}: {
  step: number;
  booking: BookingState;
  totalPrice: number;
  amountChoice: AmountChoice;
}) {
  const { t } = useLanguage();
  const { service, barber, date, time, childCount, variant } = booking;
  const isCounter = !!service?.counter;
  const count = isCounter ? Math.max(1, childCount) : 1;
  const rows: { label: string; value: string }[] = [];
  if (service) {
    const serviceName = t(`services.svc.${service.id}.name` as TranslationKey);
    // Chantier V1.5 partie 2/2 — variante affichée collée au nom du service
    // sur la ligne « Prestation » du récap, pour éviter d'ajouter une ligne
    // de plus sur un wizard déjà dense.
    const withVariant = variant ? `${serviceName} · ${variant.name}` : serviceName;
    const value = count > 1 ? `${withVariant} × ${count}` : withVariant;
    rows.push({ label: t('book.recap.service'), value });
  }
  if (barber) rows.push({ label: t('book.recap.barber'), value: barber.name });
  if (date) rows.push({ label: t('book.recap.date'), value: formatDateShortFr(date) });
  if (time) {
    let value = formatSlot(time);
    if (count > 1 && service) {
      // Calcule l'heure de fin pour montrer la plage totale au client :
      // chaque enfant occupe un créneau consécutif de la grille (cf. création
      // des réservations dans handleNext), la fin = dernier créneau + durée.
      const lastSlot = consecutiveSlots(time, count)[count - 1];
      const durationMin = getServiceDurationMinutes(service.dur);
      const [h, m] = lastSlot.split(':').map(Number);
      const endTotalMin = h * 60 + m + durationMin;
      const endH = Math.floor(endTotalMin / 60);
      const endM = endTotalMin % 60;
      const endTime = `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
      value = `${formatSlot(time)} → ${formatSlot(endTime)}`;
    }
    rows.push({ label: t('book.recap.time'), value });
  }

  const amountDue = step === 4
    ? (amountChoice === 'full' ? (service?.price ?? 0) : ACOMPTE_FIXE)
    : null;

  return (
    <View style={recapStyles.card}>
      <Text style={recapStyles.title}>{t('book.recap.title')}</Text>
      {rows.length === 0 ? (
        <Text style={recapStyles.empty}>{t('book.recap.empty')}</Text>
      ) : (
        <View style={recapStyles.rows}>
          {rows.map((r) => (
            <View key={r.label} style={recapStyles.row}>
              <View style={recapStyles.dot} />
              <Text style={recapStyles.rowLabel}>{r.label}</Text>
              <Text style={recapStyles.rowValue}>{r.value}</Text>
            </View>
          ))}
        </View>
      )}
      {totalPrice > 0 && (
        <>
          <View style={recapStyles.sep} />
          <View style={recapStyles.totalRow}>
            <Text style={recapStyles.totalLabel}>{t('book.recap.total')}</Text>
            <Text style={recapStyles.totalValue}>{fmtPrice(totalPrice)}</Text>
          </View>
          {amountDue !== null && (
            <View style={recapStyles.totalRow}>
              <Text style={recapStyles.dueLabel}>{t('book.recap.dueNow')}</Text>
              <Text style={recapStyles.dueValue}>{fmtPrice(amountDue)}</Text>
            </View>
          )}
        </>
      )}
    </View>
  );
}

const recapStyles = StyleSheet.create({
  card: {
    backgroundColor: '#1A1814',
    borderRadius: 18,
    padding: 22,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  title: {
    fontFamily: Fonts.semiBold,
    fontSize: 18,
    fontWeight: '600',
    color: '#FFFFFF',
    marginBottom: 16,
  },
  empty: {
    fontSize: 13,
    color: '#6B6560',
    lineHeight: 19,
  },
  rows: { gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: GOLD },
  rowLabel: { fontSize: 12.5, color: '#6B6560', width: 78, flexShrink: 0 },
  rowValue: { flex: 1, fontSize: 13, color: 'rgba(255,255,255,0.9)', fontFamily: Fonts.semiBold },
  sep: { height: 1, backgroundColor: 'rgba(255,255,255,0.08)', marginVertical: 16 },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  totalLabel: { fontSize: 14, color: 'rgba(255,255,255,0.6)' },
  totalValue: { fontFamily: Fonts.bold, fontSize: 22, fontWeight: '700', color: '#FFFFFF' },
  dueLabel: { fontSize: 13, color: GOLD, fontWeight: '600' },
  dueValue: { fontFamily: Fonts.bold, fontSize: 16, fontWeight: '700', color: GOLD },
});

function isCTAEnabled(step: number, booking: BookingState): boolean {
  switch (step) {
    case 1: return booking.service !== null;
    case 2: return booking.barber  !== null;
    case 3: return booking.date !== null && booking.time !== null;
    default: return false;
  }
}

const INITIAL_BOOKING: BookingState = {
  service:    null,
  childCount: 1,
  barber:     null,
  date:       null,
  time:       null,
  variant:    null,
};

const EMPTY_CARD: CardForm = {
  prenom: '', nom: '', email: '', phone: '',
  cardNumber: '', expiry: '', cvc: '',
};

export default function BookScreen() {
  const router  = useRouter();
  const isTablet = useIsTablet();
  const insets  = useSafeAreaInsets();
  const {
    serviceId,
    quickbook,
    fastbook,
    prestation,
    barbier: barbierParam,
    date: dateParam,
    heure,
    reschedule,
    reservationId,
    barberId,
    recoServiceId,
    amount: amountParam,
    waitlist,
    at: atParam,
  } = useLocalSearchParams<{
    serviceId?: string;
    quickbook?: string;
    fastbook?: string;
    prestation?: string;
    prix?: string;
    duree?: string;
    barbier?: string;
    date?: string;
    heure?: string;
    reschedule?: string;
    reservationId?: string;
    barberId?: string;
    // Mode quickbook venu de RecommendationModal : ID Django du service,
    // date ISO (YYYY-MM-DD) et montant choisi ('deposit' | 'full').
    recoServiceId?: string;
    amount?: string;
    // Créneau libéré (toast SSE waitlist_available, notification 🔔, email) :
    // barbier + date + heure (+ prestation) pré-sélectionnés ; `at` force la
    // resynchronisation quand on rouvre l'onglet déjà monté.
    waitlist?: string;
    at?: string;
  }>();
  const isQuickbook = quickbook === 'true';
  // Mode "reprise rapide" (bouton "Reprendre la même coupe" / "Adapter" de
  // Mon espace) : la prestation est toujours pré-remplie, le barbier l'est
  // seulement si on nous l'a fourni. On saute donc l'étape 1 (Prestation),
  // et l'étape 2 (Barbier) seulement si le barbier est déjà connu.
  const isFastbook = fastbook === 'true';
  const fastbookStartStep = isFastbook
    ? (BARBERS.find(b => b.name === barbierParam) ? 3 : 2)
    : null;
  // Mode "reprogrammer" un RDV existant (venu de Mon espace) : service et
  // barbier verrouillés, on démarre directement à l'étape 3 (date/heure) et
  // la confirmation PATCH le RDV au lieu d'en créer un nouveau.
  const isRescheduleMode = reschedule === 'true';
  // Mode "créneau libéré" : on atterrit à l'étape 3 sur le créneau déjà
  // choisi, ou à l'étape 1 si la prestation n'est pas connue.
  const isWaitlist = waitlist === 'true';
  const waitlistStartStep = SERVICES.some(s => s.name === prestation) ? 3 : 1;
  const reservationIdNum = reservationId ? Number(reservationId) : null;
  const hasBookingParams = Boolean(serviceId || isQuickbook || isFastbook || isRescheduleMode || isWaitlist);
  const { isAuthenticated, user, refreshUser } = useAuth();
  const { showLoginModal } = useAuthModal();
  const { t } = useLanguage();
  // Chantier V1.5 partie 2/2 — "CONTINUER · TAPER BAS" quand une variante est
  // choisie en step 1 : le client voit son choix fin résumé jusque sur le CTA.
  const continueLabel = (service: StaticService | null, variant: ApiServiceVariant | null) => {
    const base = t('book.cta.continue').toUpperCase();
    if (service && variant) return `${base} · ${variant.name.toUpperCase()}`;
    return base;
  };
  const CTA_LABELS: Record<number, string> = {
    1: continueLabel(null, null),  // écrasé plus bas si une variante est choisie
    2: t('book.cta.continue'),
    3: isRescheduleMode ? t('book.cta.confirmReschedule') : t('book.cta.toPayment'),
  };
  function quickbookState(): BookingState {
    const service = SERVICES.find(s => s.name === prestation) ?? null;
    const barber  = BARBERS.find(b => b.name === barbierParam) ?? (recoServiceId ? BARBERS[0] ?? null : null);
    let date: Date | null = null;
    if (dateParam === 'Demain') {
      date = new Date();
      date.setDate(date.getDate() + 1);
      date.setHours(0, 0, 0, 0);
    } else if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      const [y, m, d] = dateParam.split('-').map(Number);
      date = new Date(y, m - 1, d);
    }
    return { ...INITIAL_BOOKING, service, barber, date, time: heure ?? null };
  }
  const prefilled = useRef(false);
  // Distingue "on vient d'arriver sur la confirmation" (ne pas reset) de
  // "on revient sur cet onglet après l'avoir quitté" (reset autorisé) —
  // sans ça, useFocusEffect reset confirmed dès le premier affichage.
  const hasSeenConfirmation = useRef(false);
  const [step,          setStep]          = useState(
    isQuickbook ? 4 : isWaitlist ? waitlistStartStep : fastbookStartStep ?? (isRescheduleMode ? 3 : 1)
  );
  const [confirmed,     setConfirmed]     = useState(false);
  // useFocusEffect ci-dessous doit lire la valeur la plus récente de `confirmed`
  // sans que son callback change d'identité (voir commentaire plus bas) — d'où
  // ce ref tenu à jour en parallèle de l'état.
  const confirmedRef = useRef(confirmed);
  const [booking,       setBooking]       = useState<BookingState>(() => {
    if (isQuickbook || isWaitlist) return quickbookState();
    if (isFastbook) {
      const service = SERVICES.find(s => s.name === prestation) ?? null;
      const barber  = BARBERS.find(b => b.name === barbierParam) ?? null;
      return { ...INITIAL_BOOKING, service, barber };
    }
    if (isRescheduleMode) {
      // Le service réel (numeric serviceId venu du backend) n'est résolu
      // qu'une fois serviceIdMap chargé — voir l'effet ci-dessous. Le
      // barbier, lui, est connu tout de suite (un seul barbier existe).
      const barber = BARBERS.find(b => b.id === barberId) ?? BARBERS[0] ?? null;
      return { ...INITIAL_BOOKING, barber };
    }
    const preselected = SERVICES.find(s => s.id === serviceId);
    return preselected ? { ...INITIAL_BOOKING, service: preselected } : INITIAL_BOOKING;
  });
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('card');
  const [cardForm,      setCardForm]      = useState<CardForm>(EMPTY_CARD);
  const [amountChoice,  setAmountChoice]  = useState<AmountChoice>(amountParam === 'full' ? 'full' : 'deposit');
  const [serviceIdMap,  setServiceIdMap]  = useState<Record<string, number>>({});
  // Variantes par slug statique (chantier V1.5 partie 2/2). Map vide tant que
  // /api/services/ n'a pas répondu — l'UI tombe gracieusement sur « pas
  // d'accordéon » dans ce cas.
  const [variantsBySlug, setVariantsBySlug] = useState<Record<string, ApiServiceVariant[]>>({});
  const [isPaying,      setIsPaying]      = useState(false);
  const [createdReservationId, setCreatedReservationId] = useState<number | null>(null);
  // Hauteur réelle du footer (absolute + hauteur dynamique selon insets.bottom) —
  // mesurée via onLayout et transmise aux Steps pour que leur ScrollView réserve
  // exactement l'espace nécessaire, sans zone vide ni contenu masqué dessous.
  const [footerHeight, setFooterHeight] = useState(100);
  const step4Ref = useRef<Step4PaymentHandle>(null);
  const step3Ref = useRef<Step3DateHandle>(null);

  // ── Panier de réservations (multi-prestations) ── ajout depuis l'étape 3,
  // en parallèle du flow simple « Vers le paiement », qui reste inchangé.
  const { addItem: addToBookingCart } = useBookingCart();
  const [cartModalOpen,  setCartModalOpen]  = useState(false);
  const [cartSubmitting, setCartSubmitting] = useState(false);
  const [cartError,      setCartError]      = useState<string | null>(null);
  const [cartAddedCount, setCartAddedCount] = useState<number | null>(null);

  // Map slugs statiques → vrais IDs Django (/api/services/)
  useEffect(() => {
    servicesApi.list().then(services => {
      const map: Record<string, number> = {};
      services.forEach((s: any) => {
        const slug = serviceSlugFromName(s.name);
        if (slug) map[slug] = s.id;
      });
      setServiceIdMap(map);
    }).catch(() => {}); // silencieux si pas connecté
  }, []);

  // Charge en parallèle les variantes pour accrocher l'accordéon de Step1 ;
  // partage le cache 5 min de `fetchServiceVariants`. Sans réseau, map vide.
  useEffect(() => {
    fetchServiceVariants(API_BASE_URL).then(setVariantsBySlug).catch(() => {});
  }, []);

  // En SDK 57, les tabs restent montées : l'useState initializer ne
  // re-tourne pas quand on revient sur Book avec de nouveaux params
  // fastbook. Cet effet synchronise step + booking à chaque mise à jour
  // des params fastbook (clic "Même coupe" / "Adapter" depuis Mon espace).
  useEffect(() => {
    if (!isFastbook) return;
    const service = SERVICES.find(s => s.name === prestation) ?? null;
    const barber  = BARBERS.find(b => b.name === barbierParam) ?? null;
    setBooking(prev => ({ ...prev, service, barber }));
    setStep(barber ? 3 : 2);
    hasSeenConfirmation.current = false;
    setConfirmed(false);
    confirmedRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFastbook, prestation, barbierParam]);

  // Même raison que pour fastbook ci-dessus : l'onglet reste monté, on
  // resynchronise le wizard quand RecommendationModal rouvre Book avec un
  // nouveau créneau / montant.
  useEffect(() => {
    if (!isQuickbook) return;
    setBooking(prev => {
      const next = quickbookState();
      // Le service venu d'une reco est résolu par l'effet suivant (serviceIdMap).
      return recoServiceId ? { ...next, service: prev.service } : next;
    });
    setAmountChoice(amountParam === 'full' ? 'full' : 'deposit');
    setStep(4);
    hasSeenConfirmation.current = false;
    setConfirmed(false);
    confirmedRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isQuickbook, recoServiceId, dateParam, heure, amountParam]);

  useEffect(() => {
    if (!isWaitlist) return;
    setBooking(quickbookState());
    setStep(waitlistStartStep);
    hasSeenConfirmation.current = false;
    setConfirmed(false);
    confirmedRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWaitlist, prestation, barbierParam, dateParam, heure, atParam]);

  // Quickbook depuis une recommandation : ID Django → slug statique.
  useEffect(() => {
    if (!isQuickbook || !recoServiceId) return;
    const numericId = Number(recoServiceId);
    const slug = Object.keys(serviceIdMap).find(key => serviceIdMap[key] === numericId);
    const matched = SERVICES.find(s => s.id === slug);
    if (matched) setBooking(prev => (prev.service?.id === matched.id ? prev : { ...prev, service: matched }));
  }, [isQuickbook, recoServiceId, serviceIdMap]);

  // Mode reprogrammation : le serviceId reçu en param est l'ID Django réel du
  // service (venu de la réservation), pas le slug statique — on le résout dès
  // que serviceIdMap est chargé.
  useEffect(() => {
    if (!isRescheduleMode || booking.service || !serviceId) return;
    const numericId = Number(serviceId);
    const slug = Object.keys(serviceIdMap).find(key => serviceIdMap[key] === numericId);
    const matched = SERVICES.find(s => s.id === slug);
    if (matched) setBooking(prev => ({ ...prev, service: matched }));
  }, [isRescheduleMode, serviceId, serviceIdMap, booking.service]);

  // Pre-fill contact from authenticated user
  useEffect(() => {
    if (user && !prefilled.current) {
      prefilled.current = true;
      setCardForm({
        prenom:     user.first_name ?? '',
        nom:        user.last_name  ?? '',
        email:      user.email      ?? '',
        phone:      user.phone      ?? '',
        cardNumber: '',
        expiry:     '',
        cvc:        '',
      });
    }
  }, [user]);

  const handleBack = () => {
    // Service et barbier sont verrouillés en mode reprogrammation — il n'y a
    // pas d'étape 1/2 à revisiter, "Retour" quitte simplement le wizard.
    if (isRescheduleMode) { goBackOr('/(tabs)/reservations'); return; }
    // Idem en mode reprise rapide, mais seulement jusqu'à l'étape de départ :
    // l'étape 1 (Prestation), sautée puisque déjà pré-remplie, n'existe pas
    // dans ce flux — "Retour" depuis l'étape d'entrée quitte le wizard.
    if (isFastbook && step <= (fastbookStartStep ?? 1)) { goBackOr('/(tabs)'); return; }
    if (isWaitlist && step <= waitlistStartStep) { goBackOr('/(tabs)'); return; }
    if (step === 1) router.replace('/(tabs)');
    else setStep(s => s - 1);
  };

  const confirmReschedule = async () => {
    if (!reservationIdNum || !booking.date || !booking.time) return;
    setIsPaying(true);
    try {
      const d = booking.date;
      const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      await reservationsApi.reschedule(reservationIdNum, { date: dateStr, time: booking.time });
    } catch (e: any) {
      setIsPaying(false);
      if (e?.response?.status === 409) {
        const message = e.response?.data?.error
          || 'Ce créneau vient d\'être pris par quelqu\'un d\'autre. Veuillez choisir un autre horaire.';
        if (Platform.OS === 'web') window.alert(message);
        else Alert.alert('Créneau indisponible', message);
        setBooking(prev => ({ ...prev, time: null }));
        step3Ref.current?.refresh();
        return;
      }
      const message = t('book.rescheduleErrorMsg');
      if (Platform.OS === 'web') window.alert(message);
      else Alert.alert(t('book.rescheduleErrorTitle'), message);
      return;
    }
    setIsPaying(false);
    if (Platform.OS === 'web') {
      window.alert(t('book.rescheduleSuccessMsg'));
      goBackOr('/(tabs)/reservations');
    } else {
      Alert.alert(t('book.rescheduleSuccessTitle'), t('book.rescheduleSuccessMsg'), [
        { text: t('common.ok'), onPress: () => goBackOr('/(tabs)/reservations') },
      ]);
    }
  };

  const handleNext = async () => {
    if (step === 1 && !isAuthenticated) {
      showLoginModal(() => setStep(2), t('book.loginPrompt'));
      return;
    }
    if (isRescheduleMode && step === 3) {
      await confirmReschedule();
      return;
    }
    if (step < 4) {
      setStep(s => s + 1);
      return;
    }

    // Dette technique #5 : on crée la (ou les) réservation(s) en statut
    // pending_payment AVANT de payer. Le PaymentIntent est ensuite créé avec
    // reservation_id : c'est le backend qui calcule le montant à partir du
    // service enregistré, empêchant un client malicieux de payer 1 € au lieu
    // du vrai prix. Le webhook payment_intent.succeeded bascule la réservation
    // (et tout le groupe d'enfants) en 'pending' et déclenche email + facture.
    // Si le paiement échoue, les pré-réservations expirent en 15 min via le
    // cron expire_pending_payments — pas de nettoyage à faire ici.
    if (!isAuthenticated || !booking.date || !booking.time) return;

    const d = booking.date;
    const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const isCounter = !!booking.service?.counter;
    const count = isCounter ? Math.max(1, booking.childCount) : 1;
    const slotTimes = consecutiveSlots(booking.time!, count);

    let createdReservations: Awaited<ReturnType<typeof reservationsApi.create>>[] = [];
    try {
      for (let i = 0; i < count; i++) {
        const noteSuffix = isCounter && count > 1 ? ` (Enfant ${i + 1}/${count})` : '';
        const created = await reservationsApi.create({
          service: serviceIdMap[booking.service?.id ?? ''] ?? undefined as any,
          // Chantier #16 Phase 3 Commit 3 — dual-envoi : `barber_id` (préféré
          // par le serveur) quand on a le pk Django, string (compat V1) en
          // plus pour continuer à satisfaire l'ancien unique_together.
          barber: (booking.barber?.name ?? 'Willo') as BarberName,
          ...(booking.barber?.apiId ? { barber_id: booking.barber.apiId } : {}),
          // Chantier V1.5 partie 2/2 — propage la variante choisie aux N enfants
          // d'un service « counter » : chaque coupe du groupe prend la même.
          ...(booking.variant ? { variant_id: booking.variant.id } : {}),
          date: dateStr,
          time: slotTimes[i],
          notes: `Barbier: ${booking.barber?.name || 'Willo'}${noteSuffix}`,
          status: 'pending_payment',
          child_count: i === 0 ? count : 1,
          parent_reservation: i === 0 ? undefined : createdReservations[0].id,
        });
        createdReservations.push(created);
      }
    } catch (e: any) {
      if (e?.response?.status === 409) {
        const message = e.response?.data?.error
          || 'Ce créneau vient d\'être pris par quelqu\'un d\'autre. Veuillez choisir un autre horaire.';
        if (Platform.OS === 'web') window.alert(message);
        else Alert.alert('Créneau indisponible', message);
        setBooking(prev => ({ ...prev, time: null }));
        setStep(3);
        step3Ref.current?.refresh();
        return;
      }
      if (e?.response?.data?.code === 'user_banned') {
        if (Platform.OS === 'web') window.alert(t('book.userBanned'));
        else Alert.alert(t('common.error'), t('book.userBanned'));
        return;
      }
      Alert.alert('Erreur de réservation', t('step4.paymentErrorTitle'));
      return;
    }

    if (paymentMethod === 'card') {
      setIsPaying(true);
      try {
        await step4Ref.current?.payForReservation(createdReservations[0].id);
      } catch (e: any) {
        setIsPaying(false);
        const message = e?.response?.data?.code === 'user_banned'
          ? t('book.userBanned')
          : e?.message || t('step4.cardIncomplete');
        if (Platform.OS === 'web') window.alert(message);
        else Alert.alert(t('step4.paymentErrorTitle'), message);
        // Les pré-réservations restent en pending_payment : le cron les
        // expire automatiquement en 15 min, aucune action requise ici.
        return;
      }
      setIsPaying(false);
    }

    setCreatedReservationId(createdReservations[0].id);
    refreshUser().catch(() => {});
    hasSeenConfirmation.current = false;
    setConfirmed(true);
  };

  const resetBookingState = () => {
    hasSeenConfirmation.current = true;
    setStep(1);
    setConfirmed(false);
    setBooking(INITIAL_BOOKING);
    prefilled.current = false;
    setCardForm(EMPTY_CARD);
    setPaymentMethod('card');
    setAmountChoice('deposit');
    setCreatedReservationId(null);
  };

  const handleReschedule = () => {
    resetBookingState();
  };

  const handleGoHome = () => {
    resetBookingState();
    router.replace('/(tabs)');
  };

  useEffect(() => {
    confirmedRef.current = confirmed;
  }, [confirmed]);

  // Si l'utilisateur quitte l'onglet "Réserver" après avoir vu la confirmation
  // puis y revient depuis le menu, on ne veut pas le laisser bloqué sur cet
  // écran — on réinitialise au retour de focus.
  //
  // Le callback ci-dessous DOIT garder une identité stable (deps: []). Si on
  // y mettait `confirmed` en dépendance, useFocusEffect ré-exécute son effet
  // interne à chaque changement d'identité — pas seulement sur un vrai
  // focus/blur de navigation — et son cleanup (qui met hasSeenConfirmation à
  // true) se déclenche donc immédiatement quand `confirmed` passe à true,
  // juste après le paiement : la confirmation se resetait avant même d'être
  // affichée. En lisant `confirmed` via un ref, le callback reste stable et
  // ce cleanup ne s'exécute plus que lors d'un vrai blur de l'onglet.
  useFocusEffect(
    React.useCallback(() => {
      if (confirmedRef.current && hasSeenConfirmation.current) {
        resetBookingState();
      }

      return () => {
        // On quitte l'onglet : si on y revient plus tard avec confirmed
        // toujours à true, ce sera un vrai retour et le reset sera légitime.
        hasSeenConfirmation.current = true;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
  );

  // "Nouveau rendez-vous" (aucun param) doit toujours repartir d'un wizard
  // vierge. Les onglets restent montés par React Navigation d'une visite à
  // l'autre, donc un simple state initializer ne suffit pas si l'utilisateur
  // revient sur cet onglet après une précédente session de réservation.
  useFocusEffect(
    React.useCallback(() => {
      if (!hasBookingParams) {
        setStep(1);
        setBooking(INITIAL_BOOKING);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hasBookingParams])
  );

  // ── State setters ─────────────────────────────────────────────────────────

  const selectService = (s: StaticService) =>
    setBooking(prev => ({
      ...prev,
      service: s,
      // Changer de service invalide une variante précédente (rattachée à un autre
      // service) ; on garde la valeur si on reclique sur le service courant.
      variant: prev.service?.id === s.id ? prev.variant : null,
    }));

  const changeChildCount = (n: number) =>
    setBooking(prev => ({ ...prev, childCount: n }));

  const selectVariant = (v: ApiServiceVariant) =>
    setBooking(prev => ({ ...prev, variant: v }));

  const selectBarber = (b: StaticBarber) =>
    setBooking(prev => ({ ...prev, barber: b }));

  const selectDate = (d: Date) =>
    setBooking(prev => ({ ...prev, date: d, time: null }));

  const selectTime = (t: string) =>
    setBooking(prev => ({ ...prev, time: t }));

  // ── Confirmation screen ───────────────────────────────────────────────────

  if (confirmed) {
    return (
      <BookingConfirmation
        booking={booking}
        reservationId={createdReservationId}
        amountChoice={amountChoice}
        onGoHome={handleGoHome}
        onReschedule={handleReschedule}
      />
    );
  }

  const ctaEnabled   = isCTAEnabled(step, booking);
  // Pas d'ajout au panier en reprogrammation / créneau libéré / reprise rapide :
  // ces parcours visent un RDV unique et précis.
  const showAddToCart = step === 3 && !isRescheduleMode && !isWaitlist && !isFastbook && !isQuickbook;
  const slotChosen = !!(booking.service && booking.barber && booking.date && booking.time);

  const openCartModal = () => {
    if (!isAuthenticated) {
      showLoginModal(() => setCartModalOpen(true), t('book.loginPrompt'));
      return;
    }
    setCartError(null);
    setCartAddedCount(null);
    setCartModalOpen(true);
  };

  const closeCartModal = () => {
    if (cartSubmitting) return;
    setCartModalOpen(false);
    setCartError(null);
  };

  const submitToCart = async (beneficiaryName: string) => {
    if (!booking.service || !booking.barber || !booking.date || !booking.time) return;
    const serviceIdNum = serviceIdMap[booking.service.id];
    if (!serviceIdNum) {
      setCartError(t('bookingCart.serviceUnavailable'));
      return;
    }
    const d = booking.date;
    const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    setCartSubmitting(true);
    setCartError(null);
    try {
      const next = await addToBookingCart({
        service_id: serviceIdNum,
        // Chantier #16 Phase 3 Commit 3 — dual-envoi barbier.
        barber: booking.barber.name as BarberName,
        ...(booking.barber.apiId ? { barber_id: booking.barber.apiId } : {}),
        // Chantier V1.5 partie 2/2 — propagation panier.
        ...(booking.variant ? { variant_id: booking.variant.id } : {}),
        date: dateStr,
        time: booking.time,
        beneficiary_name: beneficiaryName.trim() || null,
      });
      setCartAddedCount(next?.items.length ?? 1);
    } catch (e) {
      const message = apiErrorMessage(e, t('bookingCart.genericError'));
      if (apiErrorStatus(e) === 409) {
        // Créneau pris entre-temps (RDV ou panier d'un autre client).
        setCartModalOpen(false);
        notify(t('bookingCart.slotTakenTitle'), message);
        setBooking(prev => ({ ...prev, time: null }));
        step3Ref.current?.refresh();
      } else {
        setCartError(message);
      }
    } finally {
      setCartSubmitting(false);
    }
  };

  const leaveAfterCartAdd = (target: '/booking-cart' | '/(tabs)') => {
    setCartModalOpen(false);
    setCartAddedCount(null);
    setStep(1);
    setBooking(INITIAL_BOOKING);
    if (target === '/booking-cart') router.push('/booking-cart');
    else router.replace('/(tabs)');
  };
  const paddingTop   = insets.top;
  const paddingBottom = 14;

  const totalPrice = booking.service
    ? booking.service.price * (booking.service.counter ? booking.childCount : 1)
    : 0;

  // ── Wizard ────────────────────────────────────────────────────────────────

  return (
    <View style={styles.root}>
      <View style={isTablet ? styles.tabletShell : styles.mobileShell}>
      <View style={isTablet ? styles.tabletLeftCol : styles.mobileLeftCol}>
      {/* Fixed header */}
      <BookingHeader
        paddingTop={paddingTop}
        booking={booking}
        totalPrice={totalPrice}
      />

      {/* Bouton retour — visible uniquement en mode reprogrammation (venu de Mon espace) */}
      {isRescheduleMode && (
        <TouchableOpacity
          style={styles.topBackBtn}
          onPress={() => goBackOr('/(tabs)/reservations')}
          activeOpacity={0.8}
        >
          <Text style={styles.topBackBtnText}>{t('book.backBtn')}</Text>
        </TouchableOpacity>
      )}

      {/* Fixed stepper */}
      <BookingStepper currentStep={step} />

      {/* Scrollable step content */}
      {step === 1 && (
        <Step1Service
          booking={booking}
          onSelect={selectService}
          onChildCountChange={changeChildCount}
          onVariantSelect={selectVariant}
          variantsBySlug={variantsBySlug}
          footerHeight={footerHeight}
        />
      )}
      {step === 2 && (
        <Step2Barber
          booking={booking}
          onSelect={selectBarber}
          footerHeight={footerHeight}
        />
      )}
      {step === 3 && (
        <Step3Date
          ref={step3Ref}
          booking={booking}
          onDateSelect={selectDate}
          onTimeSelect={selectTime}
          titleOverride={isRescheduleMode ? t('book.rescheduleTitle') : undefined}
          footerHeight={footerHeight}
        />
      )}
      {step === 4 && (
        <Step4Payment
          ref={step4Ref}
          booking={booking}
          paymentMethod={paymentMethod}
          cardForm={cardForm}
          amountChoice={amountChoice}
          onPaymentMethodChange={setPaymentMethod}
          onCardFormChange={setCardForm}
          onAmountChoiceChange={setAmountChoice}
          onPay={handleNext}
          isPaying={isPaying}
        />
      )}

      {/* CTA footer — steps 1-3 seulement, en flux normal (pas absolute) sous le
          ScrollView du step : celui-ci (flex:1) se redimensionne donc tout seul
          pour laisser exactement la place du footer, sans jamais cacher les
          cartes en bas de liste. Le step 4 a son bouton "Payer" intégré en
          dernier élément du ScrollView de Step4Payment, sans footer partagé. */}
      {showAddToCart && (
        <View style={styles.addToCartBar}>
          <TouchableOpacity
            style={[styles.addToCartBtn, !slotChosen && styles.ctaDisabled]}
            onPress={openCartModal}
            disabled={!slotChosen}
            activeOpacity={0.85}
            testID="btn-add-to-booking-cart"
          >
            <Text style={styles.addToCartText}>+ {t('bookingCart.addToCart')}</Text>
          </TouchableOpacity>
          <Text style={styles.addToCartHint}>{t('bookingCart.addToCartHint')}</Text>
        </View>
      )}

      {step !== 4 && (
        <View
          style={[styles.footerInner, { paddingBottom }]}
          onLayout={(e) => setFooterHeight(e.nativeEvent.layout.height)}
        >
          <TouchableOpacity
            style={styles.backBtn}
            onPress={handleBack}
            activeOpacity={0.8}
          >
            <Text style={styles.backBtnText}>{t('common.back')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.cta, (!ctaEnabled || isPaying) && styles.ctaDisabled]}
            onPress={handleNext}
            disabled={!ctaEnabled || isPaying}
            activeOpacity={0.85}
          >
            <Text style={styles.ctaText}>
              {isPaying
                ? t('book.cta.rescheduling')
                : step === 1
                  ? continueLabel(booking.service, booking.variant)
                  : CTA_LABELS[step]}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      </View>

      {isTablet && (
        <View style={[styles.tabletRightCol, { paddingTop: paddingTop + 24 }]}>
          <RecapSidebar
            step={step}
            booking={booking}
            totalPrice={totalPrice}
            amountChoice={amountChoice}
          />
        </View>
      )}
      </View>

      <BeneficiaryModal
        visible={cartModalOpen}
        submitting={cartSubmitting}
        error={cartError}
        addedCount={cartAddedCount}
        onSubmit={submitToCart}
        onCancel={closeCartModal}
        onViewCart={() => leaveAfterCartAdd('/booking-cart')}
        onContinue={() => leaveAfterCartAdd('/(tabs)')}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0D0C0A',
  },

  mobileShell: { flex: 1 },
  mobileLeftCol: { flex: 1 },

  tabletShell: {
    flex: 1,
    flexDirection: 'row',
    maxWidth: 1200,
    width: '100%',
    alignSelf: 'center',
  },
  tabletLeftCol: {
    flex: 1.4,
    position: 'relative',
  },
  tabletRightCol: {
    flex: 1,
    paddingHorizontal: 28,
  },

  footerInner: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.08)',
    backgroundColor: 'rgba(13,12,10,0.85)',
  },

  backBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    borderRadius: 100,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
  },
  backBtnText: {
    fontSize: 14,
    color: '#FFFFFF',
    fontWeight: '500',
  },

  topBackBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 4,
  },
  topBackBtnText: {
    fontSize: 14,
    color: GOLD,
    fontWeight: '600',
  },

  cta: {
    flex: 2,
    backgroundColor: GOLD,
    borderRadius: 100,
    paddingVertical: 13,
    alignItems: 'center',
    ...Platform.select({
      ios: {
        shadowColor: GOLD,
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.35,
        shadowRadius: 14,
      },
      android: { elevation: 5 },
    }),
  },
  ctaDisabled: {
    opacity: 0.4,
  },
  addToCartBar: {
    paddingHorizontal: 20,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.08)',
    backgroundColor: 'rgba(13,12,10,0.85)',
    alignItems: 'center',
    gap: 6,
  },
  addToCartBtn: {
    alignSelf: 'stretch',
    borderWidth: 1,
    borderColor: 'rgba(201,168,76,0.6)',
    borderRadius: 100,
    paddingVertical: 11,
    alignItems: 'center',
  },
  addToCartText: {
    fontFamily: Fonts.semiBold,
    fontSize: 15,
    fontWeight: '600',
    color: GOLD,
  },
  addToCartHint: {
    fontSize: 11,
    color: '#6B6560',
  },
  ctaText: {
    fontFamily: Fonts.semiBold,
    fontSize: 15,
    color: '#1a1208',
    fontWeight: '600',
  },
});
