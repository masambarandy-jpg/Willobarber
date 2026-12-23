/**
 * Monitoring Sentry côté mobile (init + helpers user context).
 *
 * Init CONDITIONNELLE sur `EXPO_PUBLIC_SENTRY_MOBILE_DSN` : sans la variable,
 * aucun event ne part et `@sentry/react-native` reste importé mais passif —
 * pratique pour le dev local qui ne pollue pas le dashboard.
 *
 * `sendDefaultPii: false` → pas d'IP, pas de device-id user-identifiable.
 * Le `user.id` est attaché explicitement depuis `_layout.tsx` via `setUser`
 * dès que `useAuth` connecte quelqu'un (pas d'email, pas d'username).
 */
import * as Sentry from '@sentry/react-native';

let initialized = false;

export function initSentry(): void {
  if (initialized) return;
  const dsn = process.env.EXPO_PUBLIC_SENTRY_MOBILE_DSN;
  if (!dsn) return;
  Sentry.init({
    dsn,
    tracesSampleRate: 0.1,
    sendDefaultPii: false,
    enableNativeCrashHandling: true,
    environment: __DEV__ ? 'development' : 'production',
  });
  initialized = true;
}

/** Attache / détache l'ID user (pas d'email, cf. RGPD). No-op si Sentry n'a pas été init. */
export function setSentryUser(userId: number | string | null): void {
  if (!initialized) return;
  if (userId == null) {
    Sentry.setUser(null);
  } else {
    Sentry.setUser({ id: String(userId) });
  }
}

/** Wrapper d'ErrorBoundary de Sentry. Si Sentry n'est pas init, on expose un passthrough. */
export const SentryErrorBoundary = Sentry.ErrorBoundary;
