import type { ReservationStatus } from './reservation';

// ─── Auth ───────────────────────────────────────────────────────────────────

export interface User {
  id: number;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  role: 'client' | 'barber' | 'admin';
  language: 'fr' | 'nl' | 'en';
  dark_mode: boolean;
  ai_recommendations: boolean;
  loyalty_points: number;
  lifetime_points: number;
  referral_code: string | null;
  late_cancellations: number;
  created_at: string;
  profile_picture?: string | null;
}

export interface AuthTokens {
  access: string;
  refresh: string;
}

export interface AuthResponse {
  access: string;
  refresh: string;
  user: User;
}

// Pas de JWT : le compte attend la vérification de son email.
export interface RegisterResponse {
  message: string;
  email: string;
}

export interface LoginPayload {
  username: string;
  password: string;
}

export interface RegisterPayload {
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  phone?: string;
  password: string;
  password2: string;
  // Impossible côté backend de créer un compte sans acceptation RGPD explicite.
  consent_accepted: boolean;
}

export type LegalDocumentKind = 'privacy' | 'cgu';

export interface LegalDocumentResponse {
  version: string;
  lang: 'fr' | 'nl' | 'en';
  kind: LegalDocumentKind;
  markdown: string;
}

// ─── Barber ──────────────────────────────────────────────────────────────────

export interface Barber {
  id: number;
  user: number;
  full_name: string;
  title: string;
  bio: string;
  specialties: string[];
  experience_years: number;
  color: string;
  is_active: boolean;
  avg_rating: number | null;
  review_count: number;
}

// ─── Service ─────────────────────────────────────────────────────────────────

export type ServiceCategory = 'coupe_homme' | 'barbe' | 'package' | 'coloration' | 'soin' | 'enfant';

export interface Service {
  id: number;
  name: string;
  description: string;
  category: ServiceCategory;
  price: string;
  duration: number;
  is_popular: boolean;
  status: 'active' | 'draft' | 'inactive';
  image: string | null;
}

// ─── Availability ────────────────────────────────────────────────────────────

export interface TimeSlot {
  start_time: string;
  end_time: string;
  is_available: boolean;
  // Pris par un RDV (≠ congé du barbier) : liste d'attente possible. Absent
  // des réponses d'un backend antérieur.
  is_booked?: boolean;
}

export interface AvailableSlotsResponse {
  slots: TimeSlot[];
  date: string;
  /** Jour fermé (horaires hebdo ou fermeture exceptionnelle) : slots est vide. */
  is_closed?: boolean;
  open_time?: string | null;
  close_time?: string | null;
}

/** Horaires hebdomadaires du salon (weekday : lundi = 0, comme datetime.weekday()). */
export interface OpeningHoursDay {
  weekday: number;
  is_closed: boolean;
  open_time: string;
  close_time: string;
}

// ─── Reservation ─────────────────────────────────────────────────────────────

export type { ReservationStatus } from './reservation';

export type PaymentStatus = 'unpaid' | 'paid_onsite' | 'paid_online';

export interface Reservation {
  id: number;
  reference: string;
  client: number;
  client_name: string;
  // Agenda par barbier : prénom du barbier (Reservation.barber, cf. BARBER_CHOICES).
  barber: BarberName;
  service: number;
  service_name: string;
  // Chantier "service variantes V1.5" partie 2/2 — variante exposée en lecture
  // par le serializer ; vide si aucune variante n'est rattachée.
  variant_name?: string;
  // Prix catalogue de la prestation (Decimal sérialisé, ex. "45.00").
  service_price?: string;
  date: string;
  start_time: string;
  end_time: string;
  status: ReservationStatus;
  payment_status: PaymentStatus;
  deposit_amount: string;
  total_amount: string;
  notes: string;
  cancellation_reason: string;
  is_walk_in: boolean;
  person_count: number;
  created_at: string;
  qr_code?: string;
  checked_in?: boolean;
  checked_in_at?: string | null;
  // Points fidélité gagnés avec ce RDV (10 par coupe enfant, sinon 2 pts/€).
  loyalty_points?: number;
  service_category?: string;
  child_count?: number;
  // Coupe passée retirée de l'historique par le client (soft delete).
  hidden_by_client?: boolean;
  // Champs réels du serializer, utilisés par la modale d'annulation.
  time?: string;
  payment_intent_id?: string;
  amount_paid?: string | null;
  // Groupe d'enfants : id de la réservation qui porte le paiement.
  parent_reservation?: number | null;
  // Club WilloBarber : réduction fidélité appliquée (0 par défaut), et
  // récompense en attente du client que le barbier peut valider sur ce RDV.
  discount_eur?: string;
  pending_redemption?: { id: number; amount_eur: number } | null;
}

