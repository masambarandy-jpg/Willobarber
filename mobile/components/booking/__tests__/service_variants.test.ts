/**
 * Chantier "service variantes V1.5" partie 2/2 — cache & mapping des variantes.
 *
 * On cible `fetchServiceVariants` plutôt que l'UI pour garder le test léger :
 * c'est le point d'entrée consommé par `Step1Service` via `book.tsx`, donc si
 * ce helper range correctement les variantes par slug statique, l'accordéon
 * s'affichera. Le mapping slug statique ↔ nom API passe par
 * `serviceSlugFromName`, déjà testé indirectement par le reste du wizard.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import {
  _resetServiceVariantsCacheForTests,
  fetchServiceVariants,
} from '../data';

const API = 'https://willo.example/api';

function mockFetch(json: unknown, ok = true, status = 200) {
  // @ts-expect-error — globalThis.fetch n'est pas typé dans ce env Jest.
  global.fetch = jest.fn().mockResolvedValue({
    ok,
    status,
    json: async () => json,
  });
}

beforeEach(() => {
  _resetServiceVariantsCacheForTests();
});

afterEach(() => {
  // @ts-expect-error — nettoyage global.fetch entre tests.
  delete global.fetch;
});

describe('fetchServiceVariants', () => {
  test('range les variantes par slug statique et les trie par display_order', async () => {
    mockFetch([
      {
        id: 1, name: 'Signature',
        variants: [
          { id: 20, name: 'Drop fade', description: '', image_url: null, display_order: 5 },
          { id: 10, name: 'Taper bas', description: 'Fondu discret', image_url: null, display_order: 1 },
          { id: 15, name: 'Taper mid', description: '', image_url: null, display_order: 3 },
        ],
      },
      { id: 2, name: 'Barbe', variants: [] },
    ]);

    const result = await fetchServiceVariants(API);
    expect(result).toHaveProperty('signature');
    expect(result).not.toHaveProperty('barbe');  // pas de variantes = pas dans la map
    expect(result.signature.map((v) => v.name)).toEqual(['Taper bas', 'Taper mid', 'Drop fade']);
  });

  test('cache : deux appels rapprochés ne déclenchent qu\'une seule requête', async () => {
    mockFetch([{ id: 1, name: 'Signature', variants: [] }]);
    await fetchServiceVariants(API);
    await fetchServiceVariants(API);
    expect((global.fetch as unknown as jest.Mock).mock.calls.length).toBe(1);
  });

  test('erreur réseau : map vide, pas de throw', async () => {
    mockFetch([], false, 500);
    const result = await fetchServiceVariants(API);
    expect(result).toEqual({});
  });

  test('service sans variantes : non listé dans la map', async () => {
    mockFetch([
      { id: 1, name: 'Signature', variants: [] },
      { id: 2, name: 'Rituel', variants: [{ id: 3, name: 'VIP', description: '', image_url: null, display_order: 0 }] },
    ]);
    const result = await fetchServiceVariants(API);
    expect(result).not.toHaveProperty('signature');
    expect(result.rituel.map((v) => v.name)).toEqual(['VIP']);
  });
});
