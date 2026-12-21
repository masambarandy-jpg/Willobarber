import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { useLanguage } from '@/contexts/LanguageContext';
import { useReducedMotion } from '@/hooks/useReducedMotion';

const DOTS = 3;
const STEP_MS = 200; //  décalage entre deux points
const PULSE_MS = 300; // montée puis descente
const CYCLE_MS = 1200; // identique pour les 3 points : pas de dérive
const MIN_OPACITY = 0.25;

/** « Willo écrit » : bulle bot vide avec 3 points qui s'allument l'un après l'autre. */
export function TypingIndicator() {
  const { t } = useLanguage();
  const reduceMotion = useReducedMotion();
  const dots = useRef(Array.from({ length: DOTS }, () => new Animated.Value(MIN_OPACITY))).current;

  useEffect(() => {
    if (reduceMotion) return;
    const loops = dots.map((value, i) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(i * STEP_MS),
          Animated.timing(value, { toValue: 1, duration: PULSE_MS, easing: Easing.out(Easing.quad), useNativeDriver: true }),
          Animated.timing(value, { toValue: MIN_OPACITY, duration: PULSE_MS, easing: Easing.in(Easing.quad), useNativeDriver: true }),
          Animated.delay(CYCLE_MS - i * STEP_MS - 2 * PULSE_MS),
        ]),
      ),
    );
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [dots, reduceMotion]);

  return (
    <View
      style={styles.row}
      accessible
      accessibilityLabel={t('willo.typing')}
      accessibilityLiveRegion="polite"
      testID="willo-typing"
    >
      <View style={styles.bubble}>
        {reduceMotion ? (
          <Text style={styles.text}>{t('willo.typing')}</Text>
        ) : (
          <View style={styles.dots}>
            {dots.map((opacity, i) => (
              <Animated.View key={i} style={[styles.dot, { opacity }]} />
            ))}
          </View>
        )}
      </View>
      {/* Le chat ne renvoie pas les tool_calls : en dev, on signale seulement l'attente */}
      {__DEV__ && <Text style={styles.devLabel}>🔧 Vérification…</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingHorizontal: 16, marginVertical: 4, alignItems: 'flex-start' },
  bubble: {
    backgroundColor: '#242424',
    borderRadius: 16,
    borderBottomLeftRadius: 4,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  dots: { flexDirection: 'row', gap: 5 },
  dot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: '#EFEFEF' },
  text: { color: '#AAAAAA', fontSize: 14 },
  devLabel: { color: '#555', fontSize: 11, marginTop: 4, marginLeft: 4 },
});