export type BarberName = 'Willo' | 'Malik' | 'Idris';

export interface CreateReservationPayload {
  service: number;
  // Chantier #16 Phase 3 Commit 3 — `barber_id` (int, pk Django) prioritaire
  // côté serveur ; `barber` (string) resté exposé pour les clients historiques
  // (site vitrine en V1 encore). Le mobile envoie les deux tant que le
  // backend n'a pas droppé la CharField (Commit 4).
  barber?: BarberName;
  barber_id?: number;
  // Chantier "service variantes V1.5" partie 2/2 — variante choisie (Taper
  // bas…) ; optionnelle, le serveur rejette une variante qui n'appartient
  // pas au service.
  variant_id?: number;
  date: string;
  time: string;
  notes?: string;
  // Pré-réservation : le mobile crée la RDV en 'pending_payment' avant de
  // déclencher le PaymentIntent (cf. book.tsx). Le webhook la bascule ensuite.
  status?: 'pending_payment';
  payment_intent_id?: string;
  payment_status?: PaymentStatus;
  amount_paid?: number;
  child_count?: number;
  parent_reservation?: number;
}

// ─── Review ──────────────────────────────────────────────────────────────────

// Commentaire client sur un RDV passé (note facultative) + réponse du barbier.
export interface Review {
  id: number;
  client_name: string;
  reservation: number;
  service_name: string;
  reservation_date: string;
  barber_name: BarberName;
  rating: 1 | 2 | 3 | 4 | 5 | null;
  comment: string;
  created_at: string;
  updated_at: string;
  reply?: string | null;
  replied_at?: string | null;
}

// ─── Salon Settings ───────────────────────────────────────────────────────────

export interface SalonSettingsPublic {
  bookings_open: boolean;
  rush_mode_active: boolean;
  booking_cutoff_hour: number;
  min_booking_hours_ahead: number;
  same_day_surcharge: string;
}

// ─── Recommendations ─────────────────────────────────────────────────────────

export interface Recommendation {
  avg_interval_days: number;
  predicted_next_date: string;
  preferred_service_id: number | null;
  preferred_barber_id: number | null;
  suggested_slots: Array<{
    date: string;
    start_time: string;
    end_time: string;
    barber_id: number;
  }>;
}

// ─── Closed periods (congés / fermetures) ────────────────────────────────────

export interface ClosedPeriod {
  id: number;
  start_date: string;
  end_date: string;
  reason: string;
  created_by: number | null;
  created_by_username: string | null;
  created_at: string;
}

// ─── Clients (espace coiffeur) ──────────────────────────────────────────────

// Statut CRM choisi manuellement par le coiffeur (aucun calcul automatique).
export type ClientStatus = 'nouveau' | 'vip' | 'fidele' | 'inactif' | 'a_risque';

// Le motif n'est visible que par le salon : jamais dans le profil du client.
export interface ClientBanStatus {
  is_banned: boolean;
  ban_reason: string;
  banned_at: string | null;
  banned_by_name: string | null;
}

export interface CoiffeurClient extends ClientBanStatus {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  total_reservations: number;
  last_visit: string | null;
  total_spent: number;
  date_joined: string;
  status: ClientStatus;
  is_archived: boolean;
  deleted_at: string | null;
  deletion_reason: string;
}

// ─── Notifications coiffeur & temps réel (SSE) ───────────────────────────────

// Notification.data côté backend (signals.reservation_payload). Tous les champs
// sont optionnels : les notifications antérieures à ce champ ont data = {}.
export interface ReservationNotificationData {
  reservation_id?: number;
  client_name?: string;
  client_phone?: string;
  service_name?: string;
  barber_name?: string;
  date?: string; // YYYY-MM-DD
  time?: string; // HH:MM
  price?: number;
  status?: string;
  // Ajoutés à l'étape 5/5 du chatbot pour signaler l'état de paiement d'une
  // pré-réservation Willo au planning coiffeur (reservation_pending_created).
  payment_status?: string;
  amount_paid?: number;
  // Notification 'avis' / événement new_comment (core/signals.py).
  review_id?: number;
  rating?: number | null;
  comment?: string;
}

// Événements poussés par GET /api/sse/coiffeur/<id>/ (backend/core/sse.py).
export type CoiffeurSseEvent =
  | 'new_reservation'
  | 'reservation_cancelled'
  | 'reservation_updated'
  | 'reservation_pending_created'
  | 'walkin_added'
  | 'new_boutique_order'
  | 'boutique_order_updated'
  | 'new_comment'
  // Chantier #7 — QR check-in salon et transitions lifecycle du dashboard
  // « Clients du jour » (backend/core/checkin.py + dashboard_today.py).
  | 'client_checked_in'
  | 'walkin_scanned'
  | 'reservation_started'
  | 'reservation_completed';

