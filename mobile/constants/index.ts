export * from './Colors';
export * from './Fonts';
export * from './Typography';
export * from './Spacing';

const PRODUCTION_API_URL = 'https://willobarber-production.up.railway.app/api';

// Seule définition de l'URL de l'API (suffixe /api inclus) : ne pas la réécrire
// ailleurs. Sans EXPO_PUBLIC_API_URL (voir .env.example), le développement vise un
// backend local, jamais la production ; les builds publiés ne définissent pas la
// variable (cf. DEPLOYMENT_CART.md) et visent la production.
export const API_BASE_URL =
  process.env.EXPO_PUBLIC_API_URL || (__DEV__ ? 'http://localhost:8000/api' : PRODUCTION_API_URL);

export const STRIPE_PUBLISHABLE_KEY = 'pk_test_6tsmrkpRyOltaHJgNXTJnZC7009ZsWy9B2';

export const LANGUAGES = [
  { code: 'fr', label: 'Français' },
  { code: 'nl', label: 'Nederlands' },
  { code: 'en', label: 'English' },
] as const;

export const SERVICE_CATEGORIES = {
  coupe_homme: 'Coupe Homme',
  barbe: 'Barbe',
  package: 'Package',
  coloration: 'Coloration',
  soin: 'Soin',
  enfant: 'Enfant',
} as const;

export const RESERVATION_STATUS = {
  pending: { label: 'En attente', color: '#FF9800' },
  pending_payment: { label: 'Paiement en attente', color: '#FF9800' },
  confirmed: { label: 'Confirmé', color: '#4CAF50' },
  completed: { label: 'Terminé', color: '#2196F3' },
  cancelled_client: { label: 'Annulé', color: '#EF5350' },
  cancelled_barber: { label: 'Annulé par barbier', color: '#EF5350' },
  no_show: { label: 'Non présenté', color: '#9E9E9E' },
  cancelled: { label: 'Annulé', color: '#EF5350' },
  cancelled_and_refunded: { label: 'Annulé et remboursé', color: '#EF5350' },
  cancelled_late_partial_refund: { label: 'Annulé (tardif)', color: '#EF5350' },
  cancelled_no_show: { label: 'Non présenté', color: '#9E9E9E' },
  cancelled_by_salon_refunded: { label: 'Annulé par le salon', color: '#EF5350' },
} as const;
