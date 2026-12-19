import { Stack } from 'expo-router';
import { Colors } from '@/constants';

// Panier de réservations multi-prestations : panier → paiement → succès.
export default function BookingCartLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: Colors.background },
        animation: 'slide_from_right',
      }}
    >
      <Stack.Screen name="index" />
      <Stack.Screen name="checkout" />
      {/* Pas de retour arrière vers le paiement une fois les RDV confirmés. */}
      <Stack.Screen name="success" options={{ gestureEnabled: false }} />
    </Stack>
  );
}
