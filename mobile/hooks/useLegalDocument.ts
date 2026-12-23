import { useEffect, useState } from 'react';
import { legalApi } from '@/services/api';
import { useLanguage } from '@/contexts/LanguageContext';
import type { LegalDocumentKind, LegalDocumentResponse } from '@/types';

type State = {
  doc: LegalDocumentResponse | null;
  loading: boolean;
  error: string | null;
};

// Cache mémoire par (kind, lang) : évite un fetch par ouverture du modal
// sur une même session. Le backend change rarement la version ; sur bump
// server-side, reload de l'app suffit.
const cache = new Map<string, LegalDocumentResponse>();
const keyOf = (kind: LegalDocumentKind, lang: 'fr' | 'nl' | 'en') => `${kind}:${lang}`;

/**
 * Charge le markdown légal versionné depuis l'API en suivant la langue courante.
 * Partagé entre `LegalModal` (quick view in-context) et les pages
 * `app/legal/{privacy,cgu}.tsx` (deep-link / store compliance).
 */
export function useLegalDocument(kind: LegalDocumentKind | null) {
  const { language } = useLanguage();
  const [state, setState] = useState<State>({ doc: null, loading: false, error: null });

  useEffect(() => {
    if (kind === null) {
      setState({ doc: null, loading: false, error: null });
      return;
    }
    const lang = (['fr', 'nl', 'en'] as const).includes(language as 'fr' | 'nl' | 'en')
      ? (language as 'fr' | 'nl' | 'en')
      : 'fr';
    const cached = cache.get(keyOf(kind, lang));
    if (cached) {
      setState({ doc: cached, loading: false, error: null });
      return;
    }
    let cancelled = false;
    setState({ doc: null, loading: true, error: null });
    const fetcher = kind === 'privacy' ? legalApi.privacy : legalApi.cgu;
    fetcher(lang)
      .then((doc) => {
        if (cancelled) return;
        cache.set(keyOf(kind, lang), doc);
        setState({ doc, loading: false, error: null });
      })
      .catch(() => {
        if (cancelled) return;
        setState({ doc: null, loading: false, error: 'network' });
      });
    return () => {
      cancelled = true;
    };
  }, [kind, language]);

  return state;
}
