import { Platform } from 'react-native';
import { Stack, useSegments } from 'expo-router';
import { CC } from '@/components/coiffeur/theme';
import { useIsTablet } from '@/components/coiffeur/useIsTablet';
import CoiffeurIPadLayout from '@/components/coiffeur/CoiffeurIPadLayout';
import { CoiffeurRoute } from '@/components/coiffeur/CoiffeurDrawer';
import { CoiffeurProfileProvider } from '@/contexts/CoiffeurProfileContext';
import { CoiffeurNotificationsProvider } from '@/contexts/CoiffeurNotificationsContext';

const NAV_ROUTES: CoiffeurRoute[] = [
  'dashboard',
  'planning',
  'prestations',
  'clients',
  'equipe',
  'commandes',
  'avis',
  'notifications',
  'parametres',
];

export default function CoiffeurLayout() {
  const isTablet = useIsTablet();
  const segments = useSegments();
  const lastSegment = segments[segments.length - 1];
  const active = NAV_ROUTES.includes(lastSegment as CoiffeurRoute) ? (lastSegment as CoiffeurRoute) : null;

  const stack = (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: CC.cream },
        animation: 'fade',
      }}
    >
      <Stack.Screen
        name="index"
        options={{
          // 'transparentModal' assume un écran précédent visible en dessous (flux
          // "espace gérant" ouvert depuis le menu client). En navigation directe
          // sur /coiffeur (ex. accès web par URL), il n'y a rien derrière : on
          // retombe sur une présentation pleine page classique pour garder le
          // fond noir de styles.root au lieu du contentStyle crème du Stack.
          presentation: Platform.OS === 'web' ? 'card' : 'transparentModal',
          headerShown: false,
          animation: 'fade',
          contentStyle: { backgroundColor: '#0D0C0A' },
        }}
      />
      <Stack.Screen name="dashboard" />
      <Stack.Screen name="clients-du-jour" />
      <Stack.Screen name="planning" />
      <Stack.Screen name="prestations" />
      <Stack.Screen name="service-variants" />
      <Stack.Screen name="clients" />
      <Stack.Screen name="equipe" />
      <Stack.Screen name="commandes" />
      <Stack.Screen name="avis" />
      <Stack.Screen name="notifications" />
      <Stack.Screen name="parametres" />
    </Stack>
  );

  if (!isTablet || !active) {
    return (
      <CoiffeurProfileProvider>
        <CoiffeurNotificationsProvider>{stack}</CoiffeurNotificationsProvider>
      </CoiffeurProfileProvider>
    );
  }

  return (
    <CoiffeurProfileProvider>
      <CoiffeurNotificationsProvider>
        <CoiffeurIPadLayout active={active}>{stack}</CoiffeurIPadLayout>
      </CoiffeurNotificationsProvider>
    </CoiffeurProfileProvider>
  );
}
