import type { Language, TranslationKey } from '@/i18n/translations';
import { fmtPrice } from '@/components/booking/data';

const LOCALES: Record<Language, string> = { fr: 'fr-BE', nl: 'nl-BE', en: 'en-GB' };

// "2026-12-20" → "sam. 20 déc." (date locale, sans décalage de fuseau).
export function formatCartDate(isoDate: string, language: Language): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString(LOCALES[language], { weekday: 'short', day: 'numeric', month: 'short' });
}

// Décimal sérialisé par l'API ("45.00") → "45 €" / "12,50 €".
export function formatCartPrice(amount: string | number): string {
  const n = typeof amount === 'number' ? amount : Number(amount);
  return fmtPrice(Number.isFinite(n) ? n : 0);
}

export function itemsLabel(count: number, t: (key: TranslationKey) => string): string {
  return t(count > 1 ? 'bookingCart.itemsMany' : 'bookingCart.itemsOne').replace('{count}', String(count));
}
