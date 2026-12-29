import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, Modal, Pressable, StyleSheet, Platform, Alert, KeyboardAvoidingView, ScrollView } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import CoiffeurScreen from '@/components/coiffeur/CoiffeurScreen';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  PersonIcon,
  CalendarIcon,
  ClockIcon,
  ScissorsIcon,
  UsersIcon,
} from '@/components/coiffeur/Icons';
import { API_BASE_URL } from '@/constants';
import { CC, SERIF } from '@/components/coiffeur/theme';
import { isCancelledStatus } from '@/utils/reservationTime';
import { useIsTablet } from '@/components/coiffeur/useIsTablet';
import { useCoiffeurNotifications } from '@/contexts/CoiffeurNotificationsContext';
import { WaitlistSlotModal, useDayWaitlist, waitlistSlotKey } from '@/components/coiffeur/WaitlistSlotModal';
import { DaySchedule } from '@/components/coiffeur/DaySchedule';
import { QuickBookingModal } from '@/components/coiffeur/QuickBookingModal';
import { NotificationToast, type ToastData } from '@/components/NotificationToast';
import { useDaySlots } from '@/hooks/useDaySlots';
import { activationLinkFailure, type EmailOutcome } from '@/hooks/useQuickBooking';
import { barbersApi, coiffeurBookingApi, coiffeurReservationsApi, CoiffeurApiError, type SlotWaitlistEntry } from '@/services/api';
import type { BarberName } from '@/types';
import type { QuickBookingResponse, QuickBookingSlot } from '@/types/reservation';

const START_HOUR = 11;
const END_HOUR = 21;

// Le type Barber hardcodé 'Willo' | 'Malik' | 'Idris' a été retiré : la liste
// vient de /api/barbers/ (chantier fix/mobile-planning-dynamic-barbers).
// La clé d'affichage (prénom = Reservation.barber côté API) est un string
// générique. Les composants DaySchedule / useDayWaitlist / QuickBookingModal
// typent encore via BarberName — on cast via `as BarberName` aux frontières,
// à nettoyer dans fix/mobile-dynamic-barbers-full.
type Barber = string;

type BarberStyle = { bg: string; border: string };
type BarberRow = { id: number; name: string; color: string } & BarberStyle;

// API Barber réel (cf. backend/core/serializers.py:BarberSerializer) :
// id, name, role, status, email, phone, specialties, is_active, display_order.
// Pas de champ `color` → palette rotative ci-dessous, défaut gold Willo.
type ApiBarber = {
  id: number;
  name: string;
  is_active?: boolean;
  display_order?: number;
};

const BARBER_PALETTE: BarberStyle[] = [
  { bg: '#3a2f12', border: '#C9A84C' }, // gold (Willo historique)
  { bg: '#33241a', border: '#8a5a35' }, // bronze
  { bg: '#1d3328', border: '#2D6A4F' }, // emerald
  { bg: '#2a1b2f', border: '#8a4fa8' },
  { bg: '#1f2a33', border: '#4a8aa8' },
];

const DEFAULT_BARBER_STYLE: BarberStyle = { bg: '#3a2f12', border: '#D4AF37' };

function barberAgendaKey(name: string): string {
  // Reservation.barber côté API = premier mot du Barber.name complet
  // (cf. Barber.agenda_key dans backend/core/models.py).
  return (name || '').split(' ')[0] || name;
}

function buildBarberRows(apiBarbers: ApiBarber[]): BarberRow[] {
  return apiBarbers
    .filter((b) => b.is_active !== false)
    .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0) || a.id - b.id)
    .map((b, i) => {
      const style = BARBER_PALETTE[i] ?? DEFAULT_BARBER_STYLE;
      return {
        id: b.id,
        name: barberAgendaKey(b.name),
        color: style.border,
        bg: style.bg,
        border: style.border,
      };
    });
}

function findStyle(barbers: BarberRow[], name: string): BarberStyle {
  const match = barbers.find((b) => b.name === name);
  return match ? { bg: match.bg, border: match.border } : DEFAULT_BARBER_STYLE;
}

type PaymentStatus = 'unpaid' | 'paid_onsite' | 'paid_online';
type PaymentMethodType = 'cash' | 'card' | '';

type Event = {
  id: number;
  clientId: number | null; // null : RDV de démonstration
  isWalkIn: boolean;
  time: string;
  date: string; // dateKey() format, matches Date-derived keys used throughout this screen
  service: string;
  client: string;
  status: string;
  barber: Barber;
  amount: number;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethodType;
  // Club WilloBarber : récompense -5 € en attente, à valider par le barbier
  // sur ce RDV (badge + bouton "Confirmer réduction" dans le modal détail).
  pendingRedemption?: { id: number; amount_eur: number } | null;
  discountEur?: number;
};

// Réel : /api/reservations/ → id, user, user_username, client_display_name, service, service_name,
// service_price, date, time, status, payment_intent_id, payment_status,
// payment_method, amount_paid (pas de champ barbier côté API)
type ApiReservation = {
  id: number;
  user: number;
  user_username: string;
  client_display_name: string;
  service: number;
  service_name: string;
  service_price: string;
  date: string;
  time: string;
  status: string;
  payment_status: PaymentStatus;
  payment_method: PaymentMethodType;
  amount_paid: string | null;
  payment_intent_id?: string;
  child_count?: number;
  // Agenda par barbier (Reservation.barber) ; absent des réponses d'un backend
  // antérieur → Willo, comme le défaut côté serveur.
  barber?: Barber;
  discount_eur?: string;
  pending_redemption?: { id: number; amount_eur: number } | null;
};

// Acompte réglé en ligne ('paid_online' aussi) : le solde reste à encaisser au
// salon, le RDV s'affiche donc « Non payé » avec les boutons d'encaissement.
function displayedPaymentStatus(r: ApiReservation): PaymentStatus {
  if (r.payment_status !== 'paid_online' || !r.payment_intent_id) return r.payment_status;
  const total = (parseFloat(r.service_price) || 0) * (r.child_count ?? 1);
  return parseFloat(r.amount_paid ?? '0') < total ? 'unpaid' : 'paid_online';
}

// L'API des RDV n'expose pas account_status. Un compte walk-in porte ce préfixe
// jusqu'à son activation, où l'email devient le username (backend/core/walk_in.py).
// À remplacer dès que le serializer RDV expose account_status.
const WALK_IN_USERNAME_PREFIX = 'walkin-';

type ClosedPeriod = {
  id: number;
  start_date: string;
  end_date: string;
  reason: string;
  created_by: number | null;
  created_by_username: string | null;
  created_at: string;
};

type BarberLeave = {
  id: number;
  barber: Barber;
  start_date: string;
  end_date: string;
  reason: string;
  created_at: string;
};

type CongeListItem =
  | ({ kind: 'salon' } & ClosedPeriod)
  | ({ kind: 'barber' } & BarberLeave);

const MOIS_ABBR_CONGE = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

function formatCongeRange(startStr: string, endStr: string): string {
  const start = parseApiDate(startStr);
  const end = parseApiDate(endStr);
  if (startStr === endStr) return `${start.getDate()} ${MOIS_ABBR_CONGE[start.getMonth()]}`;
  if (start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear()) {
    return `${start.getDate()} au ${end.getDate()} ${MOIS_ABBR_CONGE[end.getMonth()]}`;
  }
  return `${start.getDate()} ${MOIS_ABBR_CONGE[start.getMonth()]} au ${end.getDate()} ${MOIS_ABBR_CONGE[end.getMonth()]}`;
}

type CheckinResult = {
  clientName: string;
  serviceName: string;
  alreadyCheckedIn: boolean;
};

