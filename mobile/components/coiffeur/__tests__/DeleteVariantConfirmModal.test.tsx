import { describe, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { DeleteVariantConfirmModal } from '@/components/coiffeur/DeleteVariantConfirmModal';

describe('DeleteVariantConfirmModal', () => {
  test('affiche le nom de la variante et rassure sur les RDV historiques', async () => {
    await render(
      <DeleteVariantConfirmModal
        visible
        variantName="Taper bas"
        isDeleting={false}
        errorText={null}
        onCancel={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(screen.getByText('Supprimer cette variante ?')).toBeOnTheScreen();
    expect(screen.getByText(/Taper bas/)).toBeOnTheScreen();
    expect(screen.getByText(/rendez-vous historiques/i)).toBeOnTheScreen();
  });

  test('appelle onConfirm au tap sur Supprimer', async () => {
    const onConfirm = jest.fn();
    await render(
      <DeleteVariantConfirmModal
        visible
        variantName="Taper bas"
        isDeleting={false}
        errorText={null}
        onCancel={() => {}}
        onConfirm={onConfirm}
      />,
    );
    fireEvent.press(screen.getByText('Supprimer'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  test('désactive les boutons pendant la suppression', async () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    await render(
      <DeleteVariantConfirmModal
        visible
        variantName="Taper bas"
        isDeleting
        errorText={null}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );
    // Le label du bouton passe en « Suppression… » pendant la requête.
    expect(screen.getByText('Suppression…')).toBeOnTheScreen();
    fireEvent.press(screen.getByText('Suppression…'));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  test('affiche le message d’erreur serveur', async () => {
    await render(
      <DeleteVariantConfirmModal
        visible
        variantName="Taper bas"
        isDeleting={false}
        errorText="Erreur 500"
        onCancel={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(screen.getByText('Erreur 500')).toBeOnTheScreen();
  });
});
