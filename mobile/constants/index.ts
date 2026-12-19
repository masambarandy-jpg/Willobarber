export * from './Colors';
export * from './Fonts';
export * from './Typography';
export * from './Spacing';

// EXPO_PUBLIC_API_URL (voir .env.example) permet de viser un backend local ;
// sans variable, l'app parle à la production comme avant.
export const API_BASE_URL =
  process.env.EXPO_PUBLIC_API_URL || 'https://willobarber-production-6951.up.railway.app/api';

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
