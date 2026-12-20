import { test, expect, type Page } from '@playwright/test';
import { db, localOnly, shot, type Sent } from './helpers';

const EMAIL = 'lucas@example.com';
const PASSWORD = 'Ciseaux-Dorés-2026';

test.beforeEach(async ({ page }) => {
  await db.reset();
  await localOnly(page);
});

const account = async () => (await db.users()).find((u) => u.email === EMAIL);
const panel = (page: Page) => page.getByTestId('verify-email-panel');
const resend = (page: Page) => page.getByTestId('verify-email-resend');
const passwordInput = (page: Page) => page.getByPlaceholder('••••••••');

function verificationUrl(sent: Sent): string {
  const url = sent.body.replace(/&amp;/g, '&').match(/https?:\/\/[^\s"<]+\/api\/auth\/verify-email\/page\/\?[^\s"<]+/);
  expect(url, 'lien de vérification dans le message').not.toBeNull();
  return url![0];
}

async function openLogin(page: Page) {
  await page.goto('/profile');
  await page.getByText('Se connecter', { exact: true }).first().click({ timeout: 45_000 });
}

async function logIn(page: Page) {
  await passwordInput(page).fill(PASSWORD);
  await page.getByText('Accéder à mon espace', { exact: false }).click();
}

async function fillRegister(page: Page) {
  await page.getByText("S'inscrire", { exact: false }).click();
  await page.getByPlaceholder('Antoine').fill('Lucas');
  await page.getByPlaceholder('exemple@email.com').fill(EMAIL);
  await passwordInput(page).fill(PASSWORD);
  // Le lien « Conditions d'utilisation » ouvre une autre modale : viser le début du texte.
  await page.getByText("J'accepte les").click({ position: { x: 5, y: 5 } });
  await page.getByText('Créer mon compte', { exact: false }).click();
}

const token = (page: Page) => page.evaluate(() => localStorage.getItem('wb_access_token'));

test('inscription → email → vérification → connexion', async ({ page, context }) => {
  await openLogin(page);
  await fillRegister(page);

  await expect(panel(page)).toContainText('Vérifiez votre email');
  await expect(panel(page)).toContainText(EMAIL);
  await shot(page, 'verify-email-apres-inscription');
  expect((await account())?.account_status).toBe('pending_verification');
  expect(await token(page)).toBeNull();

  const browser = await context.newPage();
  await browser.goto(verificationUrl((await db.outbox()).at(-1)!));
  await browser.getByLabel('Mot de passe').fill(PASSWORD);
  await browser.getByRole('button', { name: 'Vérifier mon email' }).click();
  await expect(browser.getByRole('heading', { name: 'Email vérifié' })).toBeVisible();
  expect((await account())?.account_status).toBe('active');

  // L'email est déjà rempli au retour sur la connexion.
  await page.getByText('Email vérifié ? Se connecter').click();
  await logIn(page);
  await expect(passwordInput(page)).toBeHidden();
  expect(await token(page)).not.toBeNull();
});

test('connexion refusée → même écran, renvoi du lien', async ({ page }) => {
  await db.createUser({ username: EMAIL, email: EMAIL, password: PASSWORD, account_status: 'pending_verification' });
  await openLogin(page);
  await page.getByPlaceholder('exemple@email.com').fill(EMAIL);
  await logIn(page);

  await expect(panel(page)).toContainText('avant de vous connecter');
  await shot(page, 'verify-email-connexion-refusee');
  expect(await db.outbox()).toHaveLength(0);

  await resend(page).click();
  await expect(panel(page)).toContainText('Nouveau lien envoyé');
  await expect(resend(page)).toBeDisabled();
  await expect.poll(async () => (await db.outbox()).length).toBe(1);
  verificationUrl((await db.outbox())[0]);
});

test('renvoi impossible : erreur affichée, nouvel essai possible', async ({ page }) => {
  await db.createUser({ username: EMAIL, email: EMAIL, password: PASSWORD, account_status: 'pending_verification' });
  await openLogin(page);
  await page.getByPlaceholder('exemple@email.com').fill(EMAIL);
  await logIn(page);
  await page.route('**/auth/resend-verification/', (route) => route.abort());
  await resend(page).click();
  await expect(panel(page)).toContainText('Envoi impossible');
  await expect(resend(page)).toBeEnabled();
});

test('email déjà utilisé : message clair, pas de second compte', async ({ page }) => {
  await db.createUser({ username: 'ancien', email: EMAIL, password: PASSWORD });
  await openLogin(page);
  await fillRegister(page);
  await expect(page.getByText('Cet email est déjà utilisé', { exact: false })).toBeVisible();
  expect((await db.users()).filter((u) => u.email === EMAIL)).toHaveLength(1);
});

test("écran d'inscription en accès direct : même parcours", async ({ page }) => {
  await page.goto('/register');
  await page.getByPlaceholder('Jean', { exact: true }).fill('Lucas', { timeout: 45_000 });
  await page.getByPlaceholder('Dupont').fill('Martin');
  await page.getByPlaceholder('jean@email.com').fill(EMAIL);
  await page.getByPlaceholder('Min. 8 caractères').fill(PASSWORD);
  await page.getByPlaceholder('Confirmez le mot de passe').fill(PASSWORD);
  await page.getByText("J'accepte les").click({ position: { x: 5, y: 5 } });
  await page.getByText('Créer mon compte', { exact: false }).click();
  await expect(panel(page)).toContainText(EMAIL);
  // L'email sert d'identifiant : sinon la connexion par email échouerait.
  expect((await account())?.username).toBe(EMAIL);
});
