// ─── Types ───────────────────────────────────────────────────────────────────

/** Chantier "service variantes V1.5" partie 2/2 — variante choisie sous un
 *  service parent (ex. « Taper bas » sous « Signature »). Même prix pour toutes
 *  les variantes d'un service : on ne porte ni `price` ni `duration` ici. */
export interface ApiServiceVariant {
  id: number;
  name: string;
  description: string;
  image_url: string | null;
  display_order: number;
}

export interface StaticService {
  id: string;
  cat: string;
  name: string;
  desc: string;
  dur: string;
  price: number;
  popular?: boolean;
  counter?: boolean;
  photo?: string;
  /** Valeur brute du champ category renvoyée par l'API, avant mapping — utile en debug. */
  rawCategory?: string;
  /** Variantes servies par /api/services/. Vide = service sans accordéon. Peuplé
   *  côté client par `fetchServiceVariants()` au premier render de l'étape 1. */
  variants?: ApiServiceVariant[];
}

export interface StaticBarber {
  id: string;
  /** Chantier #16 Phase 3 Commit 3 — pk Django du Barber. Peuplé par
   *  `mapApiBarberToStatic` quand le profil vient de `GET /api/barbers/` ;
   *  `undefined` pour les 3 entrées statiques servies hors ligne (fallback
   *  réseau). La création de RDV envoie `barber_id` quand il est présent,
   *  sinon retombe sur le champ string historique. */
  apiId?: number;
  initial: string;
  name: string;
  role: string;
  roleShort: string;
  avatarColor: string;
  rating: string;
  reviews: number;
  desc: string;
}

export type PaymentMethod = 'card' | 'apple' | 'google';
export type AmountChoice = 'deposit' | 'full';

export interface CardForm {
  prenom: string;
  nom: string;
  email: string;
  phone: string;
  cardNumber: string;
  expiry: string;
  cvc: string;
}

export interface BookingState {
  service: StaticService | null;
  childCount: number;
  barber: StaticBarber | null;
  date: Date | null;
  time: string | null;
  /** Chantier "service variantes V1.5" partie 2/2 — variante choisie sous le
   *  service parent (Signature → Taper bas…). Null tant que l'utilisateur n'a
   *  pas fait de choix, ou si le service n'a pas de variantes. */
  variant: ApiServiceVariant | null;
}

export interface SlotGroup {
  label: string;
  slots: string[];
}

// ─── Static data ──────────────────────────────────────────────────────────────

export const SERVICES: StaticService[] = [
  {
    id: 'signature',
    cat: 'COUPE HOMME',
    name: 'Signature WilloBarber',
    desc: 'Diagnostic capillaire, shampooing tonique, coupe ciseaux & finition rasoir.',
    dur: '45 min',
    price: 45,
    popular: true,
    photo: 'https://images.unsplash.com/photo-1517832606299-7ae9b720a186?w=800&q=80',
  },
  {
    id: 'barbe',
    cat: 'BARBE',
    name: "Taille & rasage à l'ancienne",
    desc: 'Serviette chaude, huile pré-rasage, rasoir droit.',
    dur: '30 min',
    price: 28,
    photo: 'https://images.unsplash.com/photo-1761148438883-e34e0289a214?w=800&q=80',
  },
  {
    id: 'rituel',
    cat: 'PACKAGE',
    name: 'Le Rituel',
    desc: 'Coupe signature + barbe + soin du visage. 1h15 hors du monde.',
    dur: '1h15',
    price: 75,
    popular: true,
    photo: 'https://images.unsplash.com/photo-1503951914875-452162b0f3f1?w=800&q=80',
  },
  {
    id: 'express',
    cat: 'COUPE HOMME',
    name: 'Coupe express',
    desc: 'Pour les habitués pressés. Le savoir-faire, version concentrée.',
    dur: '25 min',
    price: 28,
    photo: 'https://images.unsplash.com/photo-1622286342621-4bd786c2447c?w=800&q=80',
  },
  {
    id: 'camouflage',
    cat: 'COLORATION',
    name: 'Camouflage gris',
    desc: 'Pigmentation sur-mesure, sans ammoniaque. Discret. Naturel. Efficace.',
    dur: '40 min',
    price: 35,
    photo: 'https://images.unsplash.com/photo-1783908700793-ea8b35d6d53a?w=800&q=80',
  },
  {
    id: 'soin',
    cat: 'SOIN',
    name: 'Soin du visage',
    desc: "Gommage, masque à l'argile, modelage.",
    dur: '30 min',
    price: 32,
    photo: 'https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?w=800&q=80',
  },
  {
    id: 'enfant-15',
    cat: 'ENFANT',
    name: 'Coupe enfant −15 ans',
    desc: 'Coupe adaptée, ambiance détendue.',
    dur: '25 min',
    price: 15,
    counter: true,
    photo: 'https://images.unsplash.com/photo-1703792685152-d13e206924d8?w=800&q=80',
  },
  {
    id: 'enfant+15',
    cat: 'ENFANT',
    name: 'Coupe enfant +15 ans',
    desc: 'Coupe ado & jeune adulte, finitions précises au style du moment.',
    dur: '30 min',
    price: 20,
    counter: true,
    photo: 'https://images.unsplash.com/photo-1521490683712-35a1cb235d1c?w=800&q=80',
  },
];

