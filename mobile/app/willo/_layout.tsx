import { Stack } from 'expo-router';

// Écran Willo : toujours sombre, header dessiné par l'écran lui-même.
export default function WilloLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: '#121212' },
      }}
    />
  );
}
