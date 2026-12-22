// Rangé ici et non dans app/ : expo-router traite chaque fichier d'app/ comme une route.
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ActionSheetIOS } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import WilloScreen from '@/app/willo/index';
import { LanguageProvider } from '@/contexts/LanguageContext';
import { willoApi } from '@/services/willo';

const mockRouter = {
  push: jest.fn(),
  back: jest.fn(),
  replace: jest.fn(),
  canGoBack: () => true,
};
jest.mock('expo-router', () => ({
  get router() {
    return mockRouter;
  },
  useRouter: () => mockRouter,
  useFocusEffect: (effect: () => void) => jest.requireActual<typeof import('react')>('react').useEffect(effect, [effect]),
}));

jest.mock('@/services/api', () => ({
  http: {},
  reservationsApi: {},
  SessionExpiredError: class SessionExpiredError extends Error {},
}));

// Module natif Stripe absent sous Jest
jest.mock('@/components/booking/StripeCardField', () => ({ StripeCardField: () => null }));

// expo-image-picker : les natifs ne tournent pas sous jest-expo.
jest.mock('expo-image-picker', () => ({
  MediaTypeOptions: { Images: 'Images' },
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
}));

const mockAuth = { isAuthenticated: true, isLoading: false, user: { first_name: 'Thomas' } };
jest.mock('@/hooks/useAuth', () => ({ useAuth: () => mockAuth }));

const mockShowLoginModal = jest.fn();
jest.mock('@/contexts/AuthModalContext', () => ({
  useAuthModal: () => ({ showLoginModal: mockShowLoginModal }),
}));

const SAFE_AREA = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, bottom: 34, left: 0, right: 0 },
};

const mountScreen = () =>
  render(
    <SafeAreaProvider initialMetrics={SAFE_AREA}>
      <LanguageProvider>
        <WilloScreen />
      </LanguageProvider>
    </SafeAreaProvider>,
  );

beforeEach(async () => {
  await AsyncStorage.clear();
  mockRouter.back.mockReset();
  mockShowLoginModal.mockReset();
  mockAuth.isAuthenticated = true;
  jest.spyOn(willoApi, 'chat');
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('test_chat_screen_mounts_with_welcome_message', async () => {
  await mountScreen();

  await waitFor(() => expect(screen.getByText('Bonjour Thomas. Que puis-je faire pour vous ?')).toBeTruthy());
  expect(screen.getByTestId('willo-input')).toBeTruthy();
  // Input vide → pattern WhatsApp : micro à la place du bouton envoi, qui
  // n'apparaît qu'une fois que l'utilisateur a tapé quelque chose.
  expect(screen.queryByTestId('willo-send')).toBeNull();
  expect(screen.getByTestId('willo-voice-record')).toBeTruthy();
  expect(willoApi.chat).not.toHaveBeenCalled();
});

test('test_chat_screen_sends_visitor_to_login', async () => {
  mockAuth.isAuthenticated = false;
  await mountScreen();

  await waitFor(() => expect(mockShowLoginModal).toHaveBeenCalled());
  expect(mockRouter.back).toHaveBeenCalled();
  expect(screen.queryByTestId('willo-input')).toBeNull();
});

test('test_input_bar_shows_camera_button', async () => {
  await mountScreen();
  await waitFor(() => expect(screen.getByTestId('willo-input')).toBeTruthy());
  const camera = screen.getByTestId('willo-camera');
  expect(camera).toBeTruthy();
  expect(camera).toBeEnabled();
});

test('test_camera_button_opens_photo_sheet', async () => {
  const spy = jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => {});
  await mountScreen();
  await waitFor(() => expect(screen.getByTestId('willo-camera')).toBeTruthy());

  await fireEvent.press(screen.getByTestId('willo-camera'));
  expect(spy).toHaveBeenCalledWith(
    expect.objectContaining({ options: expect.arrayContaining(['Prendre une photo', 'Choisir dans la galerie']) }),
    expect.any(Function),
  );
});
