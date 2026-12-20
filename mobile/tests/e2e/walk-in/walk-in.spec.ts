import { test, expect, type Page } from '@playwright/test';
import {
  activationUrl, BACKEND, book, DATE, DAYS_AHEAD, db, freeSlot, localOnly, login, moveDay, notice, openPlanning, post, shot, submit, willoTokens,
} from './helpers';

const PASSWORD = 'Ciseaux-Dorés-2026';
const LUCAS = { firstName: 'Lucas', phone: '0470 11 22 33' };
const LUCAS_E164 = '+32470112233';

let serviceId: number;
test.beforeEach(async () => { serviceId = (await db.reset()).service_id; });

// RDV de la journée de test (reset en crée un la veille).
const bookings = async () => (await db.reservations()).filter((r) => r.date === DATE);

async function activateOnPage(page: Page, email: string, password = PASSWORD, confirmation = password) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mot de passe (8').fill(password);
  await page.getByLabel('Confirmer').fill(confirmation);
  await page.getByRole('button', { name: 'Activer mon compte' }).click();
}

/** Client walk-in créé par l'API, et son lien reçu par email. */
async function walkInWithLink() {
  const { access } = await willoTokens();
  const created = await post('/api/reservations/quick-create/', {
    first_name: 'Lucas', phone: LUCAS.phone, service_id: serviceId, date: DATE, time: '14:30', barber: 'Willo',
  }, access);
  expect(created.status).toBe(201);
  const { user_id } = await created.json();
  expect((await post(`/api/clients/${user_id}/send-activation-link/`, { email: 'lucas@example.com' }, access)).status).toBe(200);
  return { userId: user_id as number, url: activationUrl((await db.outbox()).at(-1)!) };
}

test.describe('Scénario 1 : nouveau client', () => {
  test('RDV créé, affiché au planning, puis lien envoyé par SMS', async ({ page }) => {
    await openPlanning(page);
    await shot(page, '01-planning-jour');
    await book(page, '14:30', LUCAS);
    await shot(page, '02-modal-rempli');
    await submit(page);

    await expect(notice(page)).toContainText('RDV créé ✓ Lucas à 14:30');
    const [rdv] = await bookings();
    expect(rdv).toMatchObject({ service: 'Coupe', barber: 'Willo', time: '14:30', status: 'confirmed' });
    const card = page.getByTestId(`planning-event-${rdv.id}`);
    await expect(card).toContainText('Lucas');
    await expect(freeSlot(page, '14:30')).toHaveCount(0);
    await shot(page, '03-rdv-cree');

    const client = (await db.userByPhone(LUCAS_E164))!;
    expect(client).toMatchObject({ id: rdv.user_id, account_status: 'walk_in', email: '', has_activation_token: false });
    expect(await db.outbox()).toEqual([]);

    await page.getByTestId(`send-activation-link-${rdv.id}`).click();
    await expect(notice(page)).toContainText('Lien envoyé par SMS');
    await shot(page, '04-lien-sms');
    const sent = await db.outbox();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: 'sms', to: LUCAS_E164 });
    expect(activationUrl(sent[0])).toContain(`user_id=${client.id}`);
    expect((await db.userByPhone(LUCAS_E164))!.has_activation_token).toBe(true);
  });

  test('SMS en panne : l’échec est affiché', async ({ page }) => {
    await walkInWithLink();
    await db.fail('sms');
    await openPlanning(page);
    await page.locator('[data-testid^="send-activation-link-"]').click();
    await expect(notice(page)).toContainText("n'a pas pu être envoyé");
  });

  test('Double appui sur Confirmer : un seul RDV', async ({ page }) => {
    await openPlanning(page);
    await book(page, '14:30', LUCAS);
    await page.getByTestId('quick-booking-submit').dblclick();
    await expect(notice(page)).toContainText('RDV créé');
    expect(await bookings()).toHaveLength(1);
  });

  test('Salon sans aucun RDV : le premier peut être créé', async ({ page }) => {
    await db.reset({ empty: true });
    await openPlanning(page);
    await expect(page.getByText('Aperçu de démonstration')).toBeVisible();
    // La démo place des RDV fictifs au hasard : premier créneau resté libre.
    await page.locator('[data-testid^="free-slot-Willo-"]').first().click();
    await page.getByTestId('quick-booking-first-name').fill('Lucas');
    await page.getByTestId('quick-booking-phone').fill(LUCAS.phone);
    await page.getByTestId('quick-booking-service').click();
    await page.locator('[data-testid^="quick-booking-service-"]').click();
    await submit(page);
    await expect(notice(page)).toContainText('RDV créé ✓ Lucas');
    await expect(page.getByText('Aperçu de démonstration')).toHaveCount(0);
    expect(await bookings()).toHaveLength(1);
  });
});

