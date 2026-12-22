import { useCallback, useEffect, useState } from 'react';
import { fidelityApi, FidelitySummary } from '@/services/api';

interface UseFidelityState {
  data: FidelitySummary | null;
  loading: boolean;
  error: string | null;
}

export function useFidelity() {
  const [state, setState] = useState<UseFidelityState>({ data: null, loading: true, error: null });

  const refresh = useCallback(async () => {
    setState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const data = await fidelityApi.me();
      setState({ data, loading: false, error: null });
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Erreur de chargement';
      setState((prev) => ({ ...prev, loading: false, error: message }));
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { ...state, refresh };
}