function dateKey(d: Date) {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function isSameDay(a: Date, b: Date) {
  return dateKey(a) === dateKey(b);
}

function parseApiDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function handleDateInputChange(text: string, setter: (v: string) => void) {
  // N'accepte que chiffres et tirets (format AAAA-MM-JJ attendu par l'API) —
  // filtre toute frappe qui produirait une valeur invalide plutôt que de
  // rejeter tout le champ.
  setter(text.replace(/[^0-9-]/g, ''));
}

function fmtEuro(n: number): string {
  return `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

function capitalize(s: string) {
  return (s ?? '').charAt(0).toUpperCase() + (s ?? '').slice(1);
}

function getWeekStart(date: Date) {
  const d = new Date(date);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function formatDateLabel(date: Date, view: (typeof VIEW_MODES)[number]) {
  if (view === 'Jour') {
    return capitalize(date.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'long' }));
  }
  if (view === 'Semaine') {
    const start = getWeekStart(date);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    const endMonth = capitalize(end.toLocaleDateString('fr-FR', { month: 'long' }));
    if (start.getMonth() === end.getMonth()) {
      return `${start.getDate()} – ${end.getDate()} ${endMonth} ${end.getFullYear()}`;
    }
    const startMonth = capitalize(start.toLocaleDateString('fr-FR', { month: 'long' }));
    return `${start.getDate()} ${startMonth} – ${end.getDate()} ${endMonth} ${end.getFullYear()}`;
  }
  return capitalize(date.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }));
}

function getMonthGrid(date: Date) {
  const year = date.getFullYear();
  const month = date.getMonth();
  const firstOfMonth = new Date(year, month, 1);
  const startOffset = (firstOfMonth.getDay() + 6) % 7;
  const gridStart = new Date(firstOfMonth);
  gridStart.setDate(1 - startOffset);

  const lastOfMonth = new Date(year, month + 1, 0);
  const endOffset = (7 - (((lastOfMonth.getDay() + 6) % 7) + 1)) % 7;
  const gridEnd = new Date(lastOfMonth);
  gridEnd.setDate(lastOfMonth.getDate() + endOffset);

  const days: Date[] = [];
  const cur = new Date(gridStart);
  while (cur <= gridEnd) {
    days.push(new Date(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return days;
}

// ─── Fallback démo ──────────────────────────────────────────────────────────
// Utilisé uniquement quand l'API est injoignable/vide (ex. pendant la défense),
// pour que le planning ne soit jamais vide. Les RDV mock ont un id négatif afin
// de pouvoir être reconnus et traités "hors-ligne" par confirmPayment().

const MOCK_SERVICE_PRICES: Record<string, number> = {
  'Signature WilloBarber': 45,
  'Taille & rasage': 28,
  'Camouflage gris': 35,
  'Le Rituel': 75,
  'Coupe express': 28,
  'Soin du visage': 32,
};
const MOCK_SERVICES = Object.keys(MOCK_SERVICE_PRICES);
const MOCK_CLIENTS = ['Antoine R.', 'Karim B.', 'Noé V.', 'Léo M.', 'Thomas L.', 'Marc D.', 'Hugo P.'];
// Fallback démo : utilisé uniquement si l'API barbers répond vide/ko. Sinon
// buildMockEventsByDate reçoit les barbers chargés en argument.
const MOCK_BARBERS_FALLBACK: Barber[] = ['Willo'];

function seededRandom(seed: string) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (Math.imul(31, h) + seed.charCodeAt(i)) | 0;
  return () => {
    h = Math.imul(h ^ (h >>> 15), 1 | h);
    h = (h + Math.imul(h ^ (h >>> 7), 61 | h)) ^ h;
    return ((h ^ (h >>> 14)) >>> 0) / 4294967296;
  };
}

function buildMockEventsByDate(barbers: Barber[]): Record<string, Event[]> {
  const pool = barbers.length > 0 ? barbers : MOCK_BARBERS_FALLBACK;
  const today = new Date();
  const map: Record<string, Event[]> = {};
  let mockId = -1;

  // Le jour courant est toujours peuplé, pour que Jour/Semaine/Mois montrent
  // tous quelque chose sans dépendre de la date à laquelle on regarde la démo.
  const todaySlots = ['11:00', '12:00', '13:30', '15:00', '16:00', '17:30', '18:00'];
  const todayKey = dateKey(today);
  map[todayKey] = todaySlots.map((time, i) => {
    const service = MOCK_SERVICES[i % MOCK_SERVICES.length];
    const paid = i % 3 === 0;
    return {
      id: mockId--,
      clientId: null,
      isWalkIn: false,
      time,
      date: todayKey,
      service,
      client: MOCK_CLIENTS[i % MOCK_CLIENTS.length],
      status: 'confirmed',
      barber: pool[i % pool.length],
      amount: MOCK_SERVICE_PRICES[service],
      paymentStatus: paid ? 'paid_onsite' : 'unpaid',
      paymentMethod: paid ? (i % 2 === 0 ? 'cash' : 'card') : '',
    } as Event;
  });

  // Quelques RDV sur le reste du mois pour que les vues Semaine/Mois ne soient
  // pas vides non plus (grille déterministe via seededRandom, pas de flicker).
  for (let offset = -14; offset <= 14; offset++) {
    if (offset === 0) continue;
    const d = new Date(today);
    d.setDate(d.getDate() + offset);
    const rand = seededRandom(dateKey(d));
    if (rand() > 0.55) continue;

    const key = dateKey(d);
    const count = 1 + Math.floor(rand() * 2);
    map[key] = Array.from({ length: count }, () => {
      const service = MOCK_SERVICES[Math.floor(rand() * MOCK_SERVICES.length)];
      const hour = START_HOUR + Math.floor(rand() * (END_HOUR - START_HOUR));
      const paid = rand() > 0.5;
      return {
        id: mockId--,
        clientId: null,
        isWalkIn: false,
        time: `${hour.toString().padStart(2, '0')}:${rand() > 0.5 ? '30' : '00'}`,
        date: key,
        service,
        client: MOCK_CLIENTS[Math.floor(rand() * MOCK_CLIENTS.length)],
        status: 'confirmed',
        barber: pool[Math.floor(rand() * pool.length)],
        amount: MOCK_SERVICE_PRICES[service],
        paymentStatus: paid ? 'paid_onsite' : 'unpaid',
        paymentMethod: paid ? (rand() > 0.5 ? 'cash' : 'card') : '',
      } as Event;
    }).sort((a, b) => a.time.localeCompare(b.time));
  }

  return map;
}

const NOTICE_GREEN = '#2D9F62';
const NOTICE_RED = '#C0392B';
const EMAIL_OUTCOME_LABELS: Record<NonNullable<EmailOutcome>, string> = {
  sent: "Lien d'activation envoyé par email",
  failed: "Le lien d'activation n'a pas pu être envoyé. Réessayez avec 📧.",
  already_active: 'Compte déjà actif : aucun lien envoyé',
};

const VIEW_MODES = ['Jour', 'Semaine', 'Mois'] as const;
const WEEKDAY_LABELS = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];

export default function CoiffeurPlanningScreen() {
  // Incrémenté par le flux SSE à chaque RDV créé/annulé/modifié → rechargement.
  const { reservationsVersion } = useCoiffeurNotifications();
  // Idem après un RDV rapide, sans attendre le SSE (qui peut être coupé).
  const [localVersion, setLocalVersion] = useState(0);
  const planningVersion = reservationsVersion + localVersion;
  const isTablet = useIsTablet();
  const [viewMode, setViewMode] = useState<(typeof VIEW_MODES)[number]>(() => (isTablet ? 'Semaine' : 'Jour'));
  // Barbiers chargés depuis /api/barbers/ au mount. selectedBarbers (noms courts
  // = agenda_key) suit par défaut tous les actifs, toggle manuel ensuite.
  const [barbers, setBarbers] = useState<BarberRow[]>([]);
  const [barbersLoading, setBarbersLoading] = useState(true);
  const [selectedBarbers, setSelectedBarbers] = useState<Barber[]>([]);
  const [currentDate, setCurrentDate] = useState(() => new Date());
  const [selectedRdv, setSelectedRdv] = useState<Event | null>(null);
  const [rdvDetailVisible, setRdvDetailVisible] = useState(false);

  // undefined = pas encore lu dans AsyncStorage, null = lu mais absent, string = token trouvé
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [eventsByDate, setEventsByDate] = useState<Record<string, Event[]>>({});
  // Raison de l'affichage des données de démo ('empty' : API jointe, aucun RDV).
  const [usingMockData, setUsingMockData] = useState<false | 'empty' | 'error'>(false);

  const [paymentMode, setPaymentMode] = useState<'cash' | 'card' | null>(null);
  const [cashAmountInput, setCashAmountInput] = useState('');
  const [submittingPayment, setSubmittingPayment] = useState(false);

  // Retard : 'Retard' (fermé) ou 'open' (6 chips ±10/15/20 min visibles).
  const [delayPanelOpen, setDelayPanelOpen] = useState(false);
  const [submittingDelay, setSubmittingDelay] = useState(false);
  // Collisions issues du dernier décalage. Effacées au prochain rafraîchissement
  // du planning ou à la fermeture du modal, pour que le badge ⚠ reste visible
  // juste le temps que Willo agisse.
  const [collidingIds, setCollidingIds] = useState<Set<number>>(() => new Set());

  const [scanTarget, setScanTarget] = useState<Event | null>(null);
  const [scanModalVisible, setScanModalVisible] = useState(false);
  const [scanUuidInput, setScanUuidInput] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<CheckinResult | null>(null);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [sendingReminders, setSendingReminders] = useState(false);

  const [closedPeriods, setClosedPeriods] = useState<ClosedPeriod[]>([]);
  const [loadingClosedPeriods, setLoadingClosedPeriods] = useState(false);
  const [barberLeaves, setBarberLeaves] = useState<BarberLeave[]>([]);
  const [loadingBarberLeaves, setLoadingBarberLeaves] = useState(false);
  const [congeStartInput, setCongeStartInput] = useState('');
  const [congeEndInput, setCongeEndInput] = useState('');
  const [congeReasonInput, setCongeReasonInput] = useState('');
  const [selectedCongeBarbier, setSelectedCongeBarbier] = useState<'all' | Barber>('all');
  const [submittingConge, setSubmittingConge] = useState(false);
  const [deletingCongeId, setDeletingCongeId] = useState<number | null>(null);
  const [deletingBarberLeaveId, setDeletingBarberLeaveId] = useState<number | null>(null);

  const ouvrirDetailRdv = (event: Event) => {
    setSelectedRdv(event);
    setRdvDetailVisible(true);
    setPaymentMode(null);
    setCashAmountInput(event.amount.toFixed(2));
    setDelayPanelOpen(false);
  };

  const fermerDetailRdv = () => {
    setRdvDetailVisible(false);
    setPaymentMode(null);
    setDelayPanelOpen(false);
  };

  const ouvrirScanQr = (event: Event) => {
    setScanTarget(event);
    setScanUuidInput('');
    setScanError(null);
    setScanResult(null);
    setScanModalVisible(true);
  };

  const fermerScanQr = () => {
    setScanModalVisible(false);
    setScanTarget(null);
  };

  const validerCheckin = async () => {
    const uuid = scanUuidInput.trim();
    if (!uuid) {
      setScanError('Merci de saisir l\'UUID du QR code.');
      return;
    }
    setScanning(true);
    setScanError(null);
    try {
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch(`${API_BASE_URL}/checkin/${encodeURIComponent(uuid)}/`, {
        method: 'POST',
        headers,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Erreur ${res.status}`);

      setScanResult({
        clientName: data.client_name,
        serviceName: data.service_name,
        alreadyCheckedIn: Boolean(data.already_checked_in),
      });
    } catch (error) {
      console.log('ERREUR CHECKIN:', error);
      setScanError(error instanceof Error ? error.message : 'Erreur lors du check-in.');
    } finally {
      setScanning(false);
    }
  };

  const showToast = (message: string) => {
    setToastMessage(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMessage(null), 2500);
  };

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  // Le token du gérant est stocké sous 'coiffeur_token' (cf. app/coiffeur/index.tsx)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const t = await AsyncStorage.getItem('coiffeur_token');
      if (!cancelled) setToken(t);
    })();
    return () => { cancelled = true; };
  }, []);

  // Barbiers actifs. En cas d'échec API, on garde une liste vide + un fallback
  // 'Willo' pour que le planning reste utilisable (prod n'a plus qu'un barbier
  // depuis le cleanup Phase 3 de décembre 2026).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = (await barbersApi.list()) as unknown as ApiBarber[];
        if (cancelled) return;
        const rows = buildBarberRows(Array.isArray(data) ? data : []);
        const finalRows = rows.length > 0
          ? rows
          : [{ id: 0, name: 'Willo', color: DEFAULT_BARBER_STYLE.border, bg: DEFAULT_BARBER_STYLE.bg, border: DEFAULT_BARBER_STYLE.border }];
        setBarbers(finalRows);
        setSelectedBarbers(finalRows.map((r) => r.name));
      } catch (error) {
        console.log('ERREUR BARBERS:', error);
        if (cancelled) return;
        const fallback: BarberRow = {
          id: 0, name: 'Willo',
          color: DEFAULT_BARBER_STYLE.border,
          bg: DEFAULT_BARBER_STYLE.bg,
          border: DEFAULT_BARBER_STYLE.border,
        };
        setBarbers([fallback]);
        setSelectedBarbers([fallback.name]);
      } finally {
        if (!cancelled) setBarbersLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (token === undefined) return;
    let cancelled = false;

    // 'ok' = données réelles chargées, 'empty' = API répond mais 0 réservation,
    // 'error' = échec réseau/HTTP (401 compris). 'empty' et 'error' déclenchent
    // le fallback mock plus bas pour que le planning ne soit jamais vide.
    const attemptFetch = async (): Promise<'ok' | 'empty' | 'error'> => {
      try {
        const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

        const res = await fetch(`${API_BASE_URL}/reservations/`, { headers });
        console.log('RESERVATIONS STATUS:', res.status);

        const raw = await res.json().catch(() => null);

        if (!res.ok) return 'error';

        const reservations: ApiReservation[] = Array.isArray(raw) ? raw : (raw?.results ?? []);
        if (reservations.length === 0) return 'empty';

        const map: Record<string, Event[]> = {};
        reservations
          .filter((r) => r.status !== 'cancelled')
          .forEach((r) => {
            const key = dateKey(parseApiDate(r.date));
            const event: Event = {
              id: r.id,
              clientId: r.user,
              isWalkIn: r.user_username.startsWith(WALK_IN_USERNAME_PREFIX),
              time: r.time.slice(0, 5),
              date: key,
              service: r.service_name,
              client: r.client_display_name,
              status: r.status,
              barber: r.barber && barbers.some((b) => b.name === r.barber)
                ? r.barber
                : (barbers[0]?.name ?? 'Willo'),
              amount: parseFloat(r.service_price) || 0,
              paymentStatus: displayedPaymentStatus(r),
              paymentMethod: r.payment_method,
              pendingRedemption: r.pending_redemption ?? null,
              discountEur: parseFloat(r.discount_eur ?? '0') || 0,
            };
            if (!map[key]) map[key] = [];
            map[key].push(event);
          });
        Object.values(map).forEach((list) => list.sort((a, b) => a.time.localeCompare(b.time)));

        if (cancelled) return 'ok';
        setEventsByDate(map);
        setUsingMockData(false);
        // Nouveau snapshot serveur : les badges "⚠ Chevauchement" issus du
        // dernier décalage ne sont plus forcément à jour.
        setCollidingIds(new Set());
        return 'ok';
      } catch (error) {
        console.log('ERREUR PLANNING:', error);
        return 'error';
      }
    };

    (async () => {
      let result = await attemptFetch();
      if (result === 'error' && !cancelled) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (!cancelled) result = await attemptFetch();
      }
      if (!cancelled && result !== 'ok') {
        console.log('PLANNING: fallback données mock —', result);
        setEventsByDate(buildMockEventsByDate(barbers.map((b) => b.name)));
        setUsingMockData(result);
      }
    })();

    return () => { cancelled = true; };
    // `barbers` lu uniquement pour générer le mock fallback : pas de re-fetch
    // des RDV si la liste des barbiers rebouge (elle ne rebouge pas en V1 mais
    // on garde la main pour éviter les boucles si ça change).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, planningVersion]);

  const confirmPayment = async (method: 'cash' | 'card', amount: number) => {
    if (!selectedRdv) return;
    setSubmittingPayment(true);
    try {
      if (selectedRdv.id < 0) {
        // RDV de démonstration (fallback hors-ligne, id négatif) : on simule
        // l'encaissement localement plutôt que d'appeler un backend qui ne
        // connaît pas cet id, pour que la démo reste utilisable sans API.
        await new Promise((resolve) => setTimeout(resolve, 400));
        const updated: Event = { ...selectedRdv, paymentStatus: 'paid_onsite', paymentMethod: method };
        setSelectedRdv(updated);
        setEventsByDate((prev) => {
          const list = prev[updated.date] ?? [];
          return { ...prev, [updated.date]: list.map((e) => (e.id === updated.id ? updated : e)) };
        });
        setPaymentMode(null);
        showToast(`Paiement ${method === 'cash' ? 'espèces' : 'carte'} enregistré ✅ (démo)`);
        return;
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch(`${API_BASE_URL}/reservations/${selectedRdv.id}/`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          payment_status: 'paid_onsite',
          payment_method: method,
          amount_paid: amount,
        }),
      });

      if (!res.ok) throw new Error(`payment-update-failed-${res.status}`);

      const updated: Event = { ...selectedRdv, paymentStatus: 'paid_onsite', paymentMethod: method };
      setSelectedRdv(updated);
      setEventsByDate((prev) => {
        const list = prev[updated.date] ?? [];
        return { ...prev, [updated.date]: list.map((e) => (e.id === updated.id ? updated : e)) };
      });
      setPaymentMode(null);

      // Encaissement enregistré : on génère et envoie la facture finale par email
      // (endpoint SendGrid côté backend — voir send_final_invoice).
      let invoiceSent = false;
      try {
        const invoiceRes = await fetch(`${API_BASE_URL}/reservations/${selectedRdv.id}/send-final-invoice/`, {
          method: 'POST',
          headers,
        });
        invoiceSent = invoiceRes.ok;
        if (!invoiceRes.ok) console.log('ERREUR ENVOI FACTURE:', invoiceRes.status);
      } catch (invoiceError) {
        console.log('ERREUR ENVOI FACTURE:', invoiceError);
      }

      const methodLabel = method === 'cash' ? 'espèces' : 'carte';
      showToast(
        invoiceSent
          ? `Paiement ${methodLabel} enregistré ✅ · Facture envoyée`
          : `Paiement ${methodLabel} enregistré ✅ (facture non envoyée)`
      );
    } catch (error) {
      console.log('ERREUR ENCAISSEMENT:', error);
      showToast("Erreur lors de l'encaissement");
    } finally {
      setSubmittingPayment(false);
    }
  };

  // Club WilloBarber : valide la récompense -5 € en attente du client.
  // Pose discount_eur sur le RDV côté backend (ligne "Réduction fidélité" sur
  // la facture et compta sur le net reçu). Idempotent côté serveur.
  const [confirmingRedemption, setConfirmingRedemption] = useState(false);
  const confirmPendingRedemption = async () => {
    if (!selectedRdv?.pendingRedemption) return;
    const redemptionId = selectedRdv.pendingRedemption.id;
    const amount = selectedRdv.pendingRedemption.amount_eur;
    setConfirmingRedemption(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(
        `${API_BASE_URL}/fidelity/redemption/${redemptionId}/confirm/`,
        { method: 'POST', headers, body: JSON.stringify({ reservation_id: selectedRdv.id }) },
      );
      if (!res.ok) throw new Error(`redemption-confirm-failed-${res.status}`);
      const updated: Event = {
        ...selectedRdv,
        pendingRedemption: null,
        discountEur: amount,
        amount: Math.max(0, selectedRdv.amount - amount),
      };
      setSelectedRdv(updated);
      setEventsByDate((prev) => {
        const list = prev[updated.date] ?? [];
        return { ...prev, [updated.date]: list.map((e) => (e.id === updated.id ? updated : e)) };
      });
    } catch (e) {
      console.warn('[Fidelity] confirm redemption failed', e);
    } finally {
      setConfirmingRedemption(false);
    }
  };

  const [downloadingInvoice, setDownloadingInvoice] = useState(false);

  // Addition de minutes à un "HH:MM" local, avec clamp (ne change jamais de
  // jour côté UI — le backend refuse déjà ce cas en 400 pour cohérence).
  const shiftHhmm = (hhmm: string, minutes: number): string => {
    const [h, m] = hhmm.split(':').map(Number);
    const total = Math.max(0, Math.min(24 * 60 - 1, h * 60 + m + minutes));
    const hh = Math.floor(total / 60).toString().padStart(2, '0');
    const mm = (total % 60).toString().padStart(2, '0');
    return `${hh}:${mm}`;
  };

  const appliquerRetard = async (minutes: number) => {
    if (!selectedRdv) return;
    if (selectedRdv.id < 0) {
      showToast('Décalage indisponible en mode démonstration.');
      return;
    }
    setSubmittingDelay(true);
    const original = selectedRdv;
    const optimisticTime = shiftHhmm(original.time, minutes);
    // Optimistic : carte déplacée tout de suite, rollback en catch.
    const optimistic: Event = { ...original, time: optimisticTime };
    setSelectedRdv(optimistic);
    setEventsByDate((prev) => {
      const list = prev[original.date] ?? [];
      const updated = list
        .map((e) => (e.id === original.id ? optimistic : e))
        .sort((a, b) => a.time.localeCompare(b.time));
      return { ...prev, [original.date]: updated };
    });
    try {
      const res = await coiffeurReservationsApi.delay(original.id, minutes);
      const confirmed: Event = { ...original, time: res.new_time };
      setSelectedRdv(confirmed);
      setEventsByDate((prev) => {
        const list = prev[original.date] ?? [];
        const updated = list
          .map((e) => (e.id === original.id ? confirmed : e))
          .sort((a, b) => a.time.localeCompare(b.time));
        return { ...prev, [original.date]: updated };
      });
      if (res.has_collision) {
        setCollidingIds(new Set([original.id, ...res.colliding_ids]));
        showToast(`Décalé à ${res.new_time} · ⚠ Chevauchement`);
      } else {
        setCollidingIds(new Set());
        const sign = minutes > 0 ? 'Retard' : 'Avance';
        showToast(`${sign} appliqué · ${res.new_time}`);
      }
      setDelayPanelOpen(false);
    } catch (error) {
      // Rollback.
      setSelectedRdv(original);
      setEventsByDate((prev) => {
        const list = prev[original.date] ?? [];
        const updated = list
          .map((e) => (e.id === original.id ? original : e))
          .sort((a, b) => a.time.localeCompare(b.time));
        return { ...prev, [original.date]: updated };
      });
      showToast(error instanceof Error ? error.message : 'Décalage impossible.');
    } finally {
      setSubmittingDelay(false);
    }
  };

  const telechargerFacture = async () => {
    if (!selectedRdv) return;

    if (selectedRdv.id < 0) {
      showToast('Facture indisponible en mode démonstration.');
      return;
    }
    if (Platform.OS !== 'web') {
      showToast('Le téléchargement de la facture est disponible sur la version web.');
      return;
    }

    setDownloadingInvoice(true);
    try {
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch(`${API_BASE_URL}/reservations/${selectedRdv.id}/invoice/`, { headers });
      if (!res.ok) throw new Error(`invoice-download-failed-${res.status}`);

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `facture-WB-${selectedRdv.id}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      console.log('ERREUR TELECHARGEMENT FACTURE:', error);
      showToast('Erreur lors du téléchargement de la facture');
    } finally {
      setDownloadingInvoice(false);
    }
  };

  const envoyerRappelsSms = async () => {
    if (!token) {
      showToast('Impossible d\'envoyer les rappels (non authentifié).');
      return;
    }

    setSendingReminders(true);
    try {
      const res = await fetch(`${API_BASE_URL}/reminders/send/`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(`reminders-send-failed-${res.status}`);

      showToast(`${data?.sent ?? 0} rappels envoyés !`);
    } catch (error) {
      console.log('ERREUR RAPPELS SMS:', error);
      showToast("Erreur lors de l'envoi des rappels.");
    } finally {
      setSendingReminders(false);
    }
  };

  const fetchClosedPeriods = async () => {
    setLoadingClosedPeriods(true);
    try {
      const res = await fetch(`${API_BASE_URL}/closed-periods/`);
      if (!res.ok) throw new Error(`closed-periods-fetch-failed-${res.status}`);
      const data: ClosedPeriod[] = await res.json();
      setClosedPeriods(data);
    } catch (error) {
      console.log('ERREUR CONGÉS:', error);
    } finally {
      setLoadingClosedPeriods(false);
    }
  };

  const fetchBarberLeaves = async () => {
    setLoadingBarberLeaves(true);
    try {
      const res = await fetch(`${API_BASE_URL}/barber-leaves/`);
      if (!res.ok) throw new Error(`barber-leaves-fetch-failed-${res.status}`);
      const data: BarberLeave[] = await res.json();
      setBarberLeaves(data);
    } catch (error) {
      console.log('ERREUR CONGÉS BARBIER:', error);
    } finally {
      setLoadingBarberLeaves(false);
    }
  };

  useEffect(() => {
    fetchClosedPeriods();
    fetchBarberLeaves();
  }, []);

  const congesCombined = useMemo<CongeListItem[]>(() => {
    const salon = closedPeriods.map((p) => ({ kind: 'salon' as const, ...p }));
    const barber = barberLeaves.map((l) => ({ kind: 'barber' as const, ...l }));
    return [...salon, ...barber].sort((a, b) => a.start_date.localeCompare(b.start_date));
  }, [closedPeriods, barberLeaves]);

  const ajouterConge = async () => {
    if (!congeStartInput || !congeEndInput || !congeReasonInput.trim()) {
      showToast('Merci de remplir date début, date fin et raison.');
      return;
    }
    if (!token) {
      showToast('Impossible d\'ajouter un congé (non authentifié).');
      return;
    }

    setSubmittingConge(true);
    try {
      const isIndividuel = selectedCongeBarbier !== 'all';
      const endpoint = isIndividuel ? 'barber-leaves' : 'closed-periods';
      const body = isIndividuel
        ? {
            barber: selectedCongeBarbier,
            start_date: congeStartInput,
            end_date: congeEndInput,
            reason: congeReasonInput.trim(),
          }
        : {
            start_date: congeStartInput,
            end_date: congeEndInput,
            reason: congeReasonInput.trim(),
          };

      const res = await fetch(`${API_BASE_URL}/${endpoint}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const message = data ? Object.values(data).flat().join(' ') : `Erreur ${res.status}`;
        throw new Error(message);
      }
      if (isIndividuel) {
        setBarberLeaves((prev) => [...prev, data].sort((a, b) => a.start_date.localeCompare(b.start_date)));
      } else {
        setClosedPeriods((prev) => [...prev, data].sort((a, b) => a.start_date.localeCompare(b.start_date)));
      }
      setCongeStartInput('');
      setCongeEndInput('');
      setCongeReasonInput('');
      setSelectedCongeBarbier('all');
      showToast('Congé ajouté ✅');
    } catch (error) {
      console.log('ERREUR AJOUT CONGÉ:', error);
      showToast(error instanceof Error ? error.message : "Erreur lors de l'ajout du congé.");
    } finally {
      setSubmittingConge(false);
    }
  };

  // Alert.alert() avec plusieurs boutons ne déclenche pas onPress sur Expo Web
  // (même limitation déjà rencontrée sur le bouton "Voir les détails" de la
  // sidebar client) — sur web on utilise donc window.confirm, natif on garde
  // Alert.alert mais enveloppé dans une Promise pour pouvoir l'awaiter.
  const confirmerSuppression = (message: string): Promise<boolean> => {
    if (Platform.OS === 'web') {
      return Promise.resolve(window.confirm(message));
    }
    return new Promise<boolean>((resolve) => {
      Alert.alert(
        'Confirmer la suppression',
        message,
        [
          { text: 'Annuler', onPress: () => resolve(false), style: 'cancel' },
          { text: 'Supprimer', onPress: () => resolve(true), style: 'destructive' },
        ],
      );
    });
  };

  const supprimerConge = async (id: number, label: string) => {
    const confirmer = await confirmerSuppression(`Supprimer le congé "${label}" ?`);
    if (!confirmer) return;

    if (!token) {
      showToast('Impossible de supprimer (non authentifié).');
      return;
    }
    setDeletingCongeId(id);
    try {
      const res = await fetch(`${API_BASE_URL}/closed-periods/${id}/`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`closed-period-delete-failed-${res.status}`);
      setClosedPeriods((prev) => prev.filter((p) => p.id !== id));
      showToast('Congé supprimé.');
    } catch (error) {
      console.log('ERREUR SUPPRESSION CONGÉ:', error);
      showToast('Erreur lors de la suppression du congé.');
    } finally {
      setDeletingCongeId(null);
    }
  };

  const supprimerBarberLeave = async (id: number, nomBarbier: string) => {
    const confirmer = await confirmerSuppression(`Supprimer le congé de ${nomBarbier} ?`);
    if (!confirmer) return;

    if (!token) {
      showToast('Impossible de supprimer (non authentifié).');
      return;
    }
    setDeletingBarberLeaveId(id);
    try {
      const res = await fetch(`${API_BASE_URL}/barber-leaves/${id}/`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`barber-leave-delete-failed-${res.status}`);
      setBarberLeaves((prev) => prev.filter((l) => l.id !== id));
      showToast('Congé supprimé.');
    } catch (error) {
      console.log('ERREUR SUPPRESSION CONGÉ BARBIER:', error);
      showToast('Erreur lors de la suppression du congé.');
    } finally {
      setDeletingBarberLeaveId(null);
    }
  };

  const toggleBarber = (b: Barber) => {
    setSelectedBarbers((prev) => (prev.includes(b) ? prev.filter((x) => x !== b) : [...prev, b]));
  };

  const goBack = () => {
    const d = new Date(currentDate);
    if (viewMode === 'Jour') d.setDate(d.getDate() - 1);
    if (viewMode === 'Semaine') d.setDate(d.getDate() - 7);
    if (viewMode === 'Mois') d.setMonth(d.getMonth() - 1);
    setCurrentDate(d);
  };

  const goNext = () => {
    const d = new Date(currentDate);
    if (viewMode === 'Jour') d.setDate(d.getDate() + 1);
    if (viewMode === 'Semaine') d.setDate(d.getDate() + 7);
    if (viewMode === 'Mois') d.setMonth(d.getMonth() + 1);
    setCurrentDate(d);
  };

  const goToDay = (d: Date) => {
    setCurrentDate(d);
    setViewMode('Jour');
  };

  const isToday = isSameDay(currentDate, new Date());

  // Badge « N en attente » (vue Jour) : inscrits de la journée, une requête.
  const currentIsoDate = `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}-${String(currentDate.getDate()).padStart(2, '0')}`;
  const waitlistBySlot = useDayWaitlist(viewMode === 'Jour' ? currentIsoDate : null, planningVersion);
  const [waitlistModal, setWaitlistModal] = useState<SlotWaitlistEntry[] | null>(null);

  // Créneaux libres : pas sur un jour passé (refusé par l'API) ni si l'API est injoignable.
  // Un salon sans aucun RDV (démo affichée) doit pouvoir créer le premier.
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const canBook = viewMode === 'Jour' && !!token && usingMockData !== 'error' && (isToday || currentDate >= startOfToday);
  const selectedBarberNames = useMemo(() => selectedBarbers.map((n) => String(n)), [selectedBarbers]);
  const daySlots = useDaySlots(canBook ? currentIsoDate : null, planningVersion, selectedBarberNames);
  const [bookingSlot, setBookingSlot] = useState<QuickBookingSlot | null>(null);
  const [sendingLinkId, setSendingLinkId] = useState<number | null>(null);
  const [notice, setNotice] = useState<ToastData | null>(null);
  const hideNotice = useCallback(() => setNotice(null), []);

  const surRdvCree = (booking: QuickBookingResponse, slot: QuickBookingSlot, email: EmailOutcome) => {
    setBookingSlot(null);
    setLocalVersion((v) => v + 1);
    setNotice({
      message: `RDV créé ✓ ${booking.user_first_name} à ${slot.time}`,
      subtitle: email ? EMAIL_OUTCOME_LABELS[email] : undefined,
      color: email === 'failed' ? '#FF9800' : NOTICE_GREEN,
      testID: 'planning-notice',
    });
  };

  const surCreneauPris = () => {
    setBookingSlot(null);
    setLocalVersion((v) => v + 1);
    setNotice({
      message: "Ce créneau vient d'être pris. Choisissez-en un autre.",
      color: NOTICE_RED,
      testID: 'planning-notice',
    });
  };

  const envoyerLienActivation = async (event: Event) => {
    if (event.clientId === null || sendingLinkId !== null) return;
    setSendingLinkId(event.id);
    try {
      const response = await coiffeurBookingApi.sendActivationLink(event.clientId);
      const failure = activationLinkFailure(response);
      setNotice({
        message: failure ?? `Lien envoyé par ${response.channel === 'email' ? 'email' : 'SMS'}`,
        color: failure ? NOTICE_RED : NOTICE_GREEN,
        testID: 'planning-notice',
      });
    } catch (error) {
      const data = error instanceof CoiffeurApiError ? error.data : null;
      setNotice({
        message: data?.error ?? "Le lien d'activation n'a pas pu être envoyé.",
        color: NOTICE_RED,
        testID: 'planning-notice',
      });
      // Compte activé entre-temps : le planning affiché est périmé.
      if (data?.code === 'already_active') setLocalVersion((v) => v + 1);
    } finally {
      setSendingLinkId(null);
    }
  };

  const dayEvents = useMemo(
    () => (eventsByDate[dateKey(currentDate)] ?? []).filter((e) => selectedBarbers.includes(e.barber)),
    [eventsByDate, currentDate, selectedBarbers]
  );

  const weekDays = useMemo(() => {
    const start = getWeekStart(currentDate);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return d;
    });
  }, [currentDate]);

  const monthDays = useMemo(() => getMonthGrid(currentDate), [currentDate]);
  const monthWeeks = useMemo(() => {
    const weeks: Date[][] = [];
    for (let i = 0; i < monthDays.length; i += 7) weeks.push(monthDays.slice(i, i + 7));
    return weeks;
  }, [monthDays]);

  return (
    <>
    <CoiffeurScreen active="planning">
      <View style={styles.headerRow}>
        <Text style={styles.title}>Planning</Text>
        {/* Désactivé temporairement — à réactiver en octobre
        <TouchableOpacity
          style={[styles.remindersBtn, sendingReminders && styles.remindersBtnDisabled]}
          onPress={envoyerRappelsSms}
          disabled={sendingReminders}
        >
          <Text style={styles.remindersBtnText}>
            {sendingReminders ? 'Envoi…' : '📱 Envoyer rappels SMS'}
          </Text>
        </TouchableOpacity>
        */}
      </View>

      {usingMockData && (
        <View style={styles.mockBanner}>
          <Text style={styles.mockBannerText}>
            ⚠️ Aperçu de démonstration — API indisponible ou sans réservation, données fictives affichées.
          </Text>
        </View>
      )}

      <View style={styles.statsGrid}>
        <View style={styles.statCard}>
          <Text style={styles.statLabel}>RDV SEMAINE</Text>
          <Text style={styles.statValue}>42</Text>
        </View>
        <View style={styles.statCard}>
          <Text style={styles.statLabel}>TEMPS RÉSERVÉ</Text>
          <Text style={styles.statValue}>31h</Text>
        </View>
        <View style={styles.statCard}>
          <Text style={styles.statLabel}>CA PRÉVISIONNEL</Text>
          <Text style={styles.statValue}>1 840€</Text>
        </View>
        <View style={styles.statCard}>
          <Text style={styles.statLabel}>TAUX REMPLISSAGE</Text>
          <Text style={styles.statValue}>78%</Text>
        </View>
      </View>

      {isTablet ? (
        <View style={styles.tabletToolbar}>
          <View style={styles.tabletToolbarRow}>
            <View style={styles.dateNavCompact}>
              <TouchableOpacity style={styles.navBtn} onPress={goBack} accessibilityRole="button" accessibilityLabel="Période précédente">
                <ChevronLeftIcon size={14} />
              </TouchableOpacity>
              <Text style={styles.dateTextCompact}>{formatDateLabel(currentDate, viewMode)}</Text>
              <TouchableOpacity style={styles.navBtn} onPress={goNext} accessibilityRole="button" accessibilityLabel="Période suivante">
                <ChevronRightIcon size={14} />
              </TouchableOpacity>
            </View>

            <View style={styles.viewToggleCompact}>
              {VIEW_MODES.map((mode) => (
                <TouchableOpacity
                  key={mode}
                  style={[styles.viewToggleItemCompact, viewMode === mode && styles.viewToggleItemActive]}
                  onPress={() => setViewMode(mode)}
                >
                  <Text
                    style={[styles.viewToggleText, viewMode === mode && styles.viewToggleTextActive]}
                    numberOfLines={1}
                  >
                    {mode}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>

          <View style={styles.filterRow}>
            {barbersLoading && <Text style={styles.chipText}>Chargement…</Text>}
            {barbers.map((b) => {
              const active = selectedBarbers.includes(b.name);
              return (
                <TouchableOpacity
                  key={b.id}
                  style={[styles.chip, !active && styles.chipInactive]}
                  onPress={() => toggleBarber(b.name)}
                >
                  <View style={[styles.chipDot, { backgroundColor: b.color }]} />
                  <Text style={styles.chipText}>{b.name}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      ) : (
        <>
          <View style={styles.dateNav}>
            <TouchableOpacity style={styles.navBtn} onPress={goBack} accessibilityRole="button" accessibilityLabel="Période précédente">
              <ChevronLeftIcon size={14} />
            </TouchableOpacity>
            <Text style={styles.dateText}>{formatDateLabel(currentDate, viewMode)}</Text>
            <TouchableOpacity style={styles.navBtn} onPress={goNext} accessibilityRole="button" accessibilityLabel="Période suivante">
              <ChevronRightIcon size={14} />
            </TouchableOpacity>
          </View>

          <View style={styles.viewToggle}>
            {VIEW_MODES.map((mode) => (
              <TouchableOpacity
                key={mode}
                style={[styles.viewToggleItem, viewMode === mode && styles.viewToggleItemActive]}
                onPress={() => setViewMode(mode)}
              >
                <Text style={[styles.viewToggleText, viewMode === mode && styles.viewToggleTextActive]}>{mode}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={styles.filterRow}>
            {barbersLoading && <Text style={styles.chipText}>Chargement…</Text>}
            {barbers.map((b) => {
              const active = selectedBarbers.includes(b.name);
              return (
                <TouchableOpacity
                  key={b.id}
                  style={[styles.chip, !active && styles.chipInactive]}
                  onPress={() => toggleBarber(b.name)}
                >
                  <View style={[styles.chipDot, { backgroundColor: b.color }]} />
                  <Text style={styles.chipText}>{b.name}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </>
      )}

      {viewMode === 'Jour' && (
        <>
          {daySlots.isClosed && <Text style={styles.slotsNote}>Salon fermé ce jour : aucun créneau libre.</Text>}
          {daySlots.error && (
            <TouchableOpacity onPress={() => setLocalVersion((v) => v + 1)}>
              <Text style={styles.slotsNote}>Créneaux libres indisponibles. Toucher pour réessayer.</Text>
            </TouchableOpacity>
          )}
          <DaySchedule
            // Cast as BarberName : DaySchedule / useDayWaitlist / QuickBookingModal
            // typent encore via l'union legacy 'Willo'|'Malik'|'Idris'. À nettoyer
            // dans fix/mobile-dynamic-barbers-full (chantier séparé).
            barbers={barbers
              .filter((b) => selectedBarbers.includes(b.name))
              .map((b) => ({ key: b.name as BarberName, color: b.color }))}
            events={dayEvents as unknown as (Event & { barber: BarberName })[]}
            slotsByBarber={daySlots.byBarber}
            isToday={isToday}
            waitlistCount={(e) => waitlistBySlot[waitlistSlotKey(e.barber, e.time)]?.length ?? 0}
            sendingLinkId={sendingLinkId}
            collidingIds={collidingIds}
            onSlotPress={(barber, time) => setBookingSlot({ barber, date: currentIsoDate, time })}
            onEventPress={ouvrirDetailRdv}
            onScanPress={ouvrirScanQr}
            onWaitlistPress={(e) => setWaitlistModal(waitlistBySlot[waitlistSlotKey(e.barber, e.time)])}
            onSendLinkPress={envoyerLienActivation}
          />
        </>
      )}

      {viewMode === 'Semaine' && (
        <View style={styles.weekGrid}>
          {weekDays.map((d) => {
            const today = isSameDay(d, new Date());
            const events = (eventsByDate[dateKey(d)] ?? []).filter((e) => selectedBarbers.includes(e.barber));
            return (
              <TouchableOpacity
                key={dateKey(d)}
                style={[styles.weekColumn, today && styles.weekColumnToday]}
                onPress={() => goToDay(d)}
              >
                <Text style={styles.weekDayHeader}>
                  {capitalize(d.toLocaleDateString('fr-FR', { weekday: 'short' })).replace('.', '')} {d.getDate()}
                </Text>
                {events.map((e) => {
                  const cancelled = isCancelledStatus(e.status);
                  const style = findStyle(barbers, e.barber);
                  return (
                    <TouchableOpacity
                      key={e.id}
                      activeOpacity={0.8}
                      onPress={() => ouvrirDetailRdv(e)}
                      style={[
                        styles.weekEventCard,
                        { backgroundColor: cancelled ? 'rgba(192,57,43,0.08)' : style.bg, borderLeftColor: cancelled ? '#C0392B' : style.border },
                      ]}
                    >
                      <Text style={[styles.weekEventText, { color: cancelled ? '#C0392B' : style.border }]} numberOfLines={1}>
                        {e.time}{e.paymentStatus !== 'unpaid' ? ' ✅' : ''}{cancelled ? ' · Annulé' : ''}
                      </Text>
                      <Text style={styles.weekEventClient} numberOfLines={1}>
                        {e.client}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      {viewMode === 'Mois' && (
        <View style={styles.monthGrid}>
          <View style={styles.monthWeekRow}>
            {WEEKDAY_LABELS.map((label, i) => (
              <View key={`${label}-${i}`} style={styles.monthDayCell}>
                <Text style={styles.monthHeaderLabel}>{label}</Text>
              </View>
            ))}
          </View>
          {monthWeeks.map((week, wi) => (
            <View key={wi} style={styles.monthWeekRow}>
              {week.map((d) => {
                const inMonth = d.getMonth() === currentDate.getMonth();
                const today = isSameDay(d, new Date());
                const hasEvents = (eventsByDate[dateKey(d)] ?? []).length > 0;
                return (
                  <TouchableOpacity
                    key={dateKey(d)}
                    style={styles.monthDayCell}
                    onPress={() => goToDay(d)}
                  >
                    <View style={[styles.monthDayNumberWrap, today && styles.monthDayToday]}>
                      <Text style={[styles.monthDayNumber, !inMonth && styles.monthDayOutside]}>{d.getDate()}</Text>
                    </View>
                    {hasEvents && <View style={styles.monthDayDot} />}
                  </TouchableOpacity>
                );
              })}
            </View>
          ))}
        </View>
      )}

      <View style={styles.congesSection}>
        <Text style={styles.congesTitle}>🏖️ Congés & Fermetures</Text>

        <View style={styles.congesForm}>
          <View style={styles.congesFormRow}>
            <View style={styles.congesFormField}>
              <Text style={styles.congesFieldLabel}>DÉBUT</Text>
              <TextInput
                style={styles.congesInput}
                value={congeStartInput}
                onChangeText={(text) => handleDateInputChange(text, setCongeStartInput)}
                placeholder="AAAA-MM-JJ"
                placeholderTextColor={CC.textSecondary}
                editable={!submittingConge}
              />
            </View>
            <View style={styles.congesFormField}>
              <Text style={styles.congesFieldLabel}>FIN</Text>
              <TextInput
                style={styles.congesInput}
                value={congeEndInput}
                onChangeText={(text) => handleDateInputChange(text, setCongeEndInput)}
                placeholder="AAAA-MM-JJ"
                placeholderTextColor={CC.textSecondary}
                editable={!submittingConge}
              />
            </View>
          </View>
          <View style={styles.congesFormField}>
            <Text style={styles.congesFieldLabel}>BARBIER</Text>
            <View style={styles.filterRow}>
              <TouchableOpacity
                style={[styles.chip, selectedCongeBarbier !== 'all' && styles.chipInactive]}
                onPress={() => setSelectedCongeBarbier('all')}
                disabled={submittingConge}
              >
                <Text style={styles.chipText}>Tout le salon</Text>
              </TouchableOpacity>
              {barbers.map((b) => {
                const active = selectedCongeBarbier === b.name;
                return (
                  <TouchableOpacity
                    key={b.id}
                    style={[styles.chip, !active && styles.chipInactive]}
                    onPress={() => setSelectedCongeBarbier(b.name)}
                    disabled={submittingConge}
                  >
                    <View style={[styles.chipDot, { backgroundColor: b.color }]} />
                    <Text style={styles.chipText}>{b.name}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
          <View style={styles.congesFormField}>
            <Text style={styles.congesFieldLabel}>RAISON</Text>
            <TextInput
              style={styles.congesInput}
              value={congeReasonInput}
              onChangeText={setCongeReasonInput}
              placeholder="Ex : Vacances, Jour férié…"
              placeholderTextColor={CC.textSecondary}
              editable={!submittingConge}
            />
          </View>
          <TouchableOpacity
            style={[styles.congesAddBtn, submittingConge && styles.btnDisabled]}
            onPress={ajouterConge}
            disabled={submittingConge}
          >
            <Text style={styles.congesAddBtnText}>
              {submittingConge ? 'Ajout…' : '+ Ajouter un congé'}
            </Text>
          </TouchableOpacity>
        </View>

        {loadingClosedPeriods || loadingBarberLeaves ? (
          <Text style={styles.congesEmpty}>Chargement…</Text>
        ) : congesCombined.length === 0 ? (
          <Text style={styles.congesEmpty}>Aucun congé ou fermeture enregistré.</Text>
        ) : (
          <View style={styles.congesList}>
            {congesCombined.map((item) => {
              const isDeleting = item.kind === 'salon'
                ? deletingCongeId === item.id
                : deletingBarberLeaveId === item.id;
              return (
                <View key={`${item.kind}-${item.id}`} style={styles.congeItem}>
                  <View style={styles.congeItemInfo}>
                    <Text style={styles.congeItemDates}>
                      {item.kind === 'barber'
                        ? `🏖️ ${item.barber} — ${formatCongeRange(item.start_date, item.end_date)}`
                        : (item.start_date === item.end_date ? item.start_date : `${item.start_date} → ${item.end_date}`)}
                    </Text>
                    <Text style={styles.congeItemReason}>{item.reason}</Text>
                  </View>
                  <TouchableOpacity
                    style={styles.congeDeleteBtn}
                    onPress={() => (
                      item.kind === 'salon'
                        ? supprimerConge(item.id, item.reason || `${item.start_date} → ${item.end_date}`)
                        : supprimerBarberLeave(item.id, item.barber)
                    )}
                    disabled={isDeleting}
                  >
                    <Text style={styles.congeDeleteBtnText}>
                      {isDeleting ? '…' : 'Supprimer'}
                    </Text>
                  </TouchableOpacity>
                </View>
              );
            })}
          </View>
        )}
      </View>
    </CoiffeurScreen>

    <Modal
      visible={rdvDetailVisible}
      transparent
      animationType="fade"
      onRequestClose={fermerDetailRdv}
    >
      <Pressable style={styles.rdvOverlay} onPress={fermerDetailRdv}>
        <Pressable style={styles.rdvCard} onPress={(e) => e.stopPropagation()}>
          <TouchableOpacity style={styles.rdvCloseBtn} onPress={fermerDetailRdv}>
            <CloseIcon size={13} />
          </TouchableOpacity>

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 16 }}
          >
          {selectedRdv && (
            <>
              <View style={[styles.rdvBarberCircle, { backgroundColor: findStyle(barbers, selectedRdv.barber).border }]}>
                <Text style={styles.rdvBarberInitial}>{(selectedRdv.barber ?? '').charAt(0).toUpperCase()}</Text>
              </View>

              <Text style={styles.rdvTitle}>{selectedRdv.service}</Text>
              <Text style={styles.rdvSubtitle}>avec {selectedRdv.barber}</Text>

              <View style={styles.rdvDetailsBlock}>
                <View style={styles.rdvDetailRow}>
                  <PersonIcon size={16} color={CC.textSecondary} />
                  <View>
                    <Text style={styles.rdvDetailLabel}>CLIENT</Text>
                    <Text style={styles.rdvDetailValue}>{selectedRdv.client}</Text>
                  </View>
                </View>
                <View style={styles.rdvDetailRow}>
                  <CalendarIcon size={16} color={CC.textSecondary} />
                  <View>
                    <Text style={styles.rdvDetailLabel}>HEURE</Text>
                    <Text style={styles.rdvDetailValue}>{selectedRdv.time}</Text>
                  </View>
                </View>
                <View style={styles.rdvDetailRow}>
                  <ScissorsIcon size={16} color={CC.textSecondary} />
                  <View>
                    <Text style={styles.rdvDetailLabel}>PRESTATION</Text>
                    <Text style={styles.rdvDetailValue}>{selectedRdv.service}</Text>
                  </View>
                </View>
                <View style={styles.rdvDetailRow}>
                  <UsersIcon size={16} color={CC.textSecondary} />
                  <View>
                    <Text style={styles.rdvDetailLabel}>BARBIER</Text>
                    <Text style={styles.rdvDetailValue}>{selectedRdv.barber}</Text>
                  </View>
                </View>
                <View style={styles.rdvDetailRow}>
                  <Text style={styles.rdvAmountIcon}>€</Text>
                  <View>
                    <Text style={styles.rdvDetailLabel}>MONTANT</Text>
                    <Text style={styles.rdvDetailValue}>{fmtEuro(selectedRdv.amount)}</Text>
                  </View>
                </View>
              </View>

              {selectedRdv.pendingRedemption && (
                <View style={styles.redemptionBanner}>
                  <Text style={styles.redemptionBannerTitle}>
                    ★ Réduction fidélité {fmtEuro(selectedRdv.pendingRedemption.amount_eur)} à appliquer
                  </Text>
                  <Text style={styles.redemptionBannerSub}>
                    Le client veut utiliser sa récompense Club WilloBarber sur ce RDV.
                  </Text>
                  <TouchableOpacity
                    style={[styles.redemptionBtn, confirmingRedemption && styles.btnDisabled]}
                    onPress={confirmPendingRedemption}
                    disabled={confirmingRedemption}
                  >
                    <Text style={styles.redemptionBtnText}>
                      {confirmingRedemption ? 'Validation…' : 'Confirmer la réduction'}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}
              {!selectedRdv.pendingRedemption && (selectedRdv.discountEur ?? 0) > 0 && (
                <View style={styles.redemptionAppliedPill}>
                  <Text style={styles.redemptionAppliedText}>
                    ✓ Réduction fidélité −{fmtEuro(selectedRdv.discountEur ?? 0)} appliquée
                  </Text>
                </View>
              )}

              <View style={styles.paymentStatusRow}>
                <Text style={styles.rdvDetailLabel}>STATUT PAIEMENT</Text>
                {selectedRdv.paymentStatus !== 'unpaid' ? (
                  <View style={styles.paidBadge}>
                    <Text style={styles.paidBadgeText}>Payé ✅</Text>
                  </View>
                ) : (
                  <View style={styles.unpaidBadge}>
                    <Text style={styles.unpaidBadgeText}>Non payé</Text>
                  </View>
                )}
              </View>

              {selectedRdv.paymentStatus !== 'unpaid' && (
                <TouchableOpacity
                  style={[styles.downloadInvoiceBtn, downloadingInvoice && styles.btnDisabled]}
                  onPress={telechargerFacture}
                  disabled={downloadingInvoice}
                >
                  <Text style={styles.downloadInvoiceBtnText}>
                    {downloadingInvoice ? 'Téléchargement…' : '📄 Télécharger la facture'}
                  </Text>
                </TouchableOpacity>
              )}

              {selectedRdv.paymentStatus === 'unpaid' && (
                <View style={styles.paymentActionsBlock}>
                  {paymentMode === null && (
                    <View style={styles.paymentMethodRow}>
                      <TouchableOpacity
                        style={styles.paymentMethodBtn}
                        onPress={() => setPaymentMode('cash')}
                        disabled={submittingPayment}
                      >
                        <Text style={styles.paymentMethodBtnText}>💵 Cash</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.paymentMethodBtn}
                        onPress={() => confirmPayment('card', selectedRdv.amount)}
                        disabled={submittingPayment}
                      >
                        <Text style={styles.paymentMethodBtnText}>💳 Carte</Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  {paymentMode === 'cash' && (
                    <View style={styles.cashBlock}>
                      <Text style={styles.rdvDetailLabel}>MONTANT REÇU</Text>
                      <TextInput
                        style={styles.cashInput}
                        value={cashAmountInput}
                        onChangeText={setCashAmountInput}
                        keyboardType="decimal-pad"
                        placeholder="0.00"
                        placeholderTextColor={CC.textSecondary}
                        editable={!submittingPayment}
                      />
                      <TouchableOpacity
                        style={[styles.validateBtn, submittingPayment && styles.btnDisabled]}
                        disabled={submittingPayment}
                        onPress={() => confirmPayment('cash', parseFloat(cashAmountInput.replace(',', '.')) || 0)}
                      >
                        <Text style={styles.validateBtnText}>
                          {submittingPayment ? 'Validation…' : "Valider l'encaissement"}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              )}

              {selectedRdv.isWalkIn && !isCancelledStatus(selectedRdv.status) && (
                <TouchableOpacity
                  style={styles.downloadInvoiceBtn}
                  onPress={() => {
                    // Fermé d'abord : le toast s'affiche sous le modal.
                    fermerDetailRdv();
                    envoyerLienActivation(selectedRdv);
                  }}
                  disabled={sendingLinkId !== null}
                >
                  <Text style={styles.downloadInvoiceBtnText}>📧 Envoyer lien d'activation (SMS)</Text>
                </TouchableOpacity>
              )}

              {/* Retard client : seulement pour un RDV actif (pas annulé, pas no-show). */}
              {!isCancelledStatus(selectedRdv.status) && selectedRdv.status !== 'no_show' && (
                <View style={styles.delayBlock}>
                  <TouchableOpacity
                    style={styles.delayToggleBtn}
                    onPress={() => setDelayPanelOpen((v) => !v)}
                    disabled={submittingDelay}
                  >
                    <Text style={styles.delayToggleBtnText}>
                      {delayPanelOpen ? '✕ Fermer' : '⏱ Retard client'}
                    </Text>
                  </TouchableOpacity>
                  {delayPanelOpen && (
                    <View style={styles.delayPanel}>
                      <Text style={styles.delayGroupLabel}>Retarder</Text>
                      <View style={styles.delayChipsRow}>
                        {[10, 15, 20].map((m) => (
                          <TouchableOpacity
                            key={`plus-${m}`}
                            style={[styles.delayChip, styles.delayChipRetard, submittingDelay && styles.btnDisabled]}
                            onPress={() => appliquerRetard(m)}
                            disabled={submittingDelay}
                            accessibilityLabel={`Décaler de ${m} minutes`}
                          >
                            <Text style={styles.delayChipRetardText}>+{m} min</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                      <Text style={styles.delayGroupLabel}>Avancer</Text>
                      <View style={styles.delayChipsRow}>
                        {[10, 15, 20].map((m) => (
                          <TouchableOpacity
                            key={`minus-${m}`}
                            style={[styles.delayChip, styles.delayChipAvance, submittingDelay && styles.btnDisabled]}
                            onPress={() => appliquerRetard(-m)}
                            disabled={submittingDelay}
                            accessibilityLabel={`Avancer de ${m} minutes`}
                          >
                            <Text style={styles.delayChipAvanceText}>−{m} min</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    </View>
                  )}
                </View>
              )}

              <View style={styles.rdvDivider} />

              <View style={styles.rdvActionsRow}>
                <TouchableOpacity style={styles.rdvCancelBtn} onPress={fermerDetailRdv}>
                  <Text style={styles.rdvCancelBtnText}>Fermer</Text>
                </TouchableOpacity>
                {/* Désactivé temporairement — à réactiver en octobre
                <TouchableOpacity style={styles.rdvCallBtn}>
                  <Text style={styles.rdvCallBtnText}>Appeler</Text>
                </TouchableOpacity>
                */}
              </View>
            </>
          )}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>

    <Modal
      visible={scanModalVisible}
      transparent
      animationType="fade"
      onRequestClose={fermerScanQr}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
      <Pressable style={styles.rdvOverlay} onPress={fermerScanQr}>
        <Pressable style={[styles.rdvCard, styles.scanCard]} onPress={(e) => e.stopPropagation()}>
          <TouchableOpacity style={styles.rdvCloseBtn} onPress={fermerScanQr}>
            <CloseIcon size={13} />
          </TouchableOpacity>

          <ScrollView
            style={styles.scanCardScroll}
            contentContainerStyle={styles.scanCardScrollContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={styles.rdvTitle}>📱 Scanner QR</Text>
            {scanTarget && !scanResult && (
              <Text style={styles.rdvSubtitle}>
                RDV {scanTarget.time} · {scanTarget.client}
              </Text>
            )}

            {scanResult ? (
              <View style={styles.checkinResultBlock}>
                <Text style={styles.checkinResultText}>
                  ✅ Check-in confirmé — {scanResult.clientName} · {scanResult.serviceName}
                </Text>
                {scanResult.alreadyCheckedIn && (
                  <Text style={styles.checkinResultNote}>Ce client avait déjà été check-in précédemment.</Text>
                )}
                <TouchableOpacity style={[styles.rdvCallBtn, { marginTop: 16 }]} onPress={fermerScanQr}>
                  <Text style={styles.rdvCallBtnText}>Fermer</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <>
                <View style={[styles.congesFormField, { marginTop: 16, marginBottom: 8 }]}>
                  <Text style={styles.congesFieldLabel}>UUID DU QR CODE</Text>
                  <TextInput
                    style={[styles.congesInput, styles.scanUuidInput]}
                    value={scanUuidInput}
                    onChangeText={setScanUuidInput}
                    placeholder="ex : 497a59df-d625-4321-b2ac-1dc71aa8bb6f"
                    placeholderTextColor={CC.textSecondary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    multiline
                    scrollEnabled
                    editable={!scanning}
                  />
                </View>
                {scanError && <Text style={styles.checkinErrorText}>{scanError}</Text>}
                <TouchableOpacity
                  style={[styles.validateBtn, scanning && styles.btnDisabled, { marginTop: 8 }]}
                  onPress={validerCheckin}
                  disabled={scanning}
                >
                  <Text style={styles.validateBtnText}>
                    {scanning ? 'Validation…' : 'Valider check-in'}
                  </Text>
                </TouchableOpacity>
              </>
            )}
          </ScrollView>
        </Pressable>
      </Pressable>
      </KeyboardAvoidingView>
    </Modal>

    {toastMessage && (
      <View style={styles.toastContainer} pointerEvents="none">
        <View style={styles.toast}>
          <Text style={styles.toastText}>{toastMessage}</Text>
        </View>
      </View>
    )}
    <WaitlistSlotModal entries={waitlistModal} onClose={() => setWaitlistModal(null)} />
    <QuickBookingModal
      slot={bookingSlot}
      onClose={() => setBookingSlot(null)}
      onCreated={surRdvCree}
      onSlotTaken={surCreneauPris}
    />
    <NotificationToast toast={notice} onHide={hideNotice} />
    </>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    marginBottom: 18,
  },
  title: {
    fontFamily: SERIF,
    fontWeight: '600',
    fontSize: 30,
    color: CC.black,
  },
  remindersBtn: {
    backgroundColor: CC.gold,
    borderRadius: 100,
    paddingVertical: 11,
    paddingHorizontal: 16,
  },
  remindersBtnDisabled: {
    opacity: 0.6,
  },
  remindersBtnText: {
    color: CC.white,
    fontWeight: '600',
    fontSize: 13,
  },
  mockBanner: {
    backgroundColor: CC.errorBg,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginBottom: 14,
  },
  mockBannerText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: CC.errorText,
  },
  statsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 18,
  },
  statCard: {
    width: '47%',
    backgroundColor: CC.white,
    borderRadius: 14,
    padding: 14,
  },
  statLabel: {
    fontSize: 10.5,
    fontWeight: '600',
    color: CC.textSecondary,
    letterSpacing: 1,
    marginBottom: 8,
  },
  statValue: {
    fontFamily: SERIF,
    fontWeight: '700',
    fontSize: 22,
    color: CC.black,
  },
  dateNav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    marginBottom: 14,
  },
  tabletToolbar: {
    marginBottom: 4,
  },
  tabletToolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  dateNavCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  dateTextCompact: {
    fontSize: 15,
    fontWeight: '700',
    color: CC.black,
    minWidth: 170,
    textAlign: 'center',
  },
  viewToggleCompact: {
    flexDirection: 'row',
    backgroundColor: CC.barTrackBg,
    borderRadius: 9,
    padding: 3,
    width: 240,
  },
  navBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: CC.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: CC.white,
  },
  dateText: {
    fontSize: 14,
    fontWeight: '700',
    color: CC.black,
    minWidth: 100,
    textAlign: 'center',
  },
  viewToggle: {
    flexDirection: 'row',
    backgroundColor: CC.barTrackBg,
    borderRadius: 9,
    padding: 3,
    marginBottom: 14,
  },
  viewToggleItem: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 7,
    alignItems: 'center',
  },
  viewToggleItemCompact: {
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 4,
    borderRadius: 7,
    alignItems: 'center',
  },
  viewToggleItemActive: {
    backgroundColor: CC.white,
  },
  viewToggleText: {
    fontSize: 12.5,
    color: CC.textSecondary,
    fontWeight: '600',
  },
  viewToggleTextActive: {
    color: CC.black,
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 18,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderColor: CC.border,
    borderRadius: 100,
    paddingVertical: 6,
    paddingHorizontal: 12,
    backgroundColor: CC.white,
  },
  chipInactive: {
    opacity: 0.4,
  },
  chipDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600',
    color: CC.black,
  },
  slotsNote: {
    fontSize: 12.5,
    color: CC.textSecondary,
    textAlign: 'center',
    marginBottom: 12,
  },
  weekGrid: {
    flexDirection: 'row',
  },
  weekColumn: {
    flex: 1,
    minHeight: 260,
    paddingHorizontal: 3,
    paddingTop: 4,
    borderRightWidth: 1,
    borderRightColor: CC.barTrackBg,
    borderRadius: 6,
  },
  weekColumnToday: {
    backgroundColor: 'rgba(201,168,76,0.08)',
  },
  weekDayHeader: {
    fontSize: 10,
    fontWeight: '700',
    color: CC.textSecondary,
    textAlign: 'center',
    marginBottom: 6,
  },
  weekEventCard: {
    borderRadius: 6,
    borderLeftWidth: 2,
    padding: 4,
    marginBottom: 4,
  },
  weekEventText: {
    fontSize: 9,
    fontWeight: '700',
  },
  weekEventClient: {
    fontSize: 8,
    color: 'rgba(255,255,255,0.85)',
    marginTop: 1,
  },
  monthGrid: {
    gap: 2,
  },
  monthWeekRow: {
    flexDirection: 'row',
  },
  monthDayCell: {
    flex: 1,
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthHeaderLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: CC.textSecondary,
  },
  monthDayNumberWrap: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthDayToday: {
    borderWidth: 1.5,
    borderColor: CC.gold,
  },
  monthDayNumber: {
    fontSize: 13,
    fontWeight: '600',
    color: CC.black,
  },
  monthDayOutside: {
    color: CC.textSecondary,
    opacity: 0.35,
  },
  monthDayDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: CC.gold,
    marginTop: 2,
  },
  rdvOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  rdvCard: {
    width: '100%',
    maxWidth: 360,
    maxHeight: '90%',
    backgroundColor: CC.white,
    borderRadius: 20,
    padding: 24,
  },
  scanCard: {
    minHeight: 320,
    maxHeight: '80%',
  },
  scanCardScroll: {
    maxHeight: '100%',
  },
  scanCardScrollContent: {
    paddingBottom: 80,
  },
  rdvCloseBtn: {
    position: 'absolute',
    top: 16,
    right: 16,
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: CC.trackBg,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  rdvBarberCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  rdvBarberInitial: {
    color: CC.white,
    fontWeight: '700',
    fontSize: 18,
  },
  rdvTitle: {
    fontFamily: SERIF,
    fontWeight: '700',
    fontSize: 22,
    color: CC.black,
    textAlign: 'center',
    marginBottom: 4,
  },
  rdvSubtitle: {
    fontSize: 13,
    color: CC.textSecondary,
    textAlign: 'center',
    marginBottom: 20,
  },
  rdvDetailsBlock: {
    gap: 12,
    marginBottom: 20,
  },
  rdvDetailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rdvDetailLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: CC.textSecondary,
    letterSpacing: 0.5,
  },
  rdvDetailValue: {
    fontSize: 14,
    fontWeight: '600',
    color: CC.black,
    marginTop: 1,
  },
  rdvAmountIcon: {
    width: 16,
    fontSize: 15,
    fontWeight: '700',
    color: CC.textSecondary,
    textAlign: 'center',
  },
  rdvDivider: {
    height: 1,
    backgroundColor: CC.trackBg,
    marginBottom: 16,
  },
  rdvActionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  rdvCancelBtn: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 100,
    borderWidth: 1,
    borderColor: CC.border,
    alignItems: 'center',
  },
  rdvCancelBtnText: {
    fontWeight: '600',
    color: CC.black,
  },
  rdvCallBtn: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 100,
    backgroundColor: CC.gold,
    alignItems: 'center',
  },
  rdvCallBtnText: {
    fontWeight: '700',
    color: CC.black,
  },

  paymentStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: CC.trackBg,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginBottom: 14,
  },
  redemptionBanner: {
    borderWidth: 1,
    borderColor: '#C9A84C',
    backgroundColor: 'rgba(201,168,76,0.08)',
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
  },
  redemptionBannerTitle: {
    color: '#C9A84C',
    fontWeight: '700',
    fontSize: 13,
  },
  redemptionBannerSub: {
    color: CC.textSecondary,
    fontSize: 11,
    marginTop: 4,
    marginBottom: 10,
  },
  redemptionBtn: {
    backgroundColor: '#C9A84C',
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
  },
  redemptionBtnText: {
    color: '#0A0908',
    fontWeight: '800',
    fontSize: 12,
    letterSpacing: 0.5,
  },
  redemptionAppliedPill: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderColor: '#8A6A2C',
    backgroundColor: 'rgba(201,168,76,0.12)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    marginBottom: 12,
  },
  redemptionAppliedText: {
    color: '#C9A84C',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  paidBadge: {
    backgroundColor: CC.successBg,
    borderRadius: 100,
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  paidBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: CC.successText,
  },
  unpaidBadge: {
    backgroundColor: CC.errorBg,
    borderRadius: 100,
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  unpaidBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: CC.errorText,
  },

  downloadInvoiceBtn: {
    paddingVertical: 12,
    borderRadius: 100,
    borderWidth: 1,
    borderColor: CC.inputBorder,
    backgroundColor: CC.cream,
    alignItems: 'center',
    marginBottom: 16,
  },
  downloadInvoiceBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: CC.black,
  },

  delayBlock: {
    marginBottom: 16,
  },
  delayToggleBtn: {
    paddingVertical: 12,
    borderRadius: 100,
    borderWidth: 1,
    borderColor: CC.inputBorder,
    backgroundColor: CC.cream,
    alignItems: 'center',
  },
  delayToggleBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: CC.black,
  },
  delayPanel: {
    marginTop: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: CC.cream,
    borderWidth: 1,
    borderColor: CC.inputBorder,
  },
  delayGroupLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: CC.textSecondary,
    letterSpacing: 0.5,
    marginBottom: 6,
    marginTop: 4,
  },
  delayChipsRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 6,
  },
  delayChip: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 100,
    alignItems: 'center',
    borderWidth: 1,
  },
  delayChipRetard: {
    backgroundColor: '#FFF1E6',
    borderColor: '#E05A2B',
  },
  delayChipRetardText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#9A3A12',
  },
  delayChipAvance: {
    backgroundColor: '#E8EEF5',
    borderColor: '#6B7A8E',
  },
  delayChipAvanceText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#3B4858',
  },

  paymentActionsBlock: {
    marginBottom: 16,
  },
  paymentMethodRow: {
    flexDirection: 'row',
    gap: 10,
  },
  paymentMethodBtn: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 100,
    borderWidth: 1,
    borderColor: CC.inputBorder,
    backgroundColor: CC.cream,
    alignItems: 'center',
  },
  paymentMethodBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: CC.black,
  },
  cashBlock: {
    gap: 8,
  },
  cashInput: {
    borderWidth: 1,
    borderColor: CC.inputBorder,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    fontWeight: '600',
    color: CC.black,
    backgroundColor: CC.cream,
  },
  validateBtn: {
    paddingVertical: 13,
    borderRadius: 100,
    backgroundColor: CC.gold,
    alignItems: 'center',
  },
  validateBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: CC.black,
  },
  btnDisabled: {
    opacity: 0.5,
  },

  checkinResultBlock: {
    marginTop: 16,
    alignItems: 'center',
  },
  checkinResultText: {
    fontSize: 15,
    fontWeight: '700',
    color: CC.black,
    textAlign: 'center',
    lineHeight: 22,
  },
  checkinResultNote: {
    fontSize: 12,
    color: CC.textSecondary,
    textAlign: 'center',
    marginTop: 8,
  },
  checkinErrorText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: CC.errorText,
    marginBottom: 4,
  },

  toastContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 40,
    alignItems: 'center',
  },
  toast: {
    backgroundColor: CC.black,
    borderRadius: 100,
    paddingVertical: 12,
    paddingHorizontal: 20,
    maxWidth: '90%',
  },
  toastText: {
    color: CC.white,
    fontSize: 13,
    fontWeight: '600',
  },

  congesSection: {
    marginTop: 28,
    backgroundColor: CC.white,
    borderRadius: 16,
    padding: 18,
  },
  congesTitle: {
    fontFamily: SERIF,
    fontWeight: '700',
    fontSize: 18,
    color: CC.black,
    marginBottom: 16,
  },
  congesForm: {
    gap: 12,
    marginBottom: 20,
  },
  congesFormRow: {
    flexDirection: 'row',
    gap: 12,
  },
  congesFormField: {
    flex: 1,
    gap: 6,
  },
  congesFieldLabel: {
    fontSize: 10.5,
    fontWeight: '600',
    color: CC.textSecondary,
    letterSpacing: 0.5,
  },
  congesInput: {
    borderWidth: 1,
    borderColor: CC.inputBorder,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
    fontWeight: '500',
    color: CC.black,
    backgroundColor: CC.cream,
  },
  scanUuidInput: {
    fontSize: 12,
    letterSpacing: 0.2,
    lineHeight: 17,
    minHeight: 68,
    maxHeight: 100,
    textAlignVertical: 'top',
    borderWidth: 1.5,
    borderColor: CC.gold,
  },
  congesAddBtn: {
    paddingVertical: 13,
    borderRadius: 100,
    backgroundColor: CC.gold,
    alignItems: 'center',
  },
  congesAddBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: CC.white,
  },
  congesEmpty: {
    fontSize: 13,
    color: CC.textSecondary,
    textAlign: 'center',
    paddingVertical: 12,
  },
  congesList: {
    gap: 10,
  },
  congeItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: CC.trackBg,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  congeItemInfo: {
    flex: 1,
    marginRight: 12,
  },
  congeItemDates: {
    fontSize: 13,
    fontWeight: '700',
    color: CC.black,
  },
  congeItemReason: {
    fontSize: 12,
    color: CC.textSecondary,
    marginTop: 2,
  },
  congeDeleteBtn: {
    borderWidth: 1,
    borderColor: CC.errorText,
    borderRadius: 100,
    paddingVertical: 7,
    paddingHorizontal: 12,
  },
  congeDeleteBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: CC.errorText,
  },
});
