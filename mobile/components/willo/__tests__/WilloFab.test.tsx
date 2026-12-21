import { beforeEach, expect, jest, test } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { WilloFab, WILLO_FAB_TOOLTIP_SEEN_KEY } from '@/components/willo/WilloFab';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));

const mockAuth = { isAuthenticated: true };
jest.mock('@/hooks/useAuth', () => ({ useAuth: () => mockAuth }));

const mockShowLoginModal = jest.fn();
jest.mock('@/contexts/AuthModalContext', () => ({
  useAuthModal: () => ({ showLoginModal: mockShowLoginModal }),
}));

beforeEach(async () => {
  await AsyncStorage.clear();
  // Infobulle de première visite déjà vue : pas de minuteur en suspens
  await AsyncStorage.setItem(WILLO_FAB_TOOLTIP_SEEN_KEY, '1');
  mockPush.mockReset();
  mockShowLoginModal.mockReset();
  mockAuth.isAuthenticated = true;
});

test('test_fab_mounts_and_opens_chat', async () => {
  await render(<WilloFab />);

  await fireEvent.press(screen.getByTestId('willo-fab'));

  expect(mockPush).toHaveBeenCalledWith('/willo');
  expect(mockShowLoginModal).not.toHaveBeenCalled();
});

test('test_fab_asks_visitor_to_log_in', async () => {
  mockAuth.isAuthenticated = false;
  await render(<WilloFab />);

  await fireEvent.press(screen.getByTestId('willo-fab'));

  expect(mockShowLoginModal).toHaveBeenCalledTimes(1);
  expect(mockPush).not.toHaveBeenCalled();
});