export const BARBERS: StaticBarber[] = [
  {
    id: 'willo',
    initial: 'W',
    name: 'Willo',
    role: 'FONDATEUR & MASTER BARBER',
    roleShort: 'FONDATEUR',
    avatarColor: '#C9A84C',
    rating: '4,9',
    reviews: 312,
    desc: "30 ans de passion pour la coiffure, dont 10 ans d'excellence.",
  },
  {
    id: 'malik',
    initial: 'M',
    name: 'Malik',
    role: 'BARBIER SENIOR',
    roleShort: 'SENIOR',
    avatarColor: '#7A3B1E',
    rating: '4,9',
    reviews: 184,
    desc: "L'œil pour la barbe ciselée. Précis, rapide, efficace.",
  },
  {
    id: 'idris',
    initial: 'I',
    name: 'Idris',
    role: 'BARBIER & COLORISTE',
    roleShort: 'COLORISTE',
    avatarColor: '#1A6B4A',
    rating: '4,8',
    reviews: 96,
    desc: "La relève. Passionné de coupes classiques et de rasage à l'ancienne.",
  },
];

// Palette de fallback pour les nouveaux coiffeurs (hors Willo/Malik/Idris) :
// couleur d'avatar stable dérivée de l'id serveur, dans la même gamme que les
// 3 historiques.
const DYNAMIC_AVATAR_PALETTE = ['#C9A84C', '#7A3B1E', '#1A6B4A', '#4A5A6B', '#8B5A2B', '#555770'];

/** API `GET /api/barbers/` (serializer core). Seuls les champs utilisés ici
 *  sont déclarés — le serializer en expose d'autres (status, email, phone) qui
 *  ne concernent pas l'écran client.
 */
export interface ApiBarberRow {
  id: number;
  name: string;
  role: string;
  specialties: string[];
  is_active?: boolean;
  display_order?: number;
}

/** Chaque barbier historique garde son slug statique pour continuer à tirer
 *  ses traductions (`barbers.brb.<slug>.role/desc`). Les nouveaux coiffeurs
 *  reçoivent `api-<pk>` : la vue affichera leurs `role`/`specialties` direct
 *  depuis le serveur, sans i18n override.
 */
export function mapApiBarberToStatic(b: ApiBarberRow): StaticBarber {
  const normalized = (b.name ?? '').trim().toLowerCase();
  const historical = (['willo', 'malik', 'idris'] as const).find((slug) => normalized.startsWith(slug));
  if (historical) {
    const staticProfile = BARBERS.find((x) => x.id === historical) ?? BARBERS[0];
    // Préserve le pk serveur pour pouvoir envoyer `barber_id` au POST reservations
    // (chantier #16 Phase 3 Commit 3).
    return { ...staticProfile, apiId: b.id };
  }
  return {
    id: `api-${b.id}`,
    apiId: b.id,
    initial: (b.name ?? '?').charAt(0).toUpperCase(),
    name: b.name,
    role: (b.role ?? 'BARBIER').toUpperCase(),
    roleShort: (b.role ?? 'BARBIER').toUpperCase().split(' ').slice(0, 2).join(' '),
    avatarColor: DYNAMIC_AVATAR_PALETTE[b.id % DYNAMIC_AVATAR_PALETTE.length],
    rating: '—',
    reviews: 0,
    desc: (b.specialties ?? []).join(' · ') || '',
  };
}

// ─── Cache 5 min partagé par Step2Barber et autres écrans client ──────────

interface BarbersCache {
  value: StaticBarber[];
  fetchedAt: number;
}

const BARBERS_CACHE_TTL_MS = 5 * 60 * 1000;
let _barbersCache: BarbersCache | null = null;
let _barbersInflight: Promise<StaticBarber[]> | null = null;

