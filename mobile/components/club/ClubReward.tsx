import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

interface Props {
  unlocked: boolean;
  amountEur: number;
  costPoints: number;
  lifetimePoints: number;
  availableRewards: number;
  pendingRedemption: boolean;
  canRedeem: boolean;
  onRedeem: () => void;
  loading: boolean;
}

const palette = {
  gold: '#C9A84C',
  goldDark: '#8A6A2C',
  ivory: '#F5F2EA',
  mute: '#8A857B',
  line: '#26211A',
  black: '#0A0908',
};

export function ClubReward({
  unlocked, amountEur, costPoints, lifetimePoints, availableRewards,
  pendingRedemption, canRedeem, onRedeem, loading,
}: Props) {
  // Pts restants avant le prochain palier (quand aucune récompense n'est encore
  // débloquée). Toujours > 0 quand unlocked === false.
  const pointsToNextUnlock = (() => {
    const claimedAndAvailable = lifetimePoints - (lifetimePoints % costPoints);
    const nextThreshold = claimedAndAvailable + costPoints;
    return Math.max(nextThreshold - lifetimePoints, 0);
  })();

  return (
    <View style={styles.row}>
      <View style={[styles.icon, unlocked ? styles.iconUnlocked : styles.iconLocked]}>
        <Text style={styles.iconEmoji}>🎁</Text>
      </View>
      <View style={styles.info}>
        <Text style={styles.name}>-{amountEur.toFixed(0)} € sur votre prochain RDV</Text>
        <Text style={styles.desc}>
          {pendingRedemption
            ? 'Faites valider la réduction par le salon à votre prochaine coupe.'
            : unlocked
              ? 'À ajouter à votre prochain RDV, votre barbier validera la réduction.'
              : `Débloquez tous les ${costPoints.toLocaleString('fr-FR')} pts cumulés.`}
        </Text>
        {canRedeem && (
          <Pressable onPress={onRedeem} disabled={loading} style={({ pressed }) => [
            styles.useBtn, pressed && { opacity: 0.85 }, loading && { opacity: 0.6 },
          ]}>
            {loading
              ? <ActivityIndicator size="small" color={palette.black} />
              : <Text style={styles.useBtnTxt}>UTILISER</Text>}
          </Pressable>
        )}
        {pendingRedemption && (
          <View style={styles.pendingPill}>
            <Text style={styles.pendingTxt}>EN ATTENTE DE VALIDATION</Text>
          </View>
        )}
      </View>
      <View style={styles.pts}>
        <Text style={unlocked ? styles.ptsUnlocked : styles.ptsLocked}>
          {costPoints.toLocaleString('fr-FR')} pts
        </Text>
        <Text style={styles.ptsSub}>
          {unlocked
            ? (availableRewards > 1 ? `×${availableRewards} dispo` : 'débloqué')
            : `+${pointsToNextUnlock}`}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingVertical: 12 },
  icon: {
    width: 42, height: 42, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, backgroundColor: 'rgba(255,255,255,0.03)',
  },
  iconUnlocked: { borderColor: palette.gold, backgroundColor: 'rgba(201,168,76,0.18)' },
  iconLocked: { borderColor: palette.line, opacity: 0.4 },
  iconEmoji: { fontSize: 20 },
  info: { flex: 1 },
  name: {
    fontFamily: 'CormorantGaramond_400Regular_Italic', fontSize: 15, color: palette.ivory, marginBottom: 2,
  },
  desc: { fontSize: 11, color: palette.mute, lineHeight: 16 },
  useBtn: {
    marginTop: 8, alignSelf: 'flex-start', backgroundColor: palette.gold,
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6,
  },
  useBtnTxt: {
    color: palette.black, fontSize: 10, fontWeight: '800', letterSpacing: 0.5,
    fontFamily: 'JetBrainsMono_700Bold',
  },
  pendingPill: {
    marginTop: 8, alignSelf: 'flex-start',
    borderWidth: 1, borderColor: palette.goldDark, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999,
  },
  pendingTxt: {
    color: palette.gold, fontSize: 9, fontFamily: 'JetBrainsMono_700Bold', letterSpacing: 1,
  },
  pts: { alignItems: 'flex-end' },
  ptsUnlocked: { color: palette.gold, fontFamily: 'JetBrainsMono_700Bold', fontSize: 10, letterSpacing: 1 },
  ptsLocked: { color: palette.mute, fontFamily: 'JetBrainsMono_400Regular', fontSize: 10, letterSpacing: 1 },
  ptsSub: { color: palette.mute, fontSize: 8, marginTop: 2 },
});
