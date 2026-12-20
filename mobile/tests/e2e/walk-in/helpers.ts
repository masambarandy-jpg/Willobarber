import { expect, type Page } from '@playwright/test';

export const BACKEND = 'http://localhost:8001';
export const WILLO = { username: 'willo', password: 'Willo-E2E-2026' };

export type E2eUser = {
  id: number; username: string; email: string; first_name: string; phone_e164: string | null;
  account_status: 'walk_in' | 'pending_verification' | 'active'; has_activation_token: boolean; loyalty_points: number;
};
export type E2eReservation = {
  id: number; user_id: number; service: string; barber: string; date: string; time: string; status: string;
};
export type Sent = { channel: 'email' | 'sms'; to: string; subject: string; body: string };

async function call<T>(path: string, body?: unknown, token?: string): Promise<T> {
  const res = await post(path, body, token);
  expect(res.ok, `${path} → ${res.status}`).toBe(true);
  return res.json() as Promise<T>;
}

/** GET sans body, POST avec. */
export function post(path: string, body?: unknown, token?: string): Promise<Response> {
  return fetch(`${BACKEND}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export const db = {
  reset: (options: { empty?: boolean } = {}) => call<{ service_id: number }>('/__e2e__/reset/', options),
  users: () => call<E2eUser[]>('/__e2e__/users/'),
  userByPhone: async (phone: string) => (await db.users()).find((u) => u.phone_e164 === phone),
  createUser: (fields: Record<string, unknown>) => call<{ id: number }>('/__e2e__/users/', fields),
  setPhone: (user_id: number, phone: string) => call('/__e2e__/set-phone/', { user_id, phone }),
  reservations: () => call<E2eReservation[]>('/__e2e__/reservations/'),
  outbox: () => call<Sent[]>('/__e2e__/outbox/'),
  expireToken: (user_id: number) => call('/__e2e__/expire-token/', { user_id }),
  fail: (...channels: Sent['channel'][]) => call('/__e2e__/fail/', { channels }),
};

export const login = (username: string, password: string) => post('/api/auth/login/', { username, password });

export async function willoTokens() {
  return (await login(WILLO.username, WILLO.password)).json() as Promise<{ access: string; refresh: string }>;
}

// J+3, ou J+4 si c'est un lundi (salon fermé).
const day = new Date();
day.setDate(day.getDate() + 3);
export const DAYS_AHEAD = day.getDay() === 1 ? 4 : 3;
if (DAYS_AHEAD === 4) day.setDate(day.getDate() + 1);
export const DATE = day.toLocaleDateString('sv-SE');

/** Seuls les serveurs locaux des tests sont joignables, jamais la production. */
export async function localOnly(page: Page) {
  await page.route((url) => !['localhost:8001', '127.0.0.1:8001', 'localhost:8091'].includes(url.host), (route) => route.abort());
  // L'app charge Stripe.js au démarrage ; son absence couvrirait l'écran de l'overlay d'erreur d'Expo.
  await page.route('https://js.stripe.com/**', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: 'window.Stripe = () => ({ _registerWrapper() {}, registerAppInfo() {} });',
  }));
}

/** Change de jour, en attendant que la date affichée ait bougé. */
export async function moveDay(page: Page, direction: 'suivante' | 'précédente') {
  const button = page.getByLabel(`Période ${direction}`);
  const nav = button.locator('..');
  const before = await nav.innerText();
  await button.click();
  await expect(nav).not.toHaveText(before);
}

/** Planning de Willo, déjà connecté, sur la journée de test (vue Jour). */
export async function openPlanning(page: Page) {
  await localOnly(page);
  const { access, refresh } = await willoTokens();
  await page.addInitScript(([a, r]) => {
    localStorage.setItem('coiffeur_token', a);
    localStorage.setItem('coiffeur_refresh', r);
  }, [access, refresh]);
  await page.goto('/coiffeur/planning');
  await page.getByText('Jour', { exact: true }).click({ timeout: 45_000 });
  for (let i = 0; i < DAYS_AHEAD; i++) await moveDay(page, 'suivante');
}

export const freeSlot = (page: Page, time: string) => page.getByTestId(`free-slot-Willo-${time}`);
export const notice = (page: Page) => page.getByTestId('planning-notice');

export async function book(page: Page, time: string, form: { firstName: string; phone: string; email?: string }) {
  await freeSlot(page, time).click();
  await expect(page.getByTestId('quick-booking-modal')).toBeVisible();
  await page.getByTestId('quick-booking-first-name').fill(form.firstName);
  await page.getByTestId('quick-booking-phone').fill(form.phone);
  if (form.email) await page.getByTestId('quick-booking-email').fill(form.email);
  await page.getByTestId('quick-booking-service').click();
  await page.locator('[data-testid^="quick-booking-service-"]').filter({ hasText: 'Coupe' }).click();
}

export const submit = (page: Page) => page.getByTestId('quick-booking-submit').click();

export async function shot(page: Page, name: string) {
  // Toast en fondu : attendre qu'il soit opaque, s'il y en a un.
  const toast = page.locator('[data-testid="planning-notice"], [data-testid="quick-booking-toast"]');
  if (await toast.count()) await expect(toast.first().locator('..')).toHaveCSS('opacity', '1');
  await page.screenshot({ path: `tests/screenshots/walk-in/${name}.png` });
}

export function activationUrl(sent: Sent): string {
  const url = sent.body.replace(/&amp;/g, '&').match(/https?:\/\/[^\s"<]+\/api\/auth\/activate\/page\/\?[^\s"<]+/);
  expect(url, 'lien d’activation dans le message').not.toBeNull();
  return url![0];
}
