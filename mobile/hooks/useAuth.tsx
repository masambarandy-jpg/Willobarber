import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { authApi, onSessionExpired, TokenStorage } from '@/services/api';
import { pendingAvatarStore } from '@/services/pendingAvatar';
import type { LoginPayload, User } from '@/types';

interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
}

interface AuthContextValue extends AuthState {
  login: (payload: LoginPayload) => Promise<void>;
  logout: () => Promise<void>;
  deleteAccount: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    isAuthenticated: false,
    isLoading: true,
  });

  const refreshUser = useCallback(async () => {
    try {
      const user = await authApi.me();
      setState({ user, isAuthenticated: true, isLoading: false });
    } catch {
      // Ne pas déconnecter sur un simple refresh raté — on garde le user actuel.
      // isLoading repasse à false pour ne pas bloquer le chargement initial.
      setState((prev) => ({ ...prev, isLoading: false }));
    }
  }, []);

  // Refresh impossible côté intercepteur (cf. services/api.ts) : la session
  // est perdue, l'app doit l'afficher au lieu de rester « connectée » à vide.
  useEffect(() => onSessionExpired(() => {
    setState({ user: null, isAuthenticated: false, isLoading: false });
  }), []);

  useEffect(() => {
    (async () => {
      const token = await TokenStorage.getAccess();
      if (!token) {
        setState({ user: null, isAuthenticated: false, isLoading: false });
        return;
      }
      await refreshUser();
    })();
  }, [refreshUser]);

  const login = useCallback(async (payload: LoginPayload) => {
    const { access, refresh, user } = await authApi.login(payload);
    await TokenStorage.save(access, refresh);
    setState({ user, isAuthenticated: true, isLoading: false });
    // Décharge la file d'upload « photo choisie au register » si l'email
    // correspond. Non bloquant : le user reste connecté même si l'upload rate.
    try {
      const uploaded = await pendingAvatarStore.consumeIfMatches(user.email);
      if (uploaded) {
        const fresh = await authApi.me();
        setState({ user: fresh, isAuthenticated: true, isLoading: false });
      }
    } catch {
      // ignore
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      const refresh = await TokenStorage.getRefresh();
      if (refresh) await authApi.logout(refresh);
    } catch {
      // ignore
    } finally {
      await TokenStorage.clear();
      setState({ user: null, isAuthenticated: false, isLoading: false });
    }
  }, []);

  const deleteAccount = useCallback(async () => {
    const refresh = await TokenStorage.getRefresh();
    try {
      await authApi.deleteAccount(refresh ?? undefined);
    } finally {
      await TokenStorage.clear();
      setState({ user: null, isAuthenticated: false, isLoading: false });
    }
  }, []);

  return (
    <AuthContext.Provider value={{ ...state, login, logout, deleteAccount, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
