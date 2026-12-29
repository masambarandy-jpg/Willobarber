/**
 * Chantier "service variantes V1.5" partie 2/2 — icônes placeholder pour les
 * variantes qui n'ont pas de photo Cloudinary. SVG inline (zéro emoji produit,
 * decision Randy), via `react-native-svg` déjà présent dans package.json.
 *
 * Deux glyphes seulement en V1 :
 *  - `user`        : variante connue (prestation standard).
 *  - `user-question` : "Je ne sais pas" / variante générique (réservée aux
 *                     futurs états — garde l'API en place).
 */
import React from 'react';
import Svg, { Circle, Path } from 'react-native-svg';

const GOLD = '#C9A84C';

interface Props {
  size?: number;
  color?: string;
}

export function VariantUserIcon({ size = 20, color = GOLD }: Props) {
  // Silhouette classique : rond tête + buste arrondi.
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="8" r="4" stroke={color} strokeWidth="1.6" />
      <Path
        d="M4 20c0-4 3.6-7 8-7s8 3 8 7"
        stroke={color}
        strokeWidth="1.6"
        strokeLinecap="round"
        fill="none"
      />
    </Svg>
  );
}

export function VariantUserQuestionIcon({ size = 20, color = GOLD }: Props) {
  // Même silhouette + point d'interrogation à la place de la tête.
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="8" r="4" stroke={color} strokeWidth="1.6" />
      <Path
        d="M10.5 7c0-1 0.7-1.8 1.7-1.8s1.8 0.8 1.8 1.8c0 1-0.8 1.3-1.5 1.8-0.3 0.2-0.5 0.5-0.5 0.9"
        stroke={color}
        strokeWidth="1.4"
        strokeLinecap="round"
        fill="none"
      />
      <Circle cx="12" cy="10.9" r="0.6" fill={color} />
      <Path
        d="M4 20c0-4 3.6-7 8-7s8 3 8 7"
        stroke={color}
        strokeWidth="1.6"
        strokeLinecap="round"
        fill="none"
      />
    </Svg>
  );
}
