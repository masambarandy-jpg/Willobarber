/**
 * Cookie banner — Expo web export uniquement.
 *
 * Monté par `app/_layout.tsx` via `Platform.OS === 'web'`. Deux boutons
 * (Accepter / Refuser) + un lien vers la politique. Le choix est persisté
 * dans `localStorage` sous la clé `willo_cookie_consent`, de sorte qu'un
 * refus reste effectif à la prochaine visite.
 *
 * V1 : aucun cookie non essentiel n'est aujourd'hui déployé. Le banner
 * respecte quand même l'article 129 de la loi belge Communications
 * électroniques pour la future intégration d'une analytics optionnelle.
 */
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Link } from 'expo-router';
import { useLanguage } from '@/contexts/LanguageContext';

const STORAGE_KEY = 'willo_cookie_consent';

type Choice = 'accepted' | 'declined';

function readStoredChoice(): Choice | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  try {
    const v = window.localStorage.getItem(STORAGE_KEY);
    return v === 'accepted' || v === 'declined' ? v : null;
  } catch {
    return null;
  }
}

function writeStoredChoice(choice: Choice) {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // localStorage peut être bloqué (Safari private mode) : on ignore.
  }
}

const COPY = {
  fr: {
    text:
      "Nous utilisons uniquement les cookies strictement nécessaires au fonctionnement du service. Aucun traceur publicitaire. En savoir plus dans notre",
    link: 'politique de confidentialité',
    accept: 'Accepter',
    decline: 'Refuser',
  },
  nl: {
    text:
      "Wij gebruiken uitsluitend cookies die strikt noodzakelijk zijn voor de werking van de dienst. Geen reclametrackers. Meer in ons",
    link: 'privacybeleid',
    accept: 'Aanvaarden',
    decline: 'Weigeren',
  },
  en: {
    text:
      'We only use strictly necessary cookies to run the service. No advertising trackers. Read more in our',
    link: 'privacy policy',
    accept: 'Accept',
    decline: 'Decline',
  },
} as const;

export function CookieBanner() {
  const { language } = useLanguage();
  const lang: keyof typeof COPY = (['fr', 'nl', 'en'] as const).includes(language as any)
    ? (language as keyof typeof COPY)
    : 'fr';
  const copy = COPY[lang];
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    setVisible(readStoredChoice() === null);
  }, []);

  if (Platform.OS !== 'web' || !visible) return null;

  const choose = (choice: Choice) => {
    writeStoredChoice(choice);
    setVisible(false);
  };

  return (
    <View style={styles.wrapper} accessibilityRole="alert">
      <View style={styles.card}>
        <Text style={styles.text}>
          {copy.text}{' '}
          <Link href="/legal/privacy" style={styles.link}>
            {copy.link}
          </Link>
          .
        </Text>
        <View style={styles.actions}>
          <Pressable
            onPress={() => choose('declined')}
            style={({ hovered }: any) => [styles.btn, styles.btnGhost, hovered && styles.btnGhostHover]}
            accessibilityRole="button"
          >
            <Text style={styles.btnGhostText}>{copy.decline}</Text>
          </Pressable>
          <Pressable
            onPress={() => choose('accepted')}
            style={({ hovered }: any) => [styles.btn, styles.btnPrimary, hovered && styles.btnPrimaryHover]}
            accessibilityRole="button"
          >
            <Text style={styles.btnPrimaryText}>{copy.accept}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    padding: 16,
    zIndex: 1000,
    alignItems: 'center',
    pointerEvents: 'box-none' as any,
  },
  card: {
    maxWidth: 720,
    width: '100%',
    backgroundColor: 'rgba(13, 12, 10, 0.97)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(201, 168, 76, 0.4)',
    padding: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    flexWrap: 'wrap',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  text: { flex: 1, minWidth: 220, color: '#FFFFFF', fontSize: 13, lineHeight: 19 },
  link: { color: '#C9A84C', textDecorationLine: 'underline' as const },
  actions: { flexDirection: 'row', gap: 8, marginLeft: 'auto' as any },
  btn: { paddingVertical: 10, paddingHorizontal: 18, borderRadius: 100 },
  btnGhost: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.3)' },
  btnGhostHover: { borderColor: 'rgba(255,255,255,0.55)' },
  btnGhostText: { color: '#FFFFFF', fontWeight: '600' as const, fontSize: 13 },
  btnPrimary: { backgroundColor: '#C9A84C' },
  btnPrimaryHover: { backgroundColor: '#D4B35A' },
  btnPrimaryText: { color: '#1A1208', fontWeight: '700' as const, fontSize: 13 },
});
