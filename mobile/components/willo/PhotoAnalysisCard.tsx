import React, { memo, useEffect, useRef } from 'react';
import { Animated, Easing, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLanguage } from '@/contexts/LanguageContext';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import type { WilloPhotoAnalysisAction } from '@/services/willo';

type Props = {
  action: WilloPhotoAnalysisAction;
  /** Rappel : le parent envoie un message « Je voudrais {serviceName} » au chat. */
  onPickRecommendation: (serviceName: string) => void;
};

function PhotoAnalysisCardBase({ action, onPickRecommendation }: Props) {
  const { t } = useLanguage();
  const reduced = useReducedMotion();
  const opacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(reduced ? 0 : 8)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: reduced ? 0 : 220,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration: reduced ? 0 : 220,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [opacity, reduced, translateY]);

  const { photo_url, result } = action;

  return (
    <Animated.View
      style={[styles.card, { opacity, transform: [{ translateY }] }]}
      accessibilityRole="summary"
      testID="willo-photo-analysis"
    >
      <View style={styles.header}>
        <Image source={{ uri: photo_url }} style={styles.thumb} accessibilityIgnoresInvertColors />
        <View style={styles.headerText}>
          <Text style={styles.kicker}>{t('willo.vision.kicker')}</Text>
          <Text style={styles.subtitle} numberOfLines={2}>
            {t('willo.vision.summary')
              .replace('{face}', result.face_shape)
              .replace('{hair}', result.hair_type)
              .replace('{density}', result.density)}
          </Text>
        </View>
      </View>

      <Text style={styles.recoTitle}>{t('willo.vision.recos.title')}</Text>
      <View style={styles.recos}>
        {result.recommendations.map((rec) => (
          <View key={rec.service_id} style={styles.reco} testID={`willo-photo-reco-${rec.service_id}`}>
            <Text style={styles.recoName}>{rec.service_name}</Text>
            <Text style={styles.recoJustification}>{rec.justification}</Text>
            <Pressable
              onPress={() => onPickRecommendation(rec.service_name)}
              accessibilityRole="button"
              accessibilityLabel={t('willo.vision.recos.choose').replace('{name}', rec.service_name)}
              style={({ pressed }) => [styles.recoBtn, pressed && styles.recoBtnPressed]}
              testID={`willo-photo-reco-choose-${rec.service_id}`}
            >
              <Text style={styles.recoBtnLabel}>{t('willo.vision.recos.chooseShort')}</Text>
            </Pressable>
          </View>
        ))}
      </View>
    </Animated.View>
  );
}

export const PhotoAnalysisCard = memo(
  PhotoAnalysisCardBase,
  (prev, next) => prev.action.analysis_id === next.action.analysis_id,
);

const GOLD = '#C9A14D';
const CARD_BG = '#1A1A1A';
const BORDER = '#2A2A2A';

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 12,
    marginVertical: 6,
    backgroundColor: CARD_BG,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: BORDER,
    padding: 14,
    gap: 12,
  },
  header: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  thumb: { width: 64, height: 64, borderRadius: 10, backgroundColor: '#0D0D0D' },
  headerText: { flex: 1 },
  kicker: {
    color: GOLD,
    fontSize: 11,
    letterSpacing: 1.1,
    textTransform: 'uppercase',
    marginBottom: 2,
  },
  subtitle: { color: '#EFEFEF', fontSize: 14, lineHeight: 19 },

  recoTitle: { color: '#8A8A8A', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.8 },
  recos: { gap: 10 },
  reco: {
    backgroundColor: '#121212',
    borderRadius: 12,
    padding: 12,
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#242424',
  },
  recoName: { color: '#FFFFFF', fontSize: 15, fontWeight: '600' },
  recoJustification: { color: '#B5B5B5', fontSize: 13, lineHeight: 18 },
  recoBtn: {
    marginTop: 6,
    alignSelf: 'flex-start',
    backgroundColor: GOLD,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  recoBtnPressed: { opacity: 0.8 },
  recoBtnLabel: { color: '#1A1200', fontSize: 13, fontWeight: '600' },
});
