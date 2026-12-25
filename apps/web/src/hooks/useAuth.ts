import { useCallback, useEffect, useState } from 'react';
import { authApi } from '../lib/api';
import type { Diet, UserProfile } from '../types';

const TOKEN_STORAGE_KEY = 'twiggy_genie_session';

export function useAuth() {
  const [token, setToken] = useState<string | null>(() => {
    try {
      return window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(token));
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<string | null>(null);

  const persistToken = useCallback((next: string | null) => {
    setToken(next);
    try {
      if (next) window.sessionStorage.setItem(TOKEN_STORAGE_KEY, next);
      else window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // ignore storage failure
    }
  }, []);

  const logout = useCallback(
    (expired = false) => {
      persistToken(null);
      setUser(null);
      setSessionExpiredMessage(
        expired ? 'Your session expired. Please sign in again.' : null,
      );
    },
    [persistToken],
  );

  const handleUnauthorized = useCallback(() => {
    logout(true);
  }, [logout]);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    authApi
      .me(token)
      .then((res) => {
        if (!cancelled) {
          setUser(res.user);
          setSessionExpiredMessage(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          logout(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, logout]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await authApi.login({ email, password });
      persistToken(res.token);
      setUser(res.user);
      setSessionExpiredMessage(null);
    },
    [persistToken],
  );

  const signup = useCallback(
    async (data: {
      name: string;
      email: string;
      password: string;
      city: string;
      deliveryAddress: string;
      diet: Diet;
      allergens: string[];
      defaultBudget?: number | null;
    }) => {
      const res = await authApi.signup(data);
      persistToken(res.token);
      setUser(res.user);
      setSessionExpiredMessage(null);
    },
    [persistToken],
  );

  return {
    token,
    user,
    setUser,
    loading,
    sessionExpiredMessage,
    login,
    signup,
    logout: () => logout(false),
    handleUnauthorized,
  };
}
