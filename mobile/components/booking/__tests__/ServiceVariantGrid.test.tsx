/**
 * Chantier "service variantes V1.5" partie 2/2 — rendu et interaction de la
 * grille des variantes. On vérifie :
 *  - l'affichage en MAJUSCULES du nom (pas de doublon en bas de carte),
 *  - le callback `onSelect` au tap,
 *  - l'état visuel (check gold) de la variante sélectionnée via testID.
 */
import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { ServiceVariantGrid } from '@/components/booking/ServiceVariantGrid';
import type { ApiServiceVariant } from '@/components/booking/data';

const variants: ApiServiceVariant[] = [
  { id: 10, name: 'Taper bas', description: 'Fondu discret', image_url: null, display_order: 0 },
  { id: 11, name: 'Burst fade', description: '', image_url: null, display_order: 1 },
];

test('rend chaque variante en majuscules et transmet la sélection', async () => {
  const onSelect = jest.fn();
  await render(
    <ServiceVariantGrid variants={variants} selectedId={null} onSelect={onSelect} />,
  );

  expect(screen.getByText('TAPER BAS')).toBeOnTheScreen();
  expect(screen.getByText('BURST FADE')).toBeOnTheScreen();

  fireEvent.press(screen.getByTestId('variant-chip-11'));
  expect(onSelect).toHaveBeenCalledWith(variants[1]);
});

test('aucun chip n\'est marqué sélectionné quand selectedId=null', async () => {
  await render(
    <ServiceVariantGrid variants={variants} selectedId={null} onSelect={() => {}} />,
  );
  expect(screen.queryByText('✓')).toBeNull();
});

test('le chip actif affiche la coche gold', async () => {
  await render(
    <ServiceVariantGrid variants={variants} selectedId={10} onSelect={() => {}} />,
  );
  expect(screen.getByText('✓')).toBeOnTheScreen();
});
