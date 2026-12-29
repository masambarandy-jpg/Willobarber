// Panier de réservations multi-prestations (API /api/cart/, app `cart` du backend).
// À ne pas confondre avec le panier boutique (contexts/CartContext.tsx).
import type { BarberName } from '@/types';

export type BookingCartStatus = 'open' | 'checkout' | 'paid' | 'cancelled' | 'expired';

export interface BookingCartService {
  id: number;
  name: string;
  category: string;
  duration: number; // minutes
}

export interface BookingCartItem {
  id: number;
  service: BookingCartService;
  barber: BarberName;
  // Chantier "service variantes V1.5" partie 2/2 — variante enregistrée à
  // l'ajout, exposée par le serializer en lecture.
  variant_id: number | null;
  variant_name: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  beneficiary_name: string | null; // null = pour le client connecté
  price_at_add: string; // décimal sérialisé, ex. "45.00"
  is_held: boolean;
  reservation_id: number | null;
}

export interface BookingCart {
  id: number;
  status: BookingCartStatus;
  created_at: string;
  expires_at: string | null;
  total_amount: string; // décimal sérialisé, calculé par le serveur
  items: BookingCartItem[];
}

export interface AddBookingCartItemPayload {
  service_id: number;
  // Chantier #16 Phase 3 Commit 3 — même dual-input que CreateReservationPayload.
  // Le mobile envoie `barber_id` quand il est connu (profil servi par
  // `GET /api/barbers/`) et garde `barber` string pour les 3 profils statiques
  // servis hors ligne.
  barber: BarberName;
  barber_id?: number;
  // Chantier "service variantes V1.5" partie 2/2 — variante optionnelle.
  variant_id?: number;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  beneficiary_name?: string | null;
}

export interface AddBookingCartItemResponse {
  item: BookingCartItem;
  cart_total: string;
}

export interface BookingCartCheckoutResponse {
  client_secret: string;
  clientSecret: string;
  payment_intent_id: string;
  // 'succeeded' : carte enregistrée débitée, panier déjà payé côté serveur.
  // 'requires_action' : 3DS à confirmer dans l'app. Autre : nouvelle carte à confirmer.
  status: string;
  cart: BookingCart;
}
