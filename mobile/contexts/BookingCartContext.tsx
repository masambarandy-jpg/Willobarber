// Panier de réservations multi-prestations (API /api/cart/).
// À ne pas confondre avec le panier boutique (CartContext / useCart).
//
// GET /api/cart/current/ ne renvoie que le panier actif (open/checkout) et en
// crée un vide s'il n'y en a pas : un panier payé, expiré ou annulé n'est donc
// jamais renvoyé. Sa clôture se détecte au changement d'identifiant :
//   - après un paiement lancé dans cette session → payé ;
//   - panier « open » avec articles remplacé → expiré (notice 'expired') ;
//   - panier « checkout » remplacé sans paiement suivi ici → payé ou expiré,
//     indiscernable (notice 'closed', renvoi vers Mes réservations).
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '@/hooks/useAuth';
import { apiErrorMessage, bookingCartApi } from '@/services/api';
import type {
  AddBookingCartItemPayload,
  BookingCart,
  BookingCartCheckoutResponse,
  BookingCartStatus,
} from '@/types/bookingCart';

export type BookingCartNotice = 'expired' | 'closed' | null;
export type WaitForPaidResult = 'paid' | 'timeout';

const CHECKOUT_POLL_MS = 3000;
const PAID_POLL_MS = 2000;
const PAID_POLL_ATTEMPTS = 10;

type BookingCartContextValue = {
  cart: BookingCart | null;
  loading: boolean;
  error: string | null;
  itemCount: number;
  notice: BookingCartNotice;
  // Panier qui vient d'être payé dans cette session (écran succès).
  lastPaidCart: BookingCart | null;
  // true pendant un paiement lancé depuis l'écran de paiement de l'app.
  paymentInFlight: boolean;
  refresh: () => Promise<BookingCart | null>;
  addItem: (payload: AddBookingCartItemPayload) => Promise<BookingCart | null>;
  removeItem: (itemId: number) => Promise<void>;
  checkout: (opts?: { paymentMethodId?: string }) => Promise<BookingCartCheckoutResponse>;
  cancel: () => Promise<void>;
  waitForPaid: (cartId: number, attempts?: number) => Promise<WaitForPaidResult>;
  endPayment: () => void;
  dismissNotice: () => void;
  clearLastPaidCart: () => void;
};

const BookingCartContext = createContext<BookingCartContextValue | null>(null);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Snapshot = { id: number; status: BookingCartStatus; itemCount: number };

export function BookingCartProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth();
  const [cart, setCart] = useState<BookingCart | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<BookingCartNotice>(null);
  const [lastPaidCart, setLastPaidCart] = useState<BookingCart | null>(null);
  const [paymentInFlight, setPaymentInFlight] = useState(false);

  // Dernier panier vu (détection de clôture) et panier payé par cette session
  // (dont la disparition n'est pas une expiration).
  const lastSnapshot = useRef<Snapshot | null>(null);
  const payingCartId = useRef<number | null>(null);
  const authRef = useRef(isAuthenticated);
  authRef.current = isAuthenticated;

  const applyCart = useCallback((next: BookingCart) => {
    const prev = lastSnapshot.current;
    if (prev && prev.id !== next.id && payingCartId.current !== prev.id) {
      if (prev.status === 'checkout') setNotice('closed');
      else if (prev.itemCount > 0) setNotice('expired');
    }
    lastSnapshot.current = { id: next.id, status: next.status, itemCount: next.items.length };
    setCart(next);
  }, []);

  const refresh = useCallback(async () => {
    if (!authRef.current) return null;
    setLoading(true);
    try {
      const next = await bookingCartApi.current();
      if (!authRef.current) return null;
      applyCart(next);
      setError(null);
      return next;
    } catch (e) {
      setError(apiErrorMessage(e, 'load_error'));
      return null;
    } finally {
      setLoading(false);
    }
  }, [applyCart]);

  // Connexion / déconnexion.
  useEffect(() => {
    if (isAuthenticated) {
      refresh();
      return;
    }
    lastSnapshot.current = null;
    payingCartId.current = null;
    setCart(null);
    setError(null);
    setNotice(null);
    setLastPaidCart(null);
    setPaymentInFlight(false);
  }, [isAuthenticated, refresh]);

  // Retour au premier plan : le panier a pu expirer ou être payé entre-temps.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  // Panier en « checkout » sans paiement suivi ici (app relancée en plein
  // paiement, autre appareil) : on rafraîchit jusqu'à ce qu'il change.
  const status = cart?.status;
  useEffect(() => {
    if (status !== 'checkout' || paymentInFlight) return;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') refresh();
    }, CHECKOUT_POLL_MS);
    return () => clearInterval(timer);
  }, [status, paymentInFlight, refresh]);

  const addItem = useCallback(async (payload: AddBookingCartItemPayload) => {
    await bookingCartApi.addItem(payload);
    setNotice(null);
    return refresh();
  }, [refresh]);

  const removeItem = useCallback(async (itemId: number) => {
    await bookingCartApi.removeItem(itemId);
    await refresh();
  }, [refresh]);

  const checkout = useCallback(async (opts?: { paymentMethodId?: string }) => {
    setPaymentInFlight(true);
    try {
      const res = await bookingCartApi.checkout(opts?.paymentMethodId);
      payingCartId.current = res.cart.id;
      setLastPaidCart(res.cart);
      applyCart(res.cart);
      return res;
    } catch (e) {
      setPaymentInFlight(false);
      throw e;
    }
  }, [applyCart]);

  const cancel = useCallback(async () => {
    await bookingCartApi.cancel();
    payingCartId.current = null;
    setPaymentInFlight(false);
    // Annulation voulue : le panier remplacé n'est pas « expiré ».
    lastSnapshot.current = null;
    await refresh();
  }, [refresh]);

  // Après confirmation Stripe côté app : attend que le webhook clôture le
  // panier (son identifiant change dans /current/).
  const waitForPaid = useCallback(async (cartId: number, attempts = PAID_POLL_ATTEMPTS) => {
    payingCartId.current = cartId;
    for (let i = 0; i < attempts; i++) {
      await sleep(PAID_POLL_MS);
      try {
        const next = await bookingCartApi.current();
        applyCart(next);
        if (next.id !== cartId) return 'paid';
      } catch {
        // réseau instable : on retente jusqu'à épuisement
      }
    }
    return 'timeout';
  }, [applyCart]);

  const endPayment = useCallback(() => setPaymentInFlight(false), []);
  const dismissNotice = useCallback(() => setNotice(null), []);
  const clearLastPaidCart = useCallback(() => setLastPaidCart(null), []);

  const value = useMemo<BookingCartContextValue>(() => ({
    cart,
    loading,
    error,
    itemCount: cart?.status === 'open' || cart?.status === 'checkout' ? cart.items.length : 0,
    notice,
    lastPaidCart,
    paymentInFlight,
    refresh,
    addItem,
    removeItem,
    checkout,
    cancel,
    waitForPaid,
    endPayment,
    dismissNotice,
    clearLastPaidCart,
  }), [cart, loading, error, notice, lastPaidCart, paymentInFlight, refresh, addItem, removeItem,
    checkout, cancel, waitForPaid, endPayment, dismissNotice, clearLastPaidCart]);

  return <BookingCartContext.Provider value={value}>{children}</BookingCartContext.Provider>;
}

export function useBookingCart(): BookingCartContextValue {
  const ctx = useContext(BookingCartContext);
  if (!ctx) throw new Error('useBookingCart doit être utilisé dans <BookingCartProvider>');
  return ctx;
}
