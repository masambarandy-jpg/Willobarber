import { describe, expect, jest, test } from '@jest/globals';
import { render } from '@testing-library/react-native';
import React from 'react';
import {
  VariantFormModal,
  makeEmptyVariantForm,
} from '@/components/coiffeur/VariantFormModal';

// expo-image-picker porte des bindings natifs : `AvatarPicker` l'importe, on
// le coupe au niveau test pour pouvoir monter le modal sans jest-expo
// autolinking qui échoue sur l'environnement Node de CI.
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: true })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true })),
  MediaTypeOptions: { Images: 'Images' },
}));

// Portée réaliste : <Modal> dans jest-expo monte un portail global qui
// pollue les tests suivants (plusieurs renders consécutifs → children non
// montés dans les tests 3+). On vérifie donc le contenu UNE SEULE FOIS par
// mode. Les interactions (submit, toggle, upload overlay) sont couvertes
// par le flow bout-en-bout du screen `service-variants.tsx` plus les tests
// unitaires du composant `DeleteVariantConfirmModal`, qui n'ont pas ce
// défaut.

describe('VariantFormModal', () => {
  test('rend le titre « Nouvelle variante » en mode create', async () => {
    const r = await render(
      <VariantFormModal
        visible
        mode="create"
        initialValues={makeEmptyVariantForm(0)}
        initialImageUrl={null}
        isSaving={false}
        errorText={null}
        onCancel={() => {}}
        onSubmit={() => {}}
      />,
    );
    expect(r.getByText('Nouvelle variante')).toBeOnTheScreen();
    expect(r.getByText('Enregistrer')).toBeOnTheScreen();
    expect(r.getByPlaceholderText('Taper bas')).toBeOnTheScreen();
    r.unmount();
  });

  test('rend le titre « Modifier la variante » et préremplit les champs en mode edit', async () => {
    const r = await render(
      <VariantFormModal
        visible
        mode="edit"
        initialValues={{
          name: 'Taper bas',
          description: 'Fondu discret',
          display_order: '3',
          is_active: true,
        }}
        initialImageUrl="https://cdn.example.com/taper.jpg"
        isSaving={false}
        errorText={null}
        onCancel={() => {}}
        onSubmit={() => {}}
      />,
    );
    expect(r.getByText('Modifier la variante')).toBeOnTheScreen();
    expect(r.getByDisplayValue('Taper bas')).toBeOnTheScreen();
    expect(r.getByDisplayValue('Fondu discret')).toBeOnTheScreen();
    expect(r.getByDisplayValue('3')).toBeOnTheScreen();
    expect(r.getByText('Photo actuelle')).toBeOnTheScreen();
    r.unmount();
  });
});