test.describe('Scénario 2 : email et activation', () => {
  test('Lien reçu par email, compte activé, connexion possible', async ({ page, browser }) => {
    await openPlanning(page);
    await book(page, '14:30', { ...LUCAS, email: 'lucas@example.com' });
    await submit(page);
    await expect(notice(page)).toContainText("Lien d'activation envoyé par email");
    await shot(page, '05-rdv-avec-email');

    const sent = await db.outbox();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: 'email', to: 'lucas@example.com', subject: 'Activez votre compte WilloBarber' });

    // Le client ouvre le lien sur son propre téléphone.
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const phone = await context.newPage();
    await localOnly(phone);
    await phone.goto(activationUrl(sent[0]));
    await expect(phone.getByRole('heading', { name: 'Bonjour Lucas' })).toBeVisible();
    await shot(phone, '06-page-activation');

    await activateOnPage(phone, 'lucas@example.com', PASSWORD, 'autre-mot-de-passe');
    await expect(phone.getByRole('alert')).toContainText('ne correspondent pas');
    await shot(phone, '07-activation-erreur');
    await activateOnPage(phone, 'lucas@example.com');
    await expect(phone.getByRole('heading', { name: 'Compte activé' })).toBeVisible();
    await shot(phone, '08-compte-active');

    expect(await db.userByPhone(LUCAS_E164)).toMatchObject({
      account_status: 'active', username: 'lucas@example.com', email: 'lucas@example.com', has_activation_token: false,
    });
    expect((await login('lucas@example.com', PASSWORD)).status).toBe(200);
    expect((await login('Lucas@Example.com', PASSWORD)).status).toBe(200);
    expect((await login('lucas@example.com', 'faux')).status).toBe(401);

    // Lien déjà utilisé.
    await phone.goto(activationUrl(sent[0]));
    await expect(phone.getByRole('alert')).toContainText('déjà actif');
    await context.close();
  });

  test('Email en panne : RDV créé, échec du lien signalé', async ({ page }) => {
    await db.fail('email');
    await openPlanning(page);
    await book(page, '14:30', { ...LUCAS, email: 'lucas@example.com' });
    await submit(page);
    await expect(notice(page)).toContainText('RDV créé');
    await expect(notice(page)).toContainText("n'a pas pu être envoyé");
    expect(await bookings()).toHaveLength(1);
  });
});

test.describe('Scénario 3 : client existant', () => {
  test('Prénom différent : confirmation, puis RDV rattaché au compte', async ({ page }) => {
    const { id } = await db.createUser({ username: 'lucas@example.com', first_name: 'Lucas', phone: LUCAS.phone });
    await openPlanning(page);
    await book(page, '14:30', { firstName: 'Luc', phone: LUCAS.phone });
    const refused = page.waitForResponse('**/reservations/quick-create/');
    await submit(page);
    expect((await refused).status()).toBe(409);
    expect(await (await refused).json()).toMatchObject({ code: 'name_mismatch', existing_first_name: 'Lucas' });

    const modal = page.getByTestId('quick-booking-modal');
    await expect(modal).toContainText('Client existant trouvé');
    await expect(modal).toContainText('Lucas');
    await expect(modal).toContainText('Vous avez saisi « Luc »');
    await shot(page, '09-client-existant');
    expect(await bookings()).toEqual([]);

    const retry = page.waitForRequest('**/reservations/quick-create/');
    await page.getByTestId('quick-booking-confirm-existing').click();
    expect((await retry).postDataJSON()).toMatchObject({ confirm_existing: true });
    await expect(notice(page)).toContainText('RDV créé ✓ Lucas à 14:30');
    expect((await bookings()).map((r) => r.user_id)).toEqual([id]);
    expect((await db.users()).filter((u) => u.phone_e164 === LUCAS_E164)).toHaveLength(1);
  });

  test('Annuler : retour au formulaire rempli, rien de créé', async ({ page }) => {
    await db.createUser({ username: 'lucas@example.com', first_name: 'Lucas', phone: LUCAS.phone });
    await openPlanning(page);
    await book(page, '14:30', { firstName: 'Luc', phone: LUCAS.phone });
    await submit(page);
    await expect(page.getByTestId('quick-booking-confirm-existing')).toBeVisible();
    await page.getByText('Annuler', { exact: true }).click();
    await expect(page.getByTestId('quick-booking-first-name')).toHaveValue('Luc');
    expect(await bookings()).toEqual([]);
  });
});

