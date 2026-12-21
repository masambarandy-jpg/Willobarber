import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, RadialGradient, Stop } from 'react-native-svg';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';
import { useAuth } from '@/hooks/useAuth';
import { useAuthModal } from '@/contexts/AuthModalContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { SparklesIcon } from '@/components/willo/WilloIcons';

export const WILLO_FAB_TOOLTIP_SEEN_KEY = 'willo-fab-tooltip-seen';
const WILLO_ROUTE = '/willo';

const SIZE = 64;
const BOTTOM_GAP = 18;

/**
 * Marge basse à réserver sous le contenu d'une liste qui porte la bulle
 * (64 px de bouton + 18 px d'écart + 8 px d'air) : le dernier élément peut
 * toujours remonter au-dessus de la bulle au lieu de rester dessous.
 */
export const WILLO_FAB_SAFE_AREA = 90;

/**
 * Retrait à droite pour un bloc de texte figé sous la bulle (accueil, scroll
 * à 0) : son texte s'arrête avant la zone du bouton.
 */
export const WILLO_FAB_SAFE_AREA_HORIZONTAL = 72;
const LONG_PRESS_MS = 500;
const FIRST_TOOLTIP_DELAY_MS = 600;
const FIRST_TOOLTIP_DURATION_MS = 4000;
const LONG_PRESS_TOOLTIP_DURATION_MS = 2500;

type Props = {
  /** Escamote le bouton (défilement vers le bas) — cf. useScrollDirection. */
  hidden?: boolean;
  /** Hauteur d'un footer collé en bas de l'écran (ex. CTA du parcours de réservation). */
  bottomOffset?: number;
};

/**
 * Bouton flottant d'accès à Willo, le concierge IA. À poser en dernier enfant
 * d'un écran d'onglet client : il se place 18 px au-dessus de la tab bar.
 */
export function WilloFab({ hidden = false, bottomOffset = 0 }: Props) {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  const { showLoginModal } = useAuthModal();
  const { t } = useLanguage();

  const visibility = useRef(new Animated.Value(hidden ? 0 : 1)).current;
  const tooltipOpacity = useRef(new Animated.Value(0)).current;
  const [tooltipVisible, setTooltipVisible] = useState(false);
  const hideTooltipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    Animated.timing(visibility, {
      toValue: hidden ? 0 : 1,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [hidden, visibility]);

  const showTooltip = useCallback(
    (durationMs: number) => {
      if (hideTooltipTimer.current) clearTimeout(hideTooltipTimer.current);
      setTooltipVisible(true);
      Animated.timing(tooltipOpacity, { toValue: 1, duration: 180, useNativeDriver: true }).start();
      hideTooltipTimer.current = setTimeout(() => {
        Animated.timing(tooltipOpacity, { toValue: 0, duration: 180, useNativeDriver: true }).start(
          ({ finished }) => {
            if (finished) setTooltipVisible(false);
          },
        );
      }, durationMs);
    },
    [tooltipOpacity],
  );

  // Première visite : on présente le bouton une seule fois
  useEffect(() => {
    let cancelled = false;
    let showTimer: ReturnType<typeof setTimeout> | null = null;
    AsyncStorage.getItem(WILLO_FAB_TOOLTIP_SEEN_KEY)
      .then((seen) => {
        if (seen || cancelled) return;
        showTimer = setTimeout(() => {
          showTooltip(FIRST_TOOLTIP_DURATION_MS);
          AsyncStorage.setItem(WILLO_FAB_TOOLTIP_SEEN_KEY, '1').catch(() => {});
        }, FIRST_TOOLTIP_DELAY_MS);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (showTimer) clearTimeout(showTimer);
    };
  }, [showTooltip]);

  useEffect(
    () => () => {
      if (hideTooltipTimer.current) clearTimeout(hideTooltipTimer.current);
    },
    [],
  );

  const handlePress = useCallback(() => {
    if (isAuthenticated) {
      router.push(WILLO_ROUTE);
      return;
    }
    showLoginModal(() => router.push(WILLO_ROUTE), t('willo.auth.prompt'));
  }, [isAuthenticated, router, showLoginModal, t]);

  const label = t('willo.fab.tooltip');

  return (
    <Animated.View
      pointerEvents={hidden ? 'none' : 'box-none'}
      style={[
        styles.anchor,
        {
          bottom: BOTTOM_GAP + bottomOffset,
          opacity: visibility,
          transform: [
            { translateY: visibility.interpolate({ inputRange: [0, 1], outputRange: [20, 0] }) },
            { scale: visibility.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }) },
          ],
        },
      ]}
    >
      {tooltipVisible && (
        <Animated.View pointerEvents="none" style={[styles.tooltip, { opacity: tooltipOpacity }]}>
          <View style={styles.tooltipCapsule}>
            <Text style={styles.tooltipText} numberOfLines={1}>
              {label}
            </Text>
          </View>
          <View style={styles.tooltipArrow} />
        </Animated.View>
      )}

      <Pressable
        onPress={handlePress}
        onLongPress={() => showTooltip(LONG_PRESS_TOOLTIP_DURATION_MS)}
        delayLongPress={LONG_PRESS_MS}
        accessibilityRole="button"
        accessibilityLabel={label}
        testID="willo-fab"
        style={({ pressed }) => [styles.fab, pressed && styles.fabPressed]}
      >
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg width={SIZE - 4} height={SIZE - 4}>
            {/* Foyer décalé en haut à gauche : reflet métallique */}
            <RadialGradient id="willoGold" cx="38%" cy="32%" r="75%" fx="38%" fy="32%">
              <Stop offset="0" stopColor="#F0D77C" />
              <Stop offset="0.55" stopColor="#D4AF37" />
              <Stop offset="1" stopColor="#9A7B2F" />
            </RadialGradient>
            <Circle cx={(SIZE - 4) / 2} cy={(SIZE - 4) / 2} r={(SIZE - 4) / 2} fill="url(#willoGold)" />
          </Svg>
        </View>
        {/* View requise : sur le web, un <svg> non positionné passerait sous le dégradé absolu */}
        <View pointerEvents="none">
          <SparklesIcon size={28} color="#FFFFFF" />
        </View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // Les écrans d'onglet s'arrêtent au bord haut de la tab bar : BOTTOM_GAP
  // place le bouton 18 px au-dessus, aligné sur la marge droite.
  anchor: {
    position: 'absolute',
    right: 18,
    flexDirection: 'row',
    alignItems: 'center',
    zIndex: 50,
  },
  fab: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    borderWidth: 2,
    borderColor: '#E5C46F',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#D4AF37',
    boxShadow: '0 8px 20px rgba(201,161,77,0.5), 0 2px 4px rgba(0,0,0,0.25)',
  },
  fabPressed: {
    transform: [{ scale: 0.94 }],
  },
  tooltip: {
    position: 'absolute',
    right: SIZE + 10,
    flexDirection: 'row',
    alignItems: 'center',
  },
  tooltipCapsule: {
    backgroundColor: '#1E1E1E',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  tooltipText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
  // Triangle pointant vers le bouton (bordures transparentes)
  tooltipArrow: {
    width: 0,
    height: 0,
    borderTopWidth: 6,
    borderBottomWidth: 6,
    borderLeftWidth: 7,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    borderLeftColor: '#1E1E1E',
    marginLeft: -1,
  },
});
