import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

export const SIDEBAR_COLLAPSED_STORAGE_KEY = 'willo-sidebar-collapsed';

// État persistant partagé entre app client et dashboard barbier : si l'un bascule
// la sidebar, l'autre doit refléter le choix au prochain mount, ce qu'AsyncStorage
// garantit, mais on garde un petit cache module-level pour éviter de ré-afficher
// l'état étendu pendant un flash au premier render d'un écran déjà visité dans la
// même session.
let cachedCollapsed: boolean | null = null;

type UseSidebarCollapsed = {
  collapsed: boolean;
  toggle: () => void;
  ready: boolean;
};

export function useSidebarCollapsed(): UseSidebarCollapsed {
  // Par défaut étendue au tout premier lancement (Randy, chantier #11 point 3).
  const [collapsed, setCollapsed] = useState<boolean>(cachedCollapsed ?? false);
  const [ready, setReady] = useState<boolean>(cachedCollapsed !== null);
  const latestValue = useRef<boolean>(collapsed);

  useEffect(() => {
    let cancelled = false;
    if (cachedCollapsed !== null) {
      setReady(true);
      return () => {
        cancelled = true;
      };
    }
    AsyncStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)
      .then((raw) => {
        if (cancelled) return;
        const parsed = raw === '1' || raw === 'true';
        cachedCollapsed = parsed;
        latestValue.current = parsed;
        setCollapsed(parsed);
        setReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = useCallback(() => {
    const next = !latestValue.current;
    latestValue.current = next;
    cachedCollapsed = next;
    setCollapsed(next);
    AsyncStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, next ? '1' : '0').catch(() => {});
  }, []);

  return { collapsed, toggle, ready };
}

/** Réservé aux tests pour réinitialiser le cache module entre scénarios. */
export function __resetSidebarCollapsedCacheForTests() {
  cachedCollapsed = null;
}