test.describe('Scénario 4 : erreurs attendues', () => {
  test('slot_taken : créneau pris pendant la saisie', async ({ page }) => {
    await openPlanning(page);
    await book(page, '14:30', { firstName: 'Zoé', phone: '0471 00 00 00' });
    await walkInWithLink(); // prend 14:30
    await submit(page);
    await expect(notice(page)).toContainText("Ce créneau vient d'être pris");
    await expect(page.getByTestId('quick-booking-modal')).toHaveCount(0);
    await expect(page.locator('[data-testid^="planning-event-"]')).toContainText('Lucas');
    await shot(page, '10-creneau-pris');
    expect(await bookings()).toHaveLength(1);
    expect(await db.userByPhone('+32471000000')).toBeUndefined();
  });

  test('invalid_phone et staff_phone : erreurs dans le formulaire', async ({ page }) => {
    await openPlanning(page);
    // Les lettres sont filtrées à la frappe : « abc » laisse le champ vide.
    await book(page, '14:30', { firstName: 'Zoé', phone: 'abc' });
    await submit(page);
    await expect(page.getByText('Téléphone requis')).toBeVisible();

    await page.getByTestId('quick-booking-phone').fill('0212');
    await submit(page);
    await expect(page.getByText('Numéro invalide')).toBeVisible();
    await shot(page, '11-telephone-invalide');

    await page.getByTestId('quick-booking-phone').fill('0470 00 00 01'); // Willo
    const refused = page.waitForResponse('**/reservations/quick-create/');
    await submit(page);
    expect((await refused).status()).toBe(400);
    await expect(page.getByTestId('quick-booking-toast')).toContainText('membre du salon');
    await shot(page, '12-numero-equipe');
    expect(await bookings()).toEqual([]);
  });

  test('Date passée : aucun créneau proposé, API refuse', async ({ page }) => {
    await openPlanning(page);
    await expect(freeSlot(page, '14:30')).toBeVisible();
    // Retour à la veille d'aujourd'hui, où se trouve le RDV de Karim.
    for (let i = 0; i <= DAYS_AHEAD; i++) await moveDay(page, 'précédente');
    await expect(page.getByText('Karim Habitué')).toBeVisible();
    await expect(page.locator('[data-testid^="free-slot-"]')).toHaveCount(0);

    const { access } = await willoTokens();
    const past = (await db.reservations())[0].date;
    const refused = await post('/api/reservations/quick-create/', {
      first_name: 'Lucas', phone: LUCAS.phone, service_id: serviceId, date: past, time: '14:30', barber: 'Willo',
    }, access);
    expect([refused.status, (await refused.json()).code]).toEqual([400, 'past_date']);
  });

  test('Lien expiré : erreur sur la page, à l’ouverture comme à l’envoi', async ({ page }) => {
    await localOnly(page);
    const { userId, url } = await walkInWithLink();
    await page.goto(url);
    await expect(page.getByRole('heading', { name: 'Bonjour Lucas' })).toBeVisible();
    await db.expireToken(userId); // expire pendant que le client remplit le formulaire
    await activateOnPage(page, 'lucas@example.com');
    await expect(page.getByRole('alert')).toContainText('Lien invalide ou expiré');

    await page.goto(url);
    await expect(page.getByRole('alert')).toContainText('Lien invalide ou expiré');
    await expect(page.locator('form')).toHaveCount(0);
    await shot(page, '13-lien-expire');
    expect(await db.userByPhone(LUCAS_E164)).toMatchObject({ account_status: 'walk_in', email: '' });

    await page.goto(`${BACKEND}/api/auth/activate/page/?user_id=${userId}&token=faux`);
    await expect(page.getByRole('alert')).toContainText('Lien invalide ou expiré');
  });
});
