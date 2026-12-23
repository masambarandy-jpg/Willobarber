import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

// On mocke @sentry/react-native AVANT d'importer services/sentry : la lib
// est au package.json mais pas installée (ajout natif qui nécessite un
// rebuild Expo). Jest exige que les variables référencées dans la factory
// jest.mock soient préfixées « mock… » (case insensitive).
const mockSentry = {
  init: jest.fn(),
  setUser: jest.fn(),
  ErrorBoundary: ({ children }: { children: unknown }) => children,
};
jest.mock('@sentry/react-native', () => mockSentry, { virtual: true });

function loadSentryModule(): typeof import('../sentry') {
  // `isolateModules` + require sync : évite le dynamic `import()` qui
  // demande --experimental-vm-modules sous Jest.
  let mod: typeof import('../sentry') | undefined;
  jest.isolateModules(() => {
    mod = require('../sentry');
  });
  return mod as typeof import('../sentry');
}

describe('services/sentry', () => {
  const ORIGINAL_ENV = process.env.EXPO_PUBLIC_SENTRY_MOBILE_DSN;

  beforeEach(() => {
    mockSentry.init.mockClear();
    mockSentry.setUser.mockClear();
  });

  afterEach(() => {
    if (ORIGINAL_ENV === undefined) {
      delete process.env.EXPO_PUBLIC_SENTRY_MOBILE_DSN;
    } else {
      process.env.EXPO_PUBLIC_SENTRY_MOBILE_DSN = ORIGINAL_ENV;
    }
  });

  test('initSentry: no-op sans DSN', () => {
    delete process.env.EXPO_PUBLIC_SENTRY_MOBILE_DSN;
    loadSentryModule().initSentry();
    expect(mockSentry.init).not.toHaveBeenCalled();
  });

  test('initSentry: appelle init avec les options RGPD-safe quand DSN set', () => {
    process.env.EXPO_PUBLIC_SENTRY_MOBILE_DSN = 'https://pub@sentry.example/42';
    loadSentryModule().initSentry();
    expect(mockSentry.init).toHaveBeenCalledTimes(1);
    const options = mockSentry.init.mock.calls[0][0] as Record<string, unknown>;
    expect(options.dsn).toBe('https://pub@sentry.example/42');
    expect(options.tracesSampleRate).toBe(0.1);
    expect(options.sendDefaultPii).toBe(false);
    expect(options.enableNativeCrashHandling).toBe(true);
    // __DEV__ est true en test Jest.
    expect(options.environment).toBe('development');
  });

  test('initSentry: idempotent (double appel = 1 seul init)', () => {
    process.env.EXPO_PUBLIC_SENTRY_MOBILE_DSN = 'https://pub@sentry.example/42';
    const mod = loadSentryModule();
    mod.initSentry();
    mod.initSentry();
    expect(mockSentry.init).toHaveBeenCalledTimes(1);
  });

  test('setSentryUser: no-op tant que Sentry n\'a pas été init', () => {
    delete process.env.EXPO_PUBLIC_SENTRY_MOBILE_DSN;
    loadSentryModule().setSentryUser(42);
    expect(mockSentry.setUser).not.toHaveBeenCalled();
  });

  test('setSentryUser: attache { id } (string) quand init OK, pas d\'email', () => {
    process.env.EXPO_PUBLIC_SENTRY_MOBILE_DSN = 'https://pub@sentry.example/42';
    const mod = loadSentryModule();
    mod.initSentry();
    mod.setSentryUser(42);
    expect(mockSentry.setUser).toHaveBeenCalledWith({ id: '42' });
  });

  test('setSentryUser(null): clear du scope', () => {
    process.env.EXPO_PUBLIC_SENTRY_MOBILE_DSN = 'https://pub@sentry.example/42';
    const mod = loadSentryModule();
    mod.initSentry();
    mod.setSentryUser(null);
    expect(mockSentry.setUser).toHaveBeenCalledWith(null);
  });
});
