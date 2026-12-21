import { beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ActionCard } from '@/components/willo/ActionCard';

const mockReservation = { id: 7, service_name: 'Coupe', service_price: '25.00', date: '2030-03-05', time: '15:30:00', barber: 'Willo' };
let mockStatus = 'pending_payment';
jest.mock('@/services/api', () => ({
  reservationsApi: { get: async () => ({ ...mockReservation, status: mockStatus }) },
}));

const onPayDeposit = jest.fn();
const onPayFull = jest.fn();

const mountCard = async (paid = false) => {
  await render(
    <ActionCard
      action={{ type: 'reservation_created', reservation_id: 7 }}
      paid={paid}
      onPayDeposit={onPayDeposit}
      onPayFull={onPayFull}
    />,
  );
  await screen.findByTestId('willo-action-reservation');
};

beforeEach(() => {
  mockStatus = 'pending_payment';
  onPayDeposit.mockReset();
  onPayFull.mockReset();
});

test('test_payment_buttons_are_enabled_and_call_their_handler', async () => {
  await mountCard();
  const deposit = screen.getByTestId('willo-pay-deposit');
  const full = screen.getByTestId('willo-pay-full');
  expect(deposit).toBeEnabled();
  expect(full).toBeEnabled();

  await fireEvent.press(deposit);
  expect(onPayDeposit).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
  expect(onPayFull).not.toHaveBeenCalled();

  await fireEvent.press(full);
  expect(onPayFull).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
  expect(onPayDeposit).toHaveBeenCalledTimes(1);
});

test.each([
  ['paid from this card', 'pending_payment', true],
  ['already confirmed', 'pending', false],
  ['expired', 'cancelled', false],
])('test_payment_buttons_are_hidden_when_%s', async (_label, status, paid) => {
  mockStatus = status;
  await mountCard(paid);
  expect(screen.queryByTestId('willo-pay-deposit')).toBeNull();
  expect(screen.queryByTestId('willo-pay-full')).toBeNull();
});