function _barbersFromApi(rows: ApiBarberRow[]): StaticBarber[] {
  const seenIds = new Set<string>();
  const result: StaticBarber[] = [];
  for (const row of rows) {
    // Un barbier désactivé côté admin ne doit pas apparaître au client.
    if (row.is_active === false) continue;
    const mapped = mapApiBarberToStatic(row);
    if (seenIds.has(mapped.id)) continue;  // doublon (plusieurs "Willo …" seed)
    seenIds.add(mapped.id);
    result.push(mapped);
  }
  return result;
}

/** Fetch l'équipe réservable, avec cache 5 min. Fallback sur `BARBERS` en dur
 *  si le serveur répond une erreur ou une liste vide — la page de réservation
 *  doit rester utilisable hors ligne pour la démo.
 */
export async function fetchBookableBarbers(apiBaseUrl: string): Promise<StaticBarber[]> {
  const now = Date.now();
  if (_barbersCache && now - _barbersCache.fetchedAt < BARBERS_CACHE_TTL_MS) {
    return _barbersCache.value;
  }
  if (_barbersInflight) return _barbersInflight;

  _barbersInflight = (async () => {
    try {
      const res = await fetch(`${apiBaseUrl}/barbers/`);
      if (!res.ok) throw new Error(`barbers-list-${res.status}`);
      const rows: ApiBarberRow[] = await res.json();
      const mapped = _barbersFromApi(Array.isArray(rows) ? rows : []);
      const value = mapped.length > 0 ? mapped : BARBERS;
      _barbersCache = { value, fetchedAt: Date.now() };
      return value;
    } catch (e) {
      // Fallback silencieux : on log et on sert le tableau statique.
      console.log('BARBERS — fallback statique:', e);
      return BARBERS;
    } finally {
      _barbersInflight = null;
    }
  })();
  return _barbersInflight;
}

export function _resetBarbersCacheForTests() {
  _barbersCache = null;
  _barbersInflight = null;
}

// ─── Variantes de service : cache 5 min — chantier V1.5 partie 2 ──────────

interface ApiServiceWithVariants {
  id: number;
  name: string;
  variants?: ApiServiceVariant[];
}

interface ServiceVariantsCache {
  /** slug statique (SERVICES[i].id) → tableau de variantes triées par display_order. */
  bySlug: Record<string, ApiServiceVariant[]>;
  fetchedAt: number;
}

const SERVICE_VARIANTS_CACHE_TTL_MS = 5 * 60 * 1000;
let _serviceVariantsCache: ServiceVariantsCache | null = null;
let _serviceVariantsInflight: Promise<ServiceVariantsCache> | null = null;

/** Fetch le catalogue + les variantes nested, les range par slug statique
 *  (via `serviceSlugFromName`) et renvoie la map. Fallback silencieux : en cas
 *  d'erreur réseau, on retourne une map vide — les services s'affichent alors
 *  sans accordéon, comme avant le chantier. */
export async function fetchServiceVariants(apiBaseUrl: string): Promise<Record<string, ApiServiceVariant[]>> {
  const now = Date.now();
  if (_serviceVariantsCache && now - _serviceVariantsCache.fetchedAt < SERVICE_VARIANTS_CACHE_TTL_MS) {
    return _serviceVariantsCache.bySlug;
  }
  if (_serviceVariantsInflight) return (await _serviceVariantsInflight).bySlug;

  _serviceVariantsInflight = (async () => {
    try {
      const res = await fetch(`${apiBaseUrl}/services/`);
      if (!res.ok) throw new Error(`services-list-${res.status}`);
      const rows: ApiServiceWithVariants[] = await res.json();
      const bySlug: Record<string, ApiServiceVariant[]> = {};
      for (const row of rows || []) {
        const slug = serviceSlugFromName(row.name || '');
        if (!slug) continue;
        const variants = (row.variants ?? []).slice().sort((a, b) => a.display_order - b.display_order);
        if (variants.length > 0) bySlug[slug] = variants;
      }
      const value: ServiceVariantsCache = { bySlug, fetchedAt: Date.now() };
      _serviceVariantsCache = value;
      return value;
    } catch (e) {
      // Pas d'accordéon s'affichera — flow pré-chantier préservé.
      console.log('SERVICE_VARIANTS — fallback vide:', e);
      const empty: ServiceVariantsCache = { bySlug: {}, fetchedAt: Date.now() };
      _serviceVariantsCache = empty;
      return empty;
    } finally {
      _serviceVariantsInflight = null;
    }
  })();
  return (await _serviceVariantsInflight).bySlug;
}

export function _resetServiceVariantsCacheForTests() {
  _serviceVariantsCache = null;
  _serviceVariantsInflight = null;
}

