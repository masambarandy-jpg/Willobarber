import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { fidelityApi, apiErrorMessage } from '@/services/api';

const palette = {
  cardBg: '#1A1814',
  gold: '#C9A84C',
  goldLight: '#F6E7B8',
  goldDark: '#8A6A2C',
  ivory: '#F5F2EA',
  mute: '#8A857B',
  line: '#26211A',
  black: '#0A0908',
  errorSoft: '#C0392B',
  success: '#6fc191',
};

export function ApplyReferralSection({ onApplied }: { onApplied: () => void }) {
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const trimmed = code.trim().toUpperCase();

  const onSubmit = async () => {
    if (!trimmed) return;
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fidelityApi.applyReferral(trimmed);
      setSuccess(`Vous êtes parrainé par ${res.referred_by_first_name}. Votre bonus arrive à votre 1ère coupe.`);
      onApplied();
    } catch (e) {
      setError(apiErrorMessage(e, 'Code parrain invalide.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={styles.card}>
      <Text style={styles.desc}>
        Un ami vous a transmis son code ? Ajoutez-le : vous recevrez tous les deux
        <Text style={styles.strong}> 100 pts bonus</Text> à votre première coupe.
      </Text>
      <View style={styles.row}>
        <TextInput
          value={code}
          onChangeText={(v) => setCode(v.toUpperCase())}
          placeholder="PRENOM-XXXX"
          placeholderTextColor={palette.mute}
          autoCapitalize="characters"
          autoCorrect={false}
          style={styles.input}
          editable={!submitting}
        />
        <Pressable
          onPress={onSubmit}
          disabled={!trimmed || submitting}
          style={({ pressed }) => [
            styles.submitBtn,
            (!trimmed || submitting) && { opacity: 0.5 },
            pressed && { opacity: 0.85 },
          ]}
        >
          {submitting
            ? <ActivityIndicator size="small" color={palette.black} />
            : <Text style={styles.submitTxt}>VALIDER</Text>}
        </Pressable>
      </View>
      {error && <Text style={styles.error}>{error}</Text>}
      {success && <Text style={styles.success}>{success}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 14, marginBottom: 16, padding: 16,
    backgroundColor: palette.cardBg, borderWidth: 1, borderColor: palette.line, borderRadius: 14,
  },
  desc: { color: palette.mute, fontSize: 11, lineHeight: 16, marginBottom: 12 },
  strong: { color: palette.goldLight, fontWeight: '700' },
  row: { flexDirection: 'row', gap: 6 },
  input: {
    flex: 1, backgroundColor: palette.black, borderWidth: 1, borderColor: palette.goldDark,
    borderRadius: 6, paddingVertical: 10, paddingHorizontal: 12,
    color: palette.gold, fontFamily: 'JetBrainsMono_700Bold', letterSpacing: 1.5, fontSize: 13,
    textAlign: 'center',
  },
  submitBtn: { backgroundColor: palette.gold, paddingHorizontal: 16, borderRadius: 6, justifyContent: 'center' },
  submitTxt: { color: palette.black, fontSize: 10, fontFamily: 'JetBrainsMono_700Bold', letterSpacing: 0.5 },
  error: { color: palette.errorSoft, fontSize: 12, marginTop: 10 },
  success: { color: palette.success, fontSize: 12, marginTop: 10 },
});
