import { beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { PhotoAnalysisCard } from '@/components/willo/PhotoAnalysisCard';
import { LanguageProvider } from '@/contexts/LanguageContext';
import type { WilloPhotoAnalysisAction } from '@/services/willo';

const action: WilloPhotoAnalysisAction = {
  type: 'photo_analysis_result',
  analysis_id: 42,
  photo_url: 'https://cdn/x.jpg',
  result: {
    face_shape: 'ovale',
    hair_type: 'bouclés',
    density: 'épaisse',
    recommendations: [
      { service_id: 1, service_name: 'Taper fade', justification: 'Fondu épouse la densité épaisse.' },
      { service_id: 2, service_name: 'Coupe dégradée', justification: 'Dégradé souple sur les boucles.' },
      { service_id: 3, service_name: 'Coupe', justification: 'Option équilibrée au quotidien.' },
    ],
  },
};

const onPick = jest.fn();

beforeEach(() => {
  onPick.mockReset();
});

const mountCard = async () =>
  await render(
    <LanguageProvider>
      <PhotoAnalysisCard action={action} onPickRecommendation={onPick} />
    </LanguageProvider>,
  );

test('renders the header summary and every recommendation', async () => {
  await mountCard();
  await screen.findByTestId('willo-photo-analysis');
  // Résumé construit à partir du template i18n ("Visage {face} · cheveux {hair} ({density})")
  expect(screen.getByText('Visage ovale · cheveux bouclés (épaisse)')).toBeTruthy();
  expect(screen.getByText('Taper fade')).toBeTruthy();
  expect(screen.getByText('Coupe dégradée')).toBeTruthy();
  expect(screen.getByText('Coupe')).toBeTruthy();
  // 3 CTAs
  expect(screen.getByTestId('willo-photo-reco-choose-1')).toBeTruthy();
  expect(screen.getByTestId('willo-photo-reco-choose-2')).toBeTruthy();
  expect(screen.getByTestId('willo-photo-reco-choose-3')).toBeTruthy();
});

test('tapping a recommendation calls onPickRecommendation with its service name', async () => {
  await mountCard();
  await fireEvent.press(await screen.findByTestId('willo-photo-reco-choose-2'));
  expect(onPick).toHaveBeenCalledWith('Coupe dégradée');
});