// La grille du jour vient du backend (/slots/available/, calculée depuis les
// horaires réglés par le coiffeur — cf. backend/core/slots.py) ; on ne fait ici
// que la ranger par tranche. Pas d'une case : 30 min.
export const SLOT_STEP_MINUTES = 30;

const SLOT_GROUP_BOUNDS = [
  { label: 'MATINÉE', until: 13 * 60 },
  { label: 'APRÈS-MIDI', until: 17 * 60 },
  { label: 'SOIRÉE', until: 24 * 60 },
];

export function groupSlots(slots: string[]): SlotGroup[] {
  let from = 0;
  return SLOT_GROUP_BOUNDS.map(({ label, until }) => {
    const group = { label, slots: slots.filter((s) => hhmmToMinutes(s) >= from && hhmmToMinutes(s) < until) };
    from = until;
    return group;
  }).filter((g) => g.slots.length > 0);
}

export const LOYALTY_DISCOUNT = 5;

export const ACOMPTE_FIXE = 5;

// Repli tant que les horaires du jour ne sont pas chargés (anciens horaires fixes).
export const DEFAULT_CLOSING_MINUTES = 21 * 60;

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Slug statique (clé `services.svc.<slug>.*` des traductions) d'un service
 *  Django, déduit de son nom (seul champ commun, cf. GET /api/services/). */
export function serviceSlugFromName(rawName: string): string | null {
  const name = rawName.toLowerCase();
  if (name.includes('signature')) return 'signature';
  if (name.includes('taille')) return 'barbe';
  if (name.includes('rituel')) return 'rituel';
  if (name.includes('express')) return 'express';
  if (name.includes('camouflage')) return 'camouflage';
  if (name.includes('soin')) return 'soin';
  if (name.includes('enfant')) {
    if (name.includes('−15') || name.includes('-15') || name.includes('moins')) return 'enfant-15';
    if (name.includes('+15') || name.includes('plus')) return 'enfant+15';
    // Ancienne clé générique pour compatibilité.
    return 'enfant';
  }
  return null;
}

const JOURS_FR   = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
const MOIS_FR    = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const MOIS_SHORT = ['jan', 'fév', 'mar', 'avr', 'mai', 'juin', 'juil', 'août', 'sep', 'oct', 'nov', 'déc'];
const JOURS_SHORT = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];

export function formatDateFr(date: Date): string {
  return `${JOURS_FR[date.getDay()]} ${date.getDate()} ${MOIS_FR[date.getMonth()]}`;
}

export function formatSlot(slot: string): string {
  return slot.replace(':', 'h');
}

export function formatDateTimeFr(date: Date, slot: string): string {
  return `${formatDateFr(date)} · ${formatSlot(slot)}`;
}

export function formatDateShortFr(date: Date): string {
  const j = JOURS_SHORT[date.getDay()];
  const d = date.getDate();
  const m = MOIS_FR[date.getMonth()];
  return `${(j ?? '').charAt(0).toUpperCase() + (j ?? '').slice(1, 3)}. ${d} ${m}`;
}

export function dayBeforeLabel(date: Date): string {
  const d = new Date(date);
  d.setDate(d.getDate() - 1);
  return `${d.getDate()} ${MOIS_SHORT[d.getMonth()]}`;
}

export function daysUntil(date: Date): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

export function getServiceDurationMinutes(dur: string): number {
  if (dur.includes('h')) {
    const [h, m] = dur.split('h');
    const hours = parseInt(h, 10) || 0;
    const mins  = parseInt(m, 10) || 0;
    return hours * 60 + mins;
  }
  return parseInt(dur, 10) || 30;
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m || 0);
}

/** Fermeture « HH:MM » en minutes — 00:00 = minuit. */
export function closingMinutesOf(closeTime: string | null | undefined): number {
  if (!closeTime) return DEFAULT_CLOSING_MINUTES;
  return hhmmToMinutes(closeTime) || 24 * 60;
}

export function isSlotAvailable(
  slot: string,
  serviceDur: string,
  closingMinutes: number = DEFAULT_CLOSING_MINUTES,
): boolean {
  const endMinutes = hhmmToMinutes(slot) + getServiceDurationMinutes(serviceDur);
  return endMinutes <= closingMinutes;
}

/** `count` créneaux consécutifs de la grille à partir de `start` (services « counter »). */
export function consecutiveSlots(start: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    const m = hhmmToMinutes(start) + i * SLOT_STEP_MINUTES;
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  });
}

export function fmtPrice(n: number): string {
  return n % 1 === 0 ? `${n} €` : `${n.toFixed(2).replace('.', ',')} €`;
}
