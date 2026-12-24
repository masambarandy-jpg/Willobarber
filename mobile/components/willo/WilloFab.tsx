import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import MaskedView from '@react-native-masked-view/masked-view';
import { useAuth } from '@/hooks/useAuth';
import { useAuthModal } from '@/contexts/AuthModalContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { Fonts } from '@/constants/Fonts';

export const WILLO_FAB_TOOLTIP_SEEN_KEY = 'willo-fab-tooltip-seen';
const WILLO_ROUTE = '/willo';

const SIZE = 64;
const BOTTOM_GAP = 18;
const HALO_SIZE = SIZE * 1.2;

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
  const shimmerAnim = useRef(new Animated.Value(0)).current;
  const haloAnim = useRef(new Animated.Value(0)).current;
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

  // Shimmer iridescent : un cycle complet toutes les 4.5s, reste invisible
  // 70 % du temps puis balaye la surface (mime le @keyframes shimmer du mockup).
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(shimmerAnim, {
        toValue: 1,
        duration: 4500,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [shimmerAnim]);

  // Halo doré qui respire : 3.5 s par cycle, scale 0.8 ↔ 1.15, opacity 0.55 ↔ 0.9.
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(haloAnim, {
          toValue: 1,
          duration: 1750,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(haloAnim, {
          toValue: 0,
          duration: 1750,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [haloAnim]);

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

  // Interpolations shimmer : garde la zone translucide 70 % du temps, puis
  // monte à opacity 0.6 (compense l'absence de mix-blend-mode screen en RN)
  // pendant qu'elle balaye de -70 % à +70 % du FAB en diagonale.
  const shimmerTranslateX = shimmerAnim.interpolate({
    inputRange: [0, 0.7, 0.95, 1],
    outputRange: [-SIZE * 0.7, -SIZE * 0.7, SIZE * 0.7, SIZE * 0.7],
  });
  const shimmerTranslateY = shimmerAnim.interpolate({
    inputRange: [0, 0.7, 0.95, 1],
    outputRange: [-SIZE * 0.7, -SIZE * 0.7, SIZE * 0.7, SIZE * 0.7],
  });
  const shimmerOpacity = shimmerAnim.interpolate({
    inputRange: [0, 0.7, 0.75, 0.95, 0.99, 1],
    outputRange: [0, 0, 0.6, 0.6, 0, 0],
  });

  const haloScale = haloAnim.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1.15] });
  const haloOpacity = haloAnim.interpolate({ inputRange: [0, 1], outputRange: [0.55, 0.9] });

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

      {/* Shadow externe + conteneur : le halo déborde sous le Pressable
          (overflow visible par défaut), puis le Pressable circulaire clippe
          le shimmer en interne via overflow: hidden. */}
      <View style={styles.fabShadow}>
        <Animated.View
          pointerEvents="none"
          style={[
            styles.halo,
            {
              opacity: haloOpacity,
              transform: [{ scale: haloScale }],
            },
          ]}
        />
        <Pressable
          onPress={handlePress}
          onLongPress={() => showTooltip(LONG_PRESS_TOOLTIP_DURATION_MS)}
          delayLongPress={LONG_PRESS_MS}
          accessibilityRole="button"
          accessibilityLabel={label}
          testID="willo-fab"
          style={({ pressed }) => [styles.fab, pressed && styles.fabPressed]}
        >
          {/* Fond dark luxury (linear-gradient 145deg du mockup V2). */}
          <LinearGradient
            colors={['#1a1611', '#050403']}
            start={{ x: 0.3, y: 0 }}
            end={{ x: 0.7, y: 1 }}
            style={StyleSheet.absoluteFill}
          />

          {/* Shimmer iridescent qui balaye en diagonale (115°) toutes les 4.5 s. */}
          <Animated.View
            pointerEvents="none"
            style={[
              styles.shimmer,
              {
                opacity: shimmerOpacity,
                transform: [
                  { translateX: shimmerTranslateX },
                  { translateY: shimmerTranslateY },
                ],
              },
            ]}
          >
            <LinearGradient
              colors={[
                'rgba(232,160,184,0)',
                'rgba(232,160,184,0.4)',
                'rgba(245,217,123,0.6)',
                'rgba(253,244,209,0.7)',
                'rgba(200,224,240,0.6)',
                'rgba(138,149,181,0.4)',
                'rgba(138,149,181,0)',
              ]}
              locations={[0.42, 0.47, 0.49, 0.5, 0.51, 0.53, 0.6]}
              start={{ x: 0, y: 0.1 }}
              end={{ x: 1, y: 0.9 }}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>

          {/* Reflet "lune" : petite ellipse blanche douce en haut de la pastille. */}
          <View style={styles.moonReflet} pointerEvents="none">
            <LinearGradient
              colors={['rgba(255,255,255,0.22)', 'rgba(255,255,255,0)']}
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 1 }}
              style={styles.moonRefletFill}
            />
          </View>

          {/* Lettre « w » Cormorant italic, masquée par un dégradé or 4 stops. */}
          <MaskedView
            style={styles.wMask}
            maskElement={
              <View style={styles.wMaskInner}>
                <Text style={styles.wLetter}>w</Text>
              </View>
            }
          >
            <LinearGradient
              colors={['#FDF4D1', '#F5D97B', '#D4AF37', '#8A6A2C']}
              locations={[0, 0.3, 0.65, 1]}
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 1 }}
              style={StyleSheet.absoluteFill}
            />
          </MaskedView>
        </Pressable>
      </View>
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
  // Shadow externe multi-couches reprise du mockup V2 : halo doré ample + ombre
  // noire + highlight blanc intérieur discret. Pas d'overflow hidden ici pour
  // que le halo pulsant puisse déborder.
  fabShadow: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow:
      '0 10px 30px -8px rgba(201,161,77,0.5), 0 4px 12px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.08)',
  },
  // Halo externe qui respire. Centré sur le Pressable via top/left négatifs
  // (SIZE * 0.1 = 10 % de débordement sur chaque côté).
  halo: {
    position: 'absolute',
    width: HALO_SIZE,
    height: HALO_SIZE,
    top: -SIZE * 0.1,
    left: -SIZE * 0.1,
    borderRadius: HALO_SIZE / 2,
    backgroundColor: 'rgba(201,168,76,0.25)',
  },
  fab: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    borderWidth: 1.2,
    borderColor: 'rgba(201,161,77,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
    // Clippe le shimmer au disque. Shadow déjà gérée par fabShadow en amont.
    overflow: 'hidden',
  },
  fabPressed: {
    transform: [{ scale: 0.94 }],
  },
  // Carré 2× la taille du FAB pour que la bande diagonale traverse entièrement
  // la pastille quand on translate de ±70 % en x/y.
  shimmer: {
    position: 'absolute',
    top: -SIZE / 2,
    left: -SIZE / 2,
    width: SIZE * 2,
    height: SIZE * 2,
  },
  moonReflet: {
    position: 'absolute',
    top: 8,
    left: '22%',
    right: '22%',
    height: 14,
    borderRadius: 999,
    overflow: 'hidden',
  },
  moonRefletFill: {
    flex: 1,
    borderRadius: 999,
  },
  wMask: {
    width: 40,
    height: 42,
  },
  wMaskInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
  },
  wLetter: {
    fontFamily: Fonts.italic,
    fontSize: 36,
    lineHeight: 36,
    color: '#000000',
    textAlign: 'center',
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