// ─── Commandes boutique côté coiffeur (backend/boutique) ─────────────────────

export type BoutiqueDeliveryType = 'domicile' | 'retrait_salon';

export type BoutiqueOrderStatus =
  | 'pending' | 'confirmed' | 'preparing' | 'ready' | 'shipped' | 'delivered' | 'picked_up' | 'completed' | 'cancelled';

// Payload de l'événement SSE new_boutique_order et de Notification.data
// (boutique/invoices.py → order_payload).
export interface BoutiqueOrderNotificationData {
  order_id?: number;
  numero?: string;
  client_name?: string;
  client_phone?: string;
  items?: { name: string; qty: number; price: number }[];
  total?: number;
  delivery_type?: BoutiqueDeliveryType;
  delivery_address?: string;
  status?: BoutiqueOrderStatus;
  invoice_url?: string;
  created_at?: string;
}

// GET /api/boutique/gestion/commandes/ (StaffOrderSerializer).
export interface StaffBoutiqueOrder {
  id: number;
  numero: string;
  status: BoutiqueOrderStatus;
  status_label: string;
  total: string;
  delivery_type: BoutiqueDeliveryType;
  delivery_address: string;
  delivery_fee: string;
  paid_at: string | null;
  created_at: string;
  client_name: string;
  client_phone: string;
  client_email: string;
  invoice_url: string;
  items: {
    id: number;
    quantite: number;
    prix_unitaire: string;
    product: { id: number; nom: string; contenance: string; photo_url: string };
  }[];
}

// ─── Recommandations (GET /recommendations/, backend/core/recommendations.py) ─

export interface SuggestedSlot {
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  service_id: number;
  is_preferred: boolean;
  reason: string;
}

export interface ClientHabits {
  visits_count: number;
  last_visit_date: string | null;
  days_since_last_visit: number | null;
  avg_interval_days: number | null;
  favorite_service: { id: number; name: string; price: number; duration: number } | null;
  favorite_weekday: number | null; // 0 = lundi
  favorite_weekday_label: string | null;
  favorite_time: string | null;
  favorite_hour: number | null;
  next_expected_date: string | null;
  confidence: 'high' | 'medium' | null;
}

export interface RecommendationResponse {
  type: 'regular' | 'seasonal' | 'none';
  message: string | null;
  habits: ClientHabits;
  suggested_slots: SuggestedSlot[];
}

// ─── Cartes enregistrées (GET /auth/me/payment-methods/) ─────────────────────

export interface SavedPaymentMethod {
  id: string; // pm_…
  brand: string; // visa, mastercard, amex…
  last4: string;
  exp_month: number;
  exp_year: number;
}

// ─── Notifications client (GET /client-notifications/ + SSE /sse/client/) ────

// Événement SSE client order_status_changed (boutique/views.py).
export interface OrderStatusEvent {
  type: 'order_status_changed';
  order_id: number;
  order_number: string;
  status: BoutiqueOrderStatus;
  delivery_type: BoutiqueDeliveryType;
  message: string;
  notification_id: number;
}

// Événement SSE client new_comment_reply (core/comments.py).
export interface CommentReplyEvent {
  type: 'new_comment_reply';
  reservation_id: number;
  review_id: number;
  barber_name: BarberName;
  reply: string;
  message: string;
  notification_id: number;
}

// Événement SSE client waitlist_available (core/waitlist.py) : un créneau suivi
// en liste d'attente vient de se libérer.
export interface WaitlistAvailableEvent {
  entry_id: number;
  barber: BarberName;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  service_name: string;
  notification_id: number;
}

export type ClientNotificationType =
  'recommendation' | 'seasonal_reminder' | 'invoice' | 'boutique_invoice' | 'order_status' | 'comment_reply'
  | 'waitlist_available';

export interface ClientNotification {
  id: number;
  type: ClientNotificationType;
  title: string;
  desc: string;
  data: {
    suggested_slots?: SuggestedSlot[];
    habits?: ClientHabits;
    days_since_last_visit?: number;
    reservation_id?: number;
    invoice_number?: string;
    invoice_url?: string;
    amount_paid?: number;
    order_id?: number;
    order_numero?: string;
    status?: BoutiqueOrderStatus;
    // waitlist_available
    barber?: BarberName;
    date?: string;
    time?: string;
    service_name?: string;
  };
  unread: boolean;
  created_at: string;
}

// ─── API Generic ─────────────────────────────────────────────────────────────

export interface ApiError {
  message: string;
  field?: string;
}

export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}
