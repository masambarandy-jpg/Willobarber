/**
 * Écran « Check-in salon » — déclenché par le deep link `willobarber://checkin`
 * (QR plastifié à l'entrée du salon). Demande la permission de localisation,
 * envoie les coordonnées au backend qui vérifie que le téléphone est bien
 * dans un rayon ≤ 100 m, puis propose une note rapide optionnelle.
 *
 * Cf. CLAUDE.md « Chantier #7 ».
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Location from 'expo-location';
import { useRouter } from 'expo-router';

import { useAuth } from '@/hooks/useAuth';
import { useAuthModal } from '@/contexts/AuthModalContext';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  salonCheckinApi,
  apiErrorMessage,
  apiErrorStatus,
  type SalonCheckinResponse,
} from '@/services/api';

const BG = '#121212';
const CARD = '#1C1C1E';
const GOLD = '#C9A14D';
const TEXT = '#FFFFFF';
const MUTED = '#8E8E93';
const ERROR = '#FF453A';
const SUCCESS = '#30D158';

const NOTE_MAX = 200;

const QUICK_NOTES = [
  'Je suis pressé',
  'Je veux changer de coupe',
  'Allergie à mentionner',
] as const;

type Phase = 'locating' | 'checking' | 'success' | 'error' | 'noting';

type ErrorCode = 'permission_denied' | 'too_far' | 'rate_limited' | 'generic';

export default function CheckinScreen() {
  const router = useRouter();
  const { isAuthenticated, isLoading } = useAuth();
  const { showLoginModal } = useAuthModal();
  const { t } = useLanguage();

  const [phase, setPhase] = useState<Phase>('locating');
  const [errorCode, setErrorCode] = useState<ErrorCode>('generic');
  const [errorMessage, setErrorMessage] = useState('');
  const [result, setResult] = useState<SalonCheckinResponse | null>(null);
  const [coords, setCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [note, setNote] = useState('');
  const [sendingNote, setSendingNote] = useState(false);

  // Garde-fou : le deep link peut atteindre l'écran sans session active.
  useEffect(() => {
    if (isLoading || isAuthenticated) return;
    showLoginModal(() => router.replace('/checkin'), t('willo.auth.prompt'));
    router.replace('/(tabs)');
  }, [isAuthenticated, isLoading, router, showLoginModal, t]);

  const submitCheckin = useCallback(async (latitude: number, longitude: number) => {
    setPhase('checking');
    try {
      const res = await salonCheckinApi.submit(latitude, longitude);
      setResult(res);
      setCoords({ latitude, longitude });
      setPhase('noting');
    } catch (err) {
      const status = apiErrorStatus(err);
      const code: ErrorCode =
        status === 403 ? 'too_far' : status === 429 ? 'rate_limited' : 'generic';
      setErrorCode(code);
      setErrorMessage(apiErrorMessage(err, 'Impossible de vous enregistrer pour le moment.'));
      setPhase('error');
    }
  }, []);

  const fetchLocation = useCallback(async () => {
    setPhase('locating');
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') {
        setErrorCode('permission_denied');
        setErrorMessage("WilloBarber a besoin de votre position pour vérifier que vous êtes bien au salon.");
        setPhase('error');
        return;
      }
      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      await submitCheckin(pos.coords.latitude, pos.coords.longitude);
    } catch (err) {
      setErrorCode('generic');
      setErrorMessage(apiErrorMessage(err, 'Position indisponible. Réessayez.'));
      setPhase('error');
    }
  }, [submitCheckin]);

  useEffect(() => {
    if (!isAuthenticated) return;
    fetchLocation();
  }, [isAuthenticated, fetchLocation]);

  const handleSubmitNote = useCallback(async () => {
    const trimmed = note.trim();
    if (trimmed.length === 0 || !coords) {
      setPhase('success');
      return;
    }
    // Seconde requête : réutilise les coords déjà validées (le serveur
    // ré-exécute la vérif haversine, même rayon). Le check-in résa reste
    // idempotent côté backend (checked_in déjà à True), la note crée juste
    // une seconde notification côté barbier avec le mot du client.
    setSendingNote(true);
    try {
      await salonCheckinApi.submit(coords.latitude, coords.longitude, trimmed);
    } catch {
      // Best-effort : l'arrivée est déjà enregistrée.
    } finally {
      setSendingNote(false);
      setPhase('success');
    }
  }, [coords, note]);

  const close = useCallback(() => {
    router.replace('/(tabs)');
  }, [router]);

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.header}>
          <Text style={styles.title}>WilloBarber</Text>
          <Text style={styles.subtitle}>Enregistrement à l'arrivée</Text>
        </View>

        {(phase === 'locating' || phase === 'checking') && (
          <View style={styles.card}>
            <ActivityIndicator color={GOLD} size="large" />
            <Text style={styles.cardText}>
              {phase === 'locating'
                ? 'Vérification de votre position…'
                : 'Enregistrement en cours…'}
            </Text>
          </View>
        )}

        {phase === 'error' && (
          <View style={[styles.card, styles.cardError]}>
            <Text style={styles.cardTitleError}>
              {errorCode === 'too_far'
                ? 'Vous devez être au salon'
                : errorCode === 'permission_denied'
                  ? 'Permission refusée'
                  : errorCode === 'rate_limited'
                    ? 'Trop de tentatives'
                    : 'Un problème est survenu'}
            </Text>
            <Text style={styles.cardText}>{errorMessage}</Text>
            {errorCode !== 'rate_limited' && (
              <Pressable style={styles.button} onPress={fetchLocation}>
                <Text style={styles.buttonText}>Réessayer</Text>
              </Pressable>
            )}
            <Pressable style={styles.linkButton} onPress={close}>
              <Text style={styles.linkText}>Retour</Text>
            </Pressable>
          </View>
        )}

        {phase === 'noting' && result && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Bienvenue !</Text>
            <Text style={styles.cardText}>
              {result.status === 'checked_in'
                ? result.already_checked_in
                  ? 'Vous êtes déjà enregistré, Willo arrive dans un instant.'
                  : 'Willo est prévenu, il arrive dans un instant.'
                : 'Willo est prévenu de votre arrivée. Un instant, il va vous dire si un créneau se libère.'}
            </Text>
            {result.has_reward ? (
              <Text style={styles.reward}>🎁 Une récompense fidélité est disponible pour vous.</Text>
            ) : null}

            <Text style={styles.label}>Un mot pour Willo ? (optionnel)</Text>
            <TextInput
              value={note}
              onChangeText={(v) => setNote(v.slice(0, NOTE_MAX))}
              placeholder="Ex. je veux changer de style"
              placeholderTextColor={MUTED}
              multiline
              style={styles.textarea}
              editable={!sendingNote}
            />
            <Text style={styles.counter}>
              {note.length}/{NOTE_MAX}
            </Text>

            <View style={styles.quickRow}>
              {QUICK_NOTES.map((q) => (
                <Pressable
                  key={q}
                  style={styles.quickChip}
                  onPress={() => setNote(q)}
                  disabled={sendingNote}
                >
                  <Text style={styles.quickChipText}>{q}</Text>
                </Pressable>
              ))}
            </View>

            <Pressable
              style={[styles.button, sendingNote && styles.buttonDisabled]}
              onPress={handleSubmitNote}
              disabled={sendingNote}
            >
              {sendingNote ? (
                <ActivityIndicator color={BG} />
              ) : (
                <Text style={styles.buttonText}>
                  {note.trim().length > 0 ? 'Envoyer et fermer' : 'Fermer'}
                </Text>
              )}
            </Pressable>
          </View>
        )}

        {phase === 'success' && (
          <View style={[styles.card, styles.cardSuccess]}>
            <Text style={styles.cardTitleSuccess}>C'est enregistré ✂️</Text>
            <Text style={styles.cardText}>
              Vous êtes enregistré, Willo arrive dans un instant.
            </Text>
            <Pressable style={styles.button} onPress={close}>
              <Text style={styles.buttonText}>Terminer</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: BG },
  container: { padding: 20, flexGrow: 1, justifyContent: 'center' },
  header: { alignItems: 'center', marginBottom: 32 },
  title: { color: GOLD, fontSize: 32, fontWeight: '700', letterSpacing: 2 },
  subtitle: { color: MUTED, fontSize: 14, marginTop: 6, letterSpacing: 1 },
  card: {
    backgroundColor: CARD,
    borderRadius: 16,
    padding: 24,
    gap: 16,
    alignItems: 'center',
  },
  cardError: { borderWidth: 1, borderColor: ERROR },
  cardSuccess: { borderWidth: 1, borderColor: SUCCESS },
  cardTitle: { color: TEXT, fontSize: 22, fontWeight: '600' },
  cardTitleError: { color: ERROR, fontSize: 20, fontWeight: '600' },
  cardTitleSuccess: { color: SUCCESS, fontSize: 22, fontWeight: '600' },
  cardText: { color: TEXT, fontSize: 15, textAlign: 'center', lineHeight: 22 },
  reward: { color: GOLD, fontSize: 14, textAlign: 'center' },
  label: { color: MUTED, fontSize: 13, alignSelf: 'flex-start', marginTop: 12 },
  textarea: {
    width: '100%',
    minHeight: 80,
    backgroundColor: BG,
    color: TEXT,
    padding: 12,
    borderRadius: 10,
    textAlignVertical: 'top',
    fontSize: 14,
  },
  counter: { color: MUTED, fontSize: 11, alignSelf: 'flex-end' },
  quickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' },
  quickChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: '#2A2A2C',
    borderRadius: 999,
  },
  quickChipText: { color: TEXT, fontSize: 12 },
  button: {
    width: '100%',
    backgroundColor: GOLD,
    padding: 14,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 8,
  },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: BG, fontWeight: '700', fontSize: 15 },
  linkButton: { padding: 8 },
  linkText: { color: MUTED, fontSize: 13, textDecorationLine: 'underline' },
});
