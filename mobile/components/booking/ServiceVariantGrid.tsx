/**
 * Chantier "service variantes V1.5" partie 2/2 — grille des variantes sous un
 * service parent ("Signature → Taper bas / mid / haut / Burst / Drop").
 *
 * Grille responsive : 2 colonnes mobile / 3 colonnes iPad + web (seuil 768px,
 * cohérent avec `useIsTablet`). Photo ou icône SVG placeholder (zéro emoji
 * produit), nom en MAJUSCULES, carte d'option sélectionnable avec le même
 * code couleur gold que le reste du wizard.
 *
 * L'ouverture/fermeture au moment où un service est (dé)sélectionné est
 * animée via `LayoutAnimation` dans le parent (Step1Service) ; cette grille
 * ne contrôle que la mise en page.
 */
import React from 'react';
import {
  Image,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { Fonts } from '@/constants';
import type { ApiServiceVariant } from './data';
import { VariantUserIcon } from './VariantIcons';

const GOLD        = '#C9A84C';
const CARD_BG     = '#141210';
const CARD_BG_ON  = '#1A1A14';
const BORDER_OFF  = 'rgba(255,255,255,0.08)';
const GREY        = '#6B6560';

interface Props {
  variants: ApiServiceVariant[];
  selectedId: number | null;
  onSelect: (variant: ApiServiceVariant) => void;
}

export function ServiceVariantGrid({ variants, selectedId, onSelect }: Props) {
  const { width } = useWindowDimensions();
  // Seuil 768 px : aligné sur `useIsTablet` (iPad et web large).
  const columns = width >= 768 ? 3 : 2;

  return (
    <View
      style={styles.grid}
      testID="service-variant-grid"
    >
      {variants.map((variant) => {
        const isOn = variant.id === selectedId;
        return (
          <View
            key={variant.id}
            style={[styles.cell, { flexBasis: `${100 / columns}%` }]}
          >
            <TouchableOpacity
              style={[styles.card, isOn && styles.cardActive]}
              onPress={() => onSelect(variant)}
              activeOpacity={0.85}
              testID={`variant-chip-${variant.id}`}
            >
              <View style={styles.imageWrap}>
                {variant.image_url ? (
                  <Image
                    source={{ uri: variant.image_url }}
                    style={styles.image}
                    resizeMode="cover"
                  />
                ) : (
                  <View style={[styles.image, styles.imagePlaceholder]}>
                    <VariantUserIcon size={28} color={isOn ? GOLD : 'rgba(201,168,76,0.75)'} />
                  </View>
                )}
                {isOn && (
                  <View style={styles.check}>
                    <Text style={styles.checkMark}>✓</Text>
                  </View>
                )}
              </View>
              <Text style={styles.name} numberOfLines={1}>
                {variant.name.toUpperCase()}
              </Text>
              {!!variant.description && (
                <Text style={styles.description} numberOfLines={2}>
                  {variant.description}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginHorizontal: -4,
    marginTop: 4,
  },
  cell: {
    padding: 4,
  },
  card: {
    backgroundColor: CARD_BG,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: BORDER_OFF,
    padding: 10,
    alignItems: 'center',
  },
  cardActive: {
    backgroundColor: CARD_BG_ON,
    borderColor: GOLD,
    ...Platform.select({
      ios: {
        shadowColor: GOLD,
        shadowOffset: { width: 0, height: 0 },
        shadowOpacity: 0.3,
        shadowRadius: 10,
      },
      android: { elevation: 3 },
    }),
  },
  imageWrap: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.04)',
    marginBottom: 8,
    position: 'relative',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  imagePlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  check: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: GOLD,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkMark: {
    color: '#1a1208',
    fontSize: 11,
    fontWeight: '700',
  },
  name: {
    fontFamily: Fonts.semiBold,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    color: '#FFFFFF',
    textAlign: 'center',
  },
  description: {
    marginTop: 3,
    fontSize: 11,
    color: GREY,
    textAlign: 'center',
    lineHeight: 14,
  },
});
