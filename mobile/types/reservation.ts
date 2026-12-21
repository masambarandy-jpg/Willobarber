import type { BarberName } from '@/types';

export type ReservationStatus =
  | 'pending'
  // Pré-réservation Willo : créneau bloqué 15 min en attendant le paiement.
  | 'pending_payment'
  | 'confirmed'
  | 'completed'
  | 'cancelled'
  | 'cancelled_client'
  | 'cancelled_barber'
  | 'cancelled_and_refunded'
  | 'cancelled_late_partial_refund'
  | 'cancelled_no_show'
  | 'cancelled_by_salon_refunded'
  | 'no_show';

export type CancelByBarberReason = 'client_no_show' | 'client_requested' | 'salon_unavailable';

export type CancelByBarberRequest = {
  reason: CancelByBarberReason;
  notes?: string;
};

// Réponse commune de /reservations/<id>/cancel/ et /cancel-by-barber/.
export type CancelResponse = {
  status: ReservationStatus;
  reason?: CancelByBarberReason;
  refund_amount: number;
  cancellation_fee?: number;
  loyalty_points_removed: number;
  message: string;
};

// ─── RDV rapide (walk-in) ────────────────────────────────────────────────────

export type QuickBookingSlot = {
  barber: BarberName;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
};

// POST /reservations/quick-create/
export type QuickBookingRequest = QuickBookingSlot & {
  first_name: string;
  phone: string;
  service_id: number;
  confirm_existing: boolean;
};

export type QuickBookingResponse = {
  reservation_id: number;
  user_id: number;
  user_first_name: string;
  user_was_existing: boolean;
  user_account_status: 'walk_in' | 'active';
};

// POST /clients/<id>/send-activation-link/
export type ActivationLinkResponse = {
  activation_link_sent: boolean;
  channel: 'email' | 'sms' | null;
  expires_at: string;
};

// Corps d'erreur de ces deux endpoints (WalkInError côté backend).
export type WalkInErrorBody = {
  error?: string;
  code?: string;
  existing_first_name?: string;
  ban_reason?: string;
};
