import { beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { WilloPaymentSheet } from '@/components/willo/WilloPaymentSheet';
import { LanguageProvider } from '@/contexts/LanguageContext';
import type { Reservation } from '@/types';

type Intent = { clientSecret: string; status: string };
const mockCreate = jest.fn<(id: number, type: string, card?: string) => Promise<Intent>>();
const mockConfirm = jest.fn<(secret: string, options: unknown) => Promise<string>>();

jest.mock('@/services/api', () => ({
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
  apiErrorStatus: () => undefined,
  paymentMethodsApi: {
    list: async () => [{ id: 'pm_1', brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 }],
  },
  paymentsApi: { createReservationPayment: (id: number, type: string, card?: string) => mockCreate(id, type, card) },
}));
jest.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: null }) }));
jest.mock('@/components/booking/StripeCardField', () => {
  const { forwardRef, useImperativeHandle } = jest.requireActual<typeof import('react')>('react');
  return {
    StripeCardField: forwardRef(function StripeCardField(_props: object, ref) {
      useImperativeHandle(ref, () => ({
        confirm: (secret: string, options: unknown) => mockConfirm(secret, options),
      }));
      return null;
    }),
  };
});

const reservation = { id: 7, service_name: 'Coupe', service_price: '25.00' } as Reservation;
const onCancel = jest.fn();
const onPaid = jest.fn();

const mountSheet = async (type: 'deposit' | 'full') => {
  await render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}
    >
      <LanguageProvider>
        <WilloPaymentSheet request={{ reservation, type }} onCancel={onCancel} onPaid={onPaid} />
      </LanguageProvider>
    </SafeAreaProvider>,
  );
  await screen.findByText(/4242/);
};

beforeEach(() => {
  [mockCreate, mockConfirm, onCancel, onPaid].forEach((fn) => fn.mockReset());
});

test('test_saved_card_paid_by_the_backend_needs_no_confirmation', async () => {
  mockCreate.mockResolvedValue({ clientSecret: 's', status: 'succeeded' });
  await mountSheet('deposit');
  await fireEvent.press(screen.getByTestId('willo-payment-submit'));

  await waitFor(() => expect(onPaid).toHaveBeenCalledWith(7));
  expect(mockCreate).toHaveBeenCalledWith(7, 'deposit', 'pm_1');
  expect(mockConfirm).not.toHaveBeenCalled();
});

test('test_failed_payment_shows_error_and_retry_reuses_the_same_intent', async () => {
  mockCreate.mockResolvedValue({ clientSecret: 's', status: 'requires_action' });
  mockConfirm.mockRejectedValueOnce(new Error('Carte refusée')).mockResolvedValueOnce('pi_1');
  await mountSheet('full');

  await fireEvent.press(screen.getByTestId('willo-payment-submit'));
  await screen.findByText('Carte refusée');
  expect(onPaid).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId('willo-payment-submit'));
  await waitFor(() => expect(onPaid).toHaveBeenCalledWith(7));
  expect(mockCreate).toHaveBeenCalledTimes(1);
});

test('test_cancel_closes_without_paying', async () => {
  await mountSheet('deposit');
  await fireEvent.press(screen.getByTestId('willo-payment-cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(mockCreate).not.toHaveBeenCalled();
});
