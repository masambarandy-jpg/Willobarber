import { test, expect, type Page } from '@playwright/test';
import { book, DATE, db, notice, openPlanning, post, submit, willoTokens } from './helpers';

const PHONE = '0470 11 22 33';
const REASON = 'Trois lapins en un mois';

let serviceId: number;
test.beforeEach(async () => { serviceId = (await db.reset()).service_id; });

const bookings = async () => (await db.reservations()).filter((r) => r.date === DATE);
const toast = (page: Page) => page.getByTestId('clients-toast');
const shot = (page: Page, name: string) => page.screenshot({ path: `tests/screenshots/blacklist/${name}.png` });

/** Fiche d'un client depuis la recherche de l'écran Clients. */
async function openClient(page: Page, name: string) {
  await page.goto('/coiffeur/clients');
  await page.getByPlaceholder('Rechercher un client...').fill(name);
  await page.getByText(name, { exact: true }).click();
}

test('Bannir → RDV refusé → débannir → RDV accepté', async ({ page }) => {
  // Karim a eu un RDV la veille (reset) ; il lui faut un numéro pour le RDV rapide.
  const karim = (await db.users()).find((u) => u.first_name === 'Karim')!;
  await db.setPhone(karim.id, PHONE);
  await openPlanning(page);

  await openClient(page, 'Karim Habitué');
  await page.getByTestId('client-ban').click();
  const dialog = page.getByTestId('client-ban-dialog');
  await expect(dialog).toContainText('Bannir ce client ?');
  await expect(dialog).toContainText('Précisez la raison du bannissement (visible uniquement par vous et votre équipe).');
  await expect(page.getByTestId('client-ban-confirm')).toBeDisabled();
  await page.getByTestId('client-ban-reason').fill(REASON);
  await shot(page, '01-confirmation');
  await page.getByTestId('client-ban-confirm').click();

  await expect(toast(page)).toHaveText('Client banni.');
  await expect(dialog).toHaveCount(0);
  const info = page.getByTestId('client-ban-info');
  await expect(info).toContainText(/Banni le \d{1,2} \S+ \d{4} par Willo/);
  await expect(info).toContainText(`Raison : ${REASON}`);
  await shot(page, '02-fiche-bannie');
  await page.getByText('Fermer', { exact: true }).click();
  // Fiche refermée : il ne reste que le badge de la liste.
  await expect(page.getByTestId('client-banned-badge')).toHaveCount(1);
  await expect(page.getByTestId('client-banned-badge')).toHaveText('BANNI');
  await shot(page, '03-liste');

  await openPlanning(page);
  await book(page, '14:30', { firstName: 'Karim', phone: PHONE });
  await submit(page);
  await expect(page.getByTestId('quick-booking-toast')).toHaveText(
    `Ce client est banni (raison : ${REASON}). Débannissez-le d'abord ou créez un autre client.`,
  );
  await shot(page, '04-rdv-refuse');
  expect(await bookings()).toEqual([]);

  await openClient(page, 'Karim Habitué');
  await page.getByTestId('client-unban').click();
  await expect(toast(page)).toHaveText('Client débanni.');
  await expect(page.getByTestId('client-ban')).toBeVisible();
  await expect(page.getByTestId('client-banned-badge')).toHaveCount(0);

  await openPlanning(page);
  await book(page, '14:30', { firstName: 'Karim', phone: PHONE });
  await submit(page);
  await expect(notice(page)).toContainText('RDV créé ✓ Karim à 14:30');
  expect((await bookings()).map((r) => r.user_id)).toEqual([karim.id]);
});

test('Client sans RDV passé : refus expliqué, rien n’est banni', async ({ page }) => {
  const { access } = await willoTokens();
  const created = await post('/api/reservations/quick-create/', {
    first_name: 'Lucas', phone: PHONE, service_id: serviceId, date: DATE, time: '14:30', barber: 'Willo',
  }, access);
  expect(created.status).toBe(201);
  await openPlanning(page);

  await openClient(page, 'Lucas');
  await page.getByTestId('client-ban').click();
  await page.getByTestId('client-ban-reason').fill(REASON);
  await page.getByTestId('client-ban-confirm').click();

  await expect(toast(page)).toContainText("n'a encore eu aucun rendez-vous au salon");
  await expect(page.getByTestId('client-ban')).toBeVisible();
  expect(await (await post('/api/users/banned/', undefined, access)).json()).toEqual([]);
});

test('Tablette, en néerlandais puis en anglais : fiche, modal et annulation', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 });
  await openPlanning(page);
  for (const [language, texts] of Object.entries({
    nl: ['Deze klant blokkeren', 'Deze klant blokkeren?', 'alleen zichtbaar voor u en uw team'],
    en: ['Ban this client', 'Ban this client?', 'visible only to you and your team'],
  })) {
    await page.evaluate((l) => localStorage.setItem('willo_language', l), language);
    await page.goto('/coiffeur/clients');
    await expect(page.getByTestId('client-ban')).toHaveText(texts[0]);
    await page.getByTestId('client-ban').click();
    const dialog = page.getByTestId('client-ban-dialog');
    await expect(dialog).toContainText(texts[1]);
    await expect(dialog).toContainText(texts[2]);
    await shot(page, `05-tablette-${language}`);
    await page.getByTestId('client-ban-cancel').click();
    await expect(dialog).toHaveCount(0);
  }
});
