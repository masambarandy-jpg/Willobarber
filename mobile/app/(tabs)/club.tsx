import { useCallback, useState } from 'react';
import {
  ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/hooks/useAuth';
import { useFidelity } from '@/hooks/useFidelity';
import { fidelityApi, FidelityTier } from '@/services/api';
import { ClubReward } from '@/components/club/ClubReward';
import { ReferralCard } from '@/components/club/ReferralCard';
import { ApplyReferralSection } from '@/components/club/ApplyReferralSection';
import { WaitlistSection } from '@/components/club/WaitlistSection';

// ─── Palette locale (reprend le mockup Mockup_Fidelite_Points_v4.html) ────────

const palette = {
  bg: '#1a1814',
  cardBg: '#1A1814',
  gold: '#C9A84C',
  goldLight: '#F6E7B8',
  goldDark: '#8A6A2C',
  ivory: '#F5F2EA',
  mute: '#8A857B',
  line: '#26211A',
  black: '#0A0908',
};

const tierMeta: Record<FidelityTier, { label: string; icon: string }> = {
  bronze: { label: 'Bronze', icon: '🥉' },
  argent: { label: 'Argent', icon: '🥈' },
  or: { label: 'Or', icon: '🏆' },
  platine: { label: 'Platine', icon: '💎' },
};

const TIER_STARTS: Record<FidelityTier, number> = { bronze: 0, argent: 250, or: 500, platine: 1000 };

function progressRatio(current: number, tier: FidelityTier, next: FidelityTier | null): number {
  if (!next) return 1;
  const start = TIER_STARTS[tier];
  const end = TIER_STARTS[next];
  if (end <= start) return 1;
  return Math.min(1, Math.max(0, (current - start) / (end - start)));
}

export default function ClubScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const { data, loading, error, refresh } = useFidelity();
  const [redeeming, setRedeeming] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const onRedeem = useCallback(async () => {
    if (!data || redeeming) return;
    setRedeeming(true);
    setFeedback(null);
    try {
      await fidelityApi.redeem();
      setFeedback('Récompense prête ! Faites-la valider au salon à votre prochain RDV.');
      await refresh();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Impossible de réclamer la récompense.';
      setFeedback(msg);
    } finally {
      setRedeeming(false);
    }
  }, [data, redeeming, refresh]);

  if (loading && !data) {
    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        <View style={styles.loadingWrap}>
          <ActivityIndicator color={palette.gold} />
        </View>
      </SafeAreaView>
    );
  }

  if (error || !data) {
    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        <View style={styles.loadingWrap}>
          <Text style={styles.errorText}>{error || 'Chargement impossible.'}</Text>
          <Pressable onPress={refresh} style={styles.retryBtn}>
            <Text style={styles.retryTxt}>Réessayer</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const tier = tierMeta[data.tier];
  const nextTierMeta = data.next_tier ? tierMeta[data.next_tier] : null;
  const fullName = user ? `${user.first_name} ${user.last_name}`.trim() : '';
  const hasPendingRedemption = data.redemptions.some((r) => r.status === 'pending');
  const canRedeem = data.available_rewards > 0 && !hasPendingRedemption;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={22} color={palette.ivory} />
        </Pressable>
        <Text style={styles.headerTitle}>Mon Club WilloBarber</Text>
        <View style={styles.backBtn} />
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} tintColor={palette.gold} />}
      >
        {/* ─── CARTE VIP ──────────────────────────────────────────────── */}
        <LinearGradient
          colors={['#1a1613', '#2a2014', '#1a1613']}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.vipCard}
        >
          <View style={styles.vipGlowTopRight} />
          <View style={styles.vipGlowBottomLeft} />

          <View style={styles.vipHead}>
            <View>
              <Text style={styles.vipLabel}>— MEMBRE</Text>
              <Text style={styles.vipName}>{fullName || 'Vous'}</Text>
            </View>
            <LinearGradient colors={['#C9A84C', '#F6E7B8']} style={styles.vipBadge}>
              <Text style={styles.vipBadgeTxt}>★ {tier.label.toUpperCase()}</Text>
            </LinearGradient>
          </View>

          <View style={styles.vipPoints}>
            <View style={styles.vipPointsRow}>
              <Text style={styles.vipPointsNum}>{data.lifetime_points}</Text>
              <Text style={styles.vipPointsUnit}>pts</Text>
            </View>
            <Text style={styles.vipPointsCaption}>POINTS CUMULÉS</Text>
          </View>

          <View style={styles.vipTier}>
            <View style={[styles.vipTierItem, styles.vipTierCurrent]}>
              <Text style={styles.vipTierIcon}>{tier.icon}</Text>
              <Text style={styles.vipTierName}>{tier.label}</Text>
              <Text style={styles.vipTierSub}>ACTUEL</Text>
            </View>
            <Text style={styles.vipTierArrow}>→</Text>
            {nextTierMeta ? (
              <View style={styles.vipTierItem}>
                <Text style={styles.vipTierIcon}>{nextTierMeta.icon}</Text>
                <Text style={styles.vipTierName}>{nextTierMeta.label}</Text>
                <Text style={styles.vipTierSub}>{data.pts_to_next_tier} PTS</Text>
              </View>
            ) : (
              <View style={styles.vipTierItem}>
                <Text style={styles.vipTierIcon}>✨</Text>
                <Text style={styles.vipTierName}>Niveau max</Text>
                <Text style={styles.vipTierSub}>BRAVO</Text>
              </View>
            )}
          </View>

          <View>
            <View style={styles.vipProgressLabel}>
              <Text style={styles.vipProgressTxt}>PROGRESSION</Text>
              {nextTierMeta && (
                <Text style={styles.vipProgressTxt}>
                  <Text style={styles.vipProgressStrong}>{data.pts_to_next_tier} pts </Text>
                  pour passer {nextTierMeta.label}
                </Text>
              )}
            </View>
            <View style={styles.vipBar}>
              <LinearGradient
                colors={['#8A6A2C', '#C9A84C', '#F6E7B8']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 0 }}
                style={[
                  styles.vipBarFill,
                  { width: `${Math.round(progressRatio(data.lifetime_points, data.tier, data.next_tier) * 100)}%` },
                ]}
              />
            </View>
          </View>
        </LinearGradient>

        {/* ─── RÉCOMPENSES (simplification Randy : une seule récompense -5€) ── */}
        <Text style={styles.sectionTitle}>Mes récompenses</Text>
        <View style={styles.rewards}>
          <View style={styles.rewardsHead}>
            <Text style={{ fontSize: 14 }}>✨</Text>
            <Text style={styles.rewardsTitle}>À débloquer avec vos points</Text>
          </View>
          <ClubReward
            unlocked={data.available_rewards > 0}
            amountEur={data.redemption_amount_eur}
            costPoints={data.redemption_cost_points}
            lifetimePoints={data.lifetime_points}
            availableRewards={data.available_rewards}
            pendingRedemption={hasPendingRedemption}
            canRedeem={canRedeem}
            onRedeem={onRedeem}
            loading={redeeming}
          />
          {feedback && <Text style={styles.feedback}>{feedback}</Text>}
        </View>

        {/* ─── LISTE D'ATTENTE V2 ─────────────────────────────────────── */}
        <Text style={styles.sectionTitle}>Ma liste d'attente</Text>
        <WaitlistSection />

        {/* ─── PARRAINAGE ────────────────────────────────────────────── */}
        <Text style={styles.sectionTitle}>Parrainer un ami</Text>
        <ReferralCard
          code={data.referral_code}
          count={data.referral_count}
        />

        {/* Un seul parrain par client : la section disparaît après saisie. */}
        {!data.referred_by && (
          <>
            <Text style={styles.sectionTitle}>Un parrain à renseigner ?</Text>
            <ApplyReferralSection onApplied={refresh} />
          </>
        )}

        <Text style={styles.footer}>
          Vous gagnez 2 pts par euro dépensé (10 pts par coupe enfant). 1 récompense débloquée tous les 1 000 pts cumulés — votre niveau ne descend jamais.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: palette.bg },
  loadingWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  errorText: { color: palette.ivory, marginBottom: 12 },
  retryBtn: { borderWidth: 1, borderColor: palette.gold, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 6 },
  retryTxt: { color: palette.gold, fontFamily: 'JetBrainsMono_700Bold', letterSpacing: 1, fontSize: 11 },

  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: palette.line,
  },
  backBtn: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { fontFamily: 'CormorantGaramond_400Regular_Italic', fontSize: 20, color: palette.ivory },

  scrollContent: { paddingBottom: 48 },

  // VIP card
  vipCard: {
    marginHorizontal: 14, marginTop: 16, marginBottom: 20,
    borderRadius: 18, overflow: 'hidden',
    borderWidth: 1, borderColor: palette.gold,
    padding: 22,
  },
  vipGlowTopRight: {
    position: 'absolute', top: -50, right: -50, width: 180, height: 180, borderRadius: 90,
    backgroundColor: 'rgba(201,168,76,0.18)',
  },
  vipGlowBottomLeft: {
    position: 'absolute', bottom: -60, left: -40, width: 160, height: 160, borderRadius: 80,
    backgroundColor: 'rgba(246,231,184,0.10)',
  },
  vipHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 20 },
  vipLabel: { fontFamily: 'JetBrainsMono_400Regular', fontSize: 9, color: palette.gold, letterSpacing: 2.5 },
  vipName: { fontFamily: 'CormorantGaramond_400Regular_Italic', fontSize: 18, color: palette.ivory, marginTop: 2 },
  vipBadge: { flexDirection: 'row', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  vipBadgeTxt: { fontFamily: 'JetBrainsMono_700Bold', fontSize: 9, color: palette.black, letterSpacing: 1.5 },

  vipPoints: { alignItems: 'center', marginBottom: 24 },
  vipPointsRow: { flexDirection: 'row', alignItems: 'baseline' },
  vipPointsNum: { fontFamily: 'CormorantGaramond_400Regular_Italic', fontSize: 72, color: palette.gold, lineHeight: 76 },
  vipPointsUnit: { fontFamily: 'CormorantGaramond_400Regular_Italic', fontSize: 24, color: palette.gold, marginLeft: 6 },
  vipPointsCaption: { fontFamily: 'JetBrainsMono_400Regular', fontSize: 10, color: palette.mute, letterSpacing: 2, marginTop: 4 },

  vipTier: {
    flexDirection: 'row', alignItems: 'center',
    paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.3)', borderWidth: 1, borderColor: 'rgba(201,168,76,0.15)',
    marginBottom: 14,
  },
  vipTierItem: { flex: 1, alignItems: 'center' },
  vipTierCurrent: { backgroundColor: 'rgba(201,168,76,0.12)', borderRadius: 6, paddingVertical: 4 },
  vipTierIcon: { fontSize: 20, marginBottom: 4 },
  vipTierName: { fontFamily: 'CormorantGaramond_400Regular_Italic', fontSize: 13, color: palette.ivory },
  vipTierSub: { fontFamily: 'JetBrainsMono_400Regular', fontSize: 8, color: palette.mute, letterSpacing: 1, marginTop: 2 },
  vipTierArrow: { color: palette.gold, fontSize: 14, paddingHorizontal: 6 },

  vipProgressLabel: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 },
  vipProgressTxt: { fontFamily: 'JetBrainsMono_400Regular', fontSize: 9, color: palette.mute, letterSpacing: 1 },
  vipProgressStrong: { color: palette.gold, fontFamily: 'JetBrainsMono_700Bold' },
  vipBar: {
    height: 10, backgroundColor: 'rgba(0,0,0,0.4)', borderRadius: 999,
    overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(201,168,76,0.1)',
  },
  vipBarFill: { height: '100%', borderRadius: 999 },

  sectionTitle: {
    paddingHorizontal: 14, paddingTop: 20, paddingBottom: 10,
    fontFamily: 'CormorantGaramond_400Regular', fontSize: 22, color: palette.ivory,
  },

  rewards: {
    marginHorizontal: 14, marginBottom: 16, padding: 16,
    backgroundColor: palette.cardBg, borderWidth: 1, borderColor: palette.line, borderRadius: 14,
  },
  rewardsHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14 },
  rewardsTitle: { fontFamily: 'CormorantGaramond_400Regular', fontSize: 16, color: palette.ivory },
  feedback: {
    color: palette.goldLight, fontSize: 12, marginTop: 10,
    fontFamily: 'CormorantGaramond_400Regular_Italic',
  },

  footer: {
    paddingHorizontal: 22, marginTop: 8, color: palette.mute, fontSize: 11, lineHeight: 16,
  },
});
