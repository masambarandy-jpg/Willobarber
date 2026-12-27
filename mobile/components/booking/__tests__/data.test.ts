/**
 * Chantier #16 Phase 3 Commit 3 — `mapApiBarberToStatic` doit conserver le pk
 * Django (`apiId`) sur les 3 profils historiques comme sur les nouveaux profils
 * dynamiques, pour que Step2 → POST /reservations/ puisse envoyer `barber_id`.
 */
import { describe, expect, test } from '@jest/globals';
import { mapApiBarberToStatic, type ApiBarberRow } from '../data';

describe('mapApiBarberToStatic', () => {
  test('garde le pk serveur pour un profil historique (Willo)', () => {
    const row: ApiBarberRow = {
      id: 42,
      name: 'Willo Diallo',
      role: 'Fondateur & Master Barber',
      specialties: [],
      is_active: true,
      display_order: 10,
    };
    const mapped = mapApiBarberToStatic(row);
    expect(mapped.id).toBe('willo');
    expect(mapped.apiId).toBe(42);
    // On ne veut pas écraser les métadonnées statiques (role, desc, rating).
    expect(mapped.name).toBe('Willo');
  });

  test('expose apiId pour un profil dynamique (nouveau coiffeur)', () => {
    const row: ApiBarberRow = {
      id: 77,
      name: 'Thomas Lefèvre',
      role: 'Senior',
      specialties: ['Dégradé américain'],
      is_active: true,
    };
    const mapped = mapApiBarberToStatic(row);
    expect(mapped.id).toBe('api-77');
    expect(mapped.apiId).toBe(77);
    expect(mapped.name).toBe('Thomas Lefèvre');
  });
});
