import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useFonts } from 'expo-font';
import {
  CormorantGaramond_300Light,
  CormorantGaramond_300Light_Italic,
  CormorantGaramond_400Regular,
  CormorantGaramond_400Regular_Italic,
  CormorantGaramond_600SemiBold,
  CormorantGaramond_600SemiBold_Italic,
  CormorantGaramond_700Bold,
} from '@expo-google-fonts/cormorant-garamond';
import {
  JetBrainsMono_400Regular,
  JetBrainsMono_700Bold,
} from '@expo-google-fonts/jetbrains-mono';
import { AuthProvider, useAuth } from '@/hooks/useAuth';
import { AuthModalProvider } from '@/contexts/AuthModalContext';
import { CartProvider } from '@/contexts/CartContext';
import { BookingCartProvider } from '@/contexts/BookingCartContext';
import { ClientNotificationsProvider } from '@/contexts/ClientNotificationsContext';
import { LanguageProvider } from '@/contexts/LanguageContext';
import { StripeWrapper } from '@/components/booking/StripeWrapper';
import { CookieBanner } from '@/components/CookieBanner';
import { injectWebGlobalCss } from '@/constants/webGlobalCss';
import { initSentry, SentryErrorBoundary, setSentryUser } from '@/services/sentry';

// Init Sentry le plus tôt possible (hors composant) : no-op si
// EXPO_PUBLIC_SENTRY_MOBILE_DSN n'est pas définie.
initSentry();

SplashScreen.preventAutoHideAsync();
injectWebGlobalCss();

function RootNavigation() {
  const { isLoading, user } = useAuth();

  useEffect(() => {
    if (!isLoading) {
      SplashScreen.hideAsync();
    }
  }, [isLoading]);

  // Propage l'ID user dans le scope Sentry (pas d'email, pas de username).
  useEffect(() => {
    setSentryUser(user?.id ?? null);
  }, [user?.id]);

  return (
    <>
      <StatusBar style="light" />
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="(auth)" />
        <Stack.Screen name="(tabs)" options={{ title: 'WilloBarber' }} />
        <Stack.Screen name="(booking)" />
        <Stack.Screen name="cart" options={{ headerShown: false }} />
        <Stack.Screen name="booking-cart" options={{ headerShown: false }} />
        <Stack.Screen name="club" options={{ headerShown: false }} />
        <Stack.Screen name="willo" options={{ headerShown: false }} />
        <Stack.Screen
          name="coiffeur"
          options={{
            presentation: 'transparentModal',
            headerShown: false,
            animation: 'fade',
          }}
        />
      </Stack>
      {/* Cookie banner — no-op hors Platform.OS === 'web' (cf. CookieBanner). */}
      <CookieBanner />
    </>
  );
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    CormorantGaramond_300Light,
    CormorantGaramond_300Light_Italic,
    CormorantGaramond_400Regular,
    CormorantGaramond_400Regular_Italic,
    CormorantGaramond_600SemiBold,
    CormorantGaramond_600SemiBold_Italic,
    CormorantGaramond_700Bold,
    JetBrainsMono_400Regular,
    JetBrainsMono_700Bold,
  });

  if (!fontsLoaded) {
    return null;
  }

  return (
    // SafeAreaProvider doit englober l'app pour que SafeAreaView /
    // useSafeAreaInsets (CoiffeurTopBar, book.tsx, catalogue.tsx) mesurent de
    // vrais insets — sans lui, ils retombent silencieusement sur 0 partout.
    <SafeAreaProvider>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <StripeWrapper>
          <LanguageProvider>
            <AuthProvider>
              <ClientNotificationsProvider>
                <CartProvider>
                  <BookingCartProvider>
                    <AuthModalProvider>
                      {/* ErrorBoundary Sentry : catch les crashes React */}
                      {/* gracieusement (écran blanc par défaut). Passthrough */}
                      {/* si Sentry n'est pas init (pas de DSN). */}
                      <SentryErrorBoundary>
                        <RootNavigation />
                      </SentryErrorBoundary>
                    </AuthModalProvider>
                  </BookingCartProvider>
                </CartProvider>
              </ClientNotificationsProvider>
            </AuthProvider>
          </LanguageProvider>
        </StripeWrapper>
      </GestureHandlerRootView>
    </SafeAreaProvider>
  );
}
