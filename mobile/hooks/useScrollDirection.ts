import { useCallback, useRef, useState } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';

export type ScrollDirection = 'up' | 'down';

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;
export type ScrollHandler = (event: ScrollEvent) => void;

/**
 * Combine plusieurs handlers onScroll sur une même liste (ex. accordéon qui
 * suit l'offset + bouton Willo). À mémoïser côté écran (useMemo).
 */
export function chainScrollHandlers(...handlers: ScrollHandler[]): ScrollHandler {
  return (event) => {
    for (const handler of handlers) handler(event);
  };
}

/**
 * Sens du dernier défilement d'un ScrollView / FlatList.
 *
 * Brancher `onScroll` sur la liste (avec `scrollEventThrottle={16}`) puis lire
 * `hidden` : vrai dès qu'on descend, faux dès qu'on remonte ou qu'on revient
 * en haut. Sert à escamoter les éléments flottants (bouton Willo) pendant la
 * lecture sans les perdre de vue.
 *
 * `threshold` (px) ignore les micro-mouvements du doigt. L'offset est borné au
 * contenu réel pour que le rebond iOS en bas de page ne compte pas comme un
 * défilement vers le haut.
 */
export function useScrollDirection(threshold = 8) {
  const [direction, setDirection] = useState<ScrollDirection>('up');
  const lastY = useRef(0);

  const onScroll = useCallback(
    (event: ScrollEvent) => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      const maxY = Math.max(0, contentSize.height - layoutMeasurement.height);
      const y = Math.min(Math.max(contentOffset.y, 0), maxY);

      if (y <= 0) {
        lastY.current = 0;
        setDirection('up');
        return;
      }

      const delta = y - lastY.current;
      if (Math.abs(delta) < threshold) return;

      lastY.current = y;
      // setState ignore une valeur identique : pas de rendu à chaque événement
      setDirection(delta > 0 ? 'down' : 'up');
    },
    [threshold],
  );

  return { direction, hidden: direction === 'down', onScroll };
}
