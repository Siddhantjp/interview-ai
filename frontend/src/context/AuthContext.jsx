import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import * as authApi from '../api/authApi';
import { refreshSession } from '../api/axiosInstance';
import { tokenStore } from '../auth/tokenStore';
import { useSession } from './SessionContext';

/**
 * AuthContext — who is signed in.
 *   status: 'loading' (restoring session) | 'authenticated' | 'anonymous'
 */
const AuthContext = createContext(null);

const LAST_USER_KEY = 'last_user_id';
/** A one-time message for the sign-in page (e.g. after deleting an account). */
export const AUTH_NOTICE_KEY = 'auth_notice';

export function AuthProvider({ children }) {
  const { clearSession } = useSession();
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState('loading');

  // Drop per-user working state (resume/JD ids) when a different person signs in.
  const adopt = useCallback(
    (nextUser, accessToken) => {
      tokenStore.set(accessToken);
      try {
        const last = localStorage.getItem(LAST_USER_KEY);
        if (last && last !== nextUser.id) clearSession();
        localStorage.setItem(LAST_USER_KEY, nextUser.id);
      } catch {
        /* storage unavailable */
      }
      setUser(nextUser);
      setStatus('authenticated');
    },
    [clearSession]
  );

  const reset = useCallback(() => {
    tokenStore.clear();
    setUser(null);
    setStatus('anonymous');
  }, []);

  // Restore the session from the refresh cookie on first load.
  useEffect(() => {
    let cancelled = false;
    refreshSession()
      .then((data) => !cancelled && adopt(data.user, data.accessToken))
      .catch(() => !cancelled && reset());
    return () => {
      cancelled = true;
    };
  }, [adopt, reset]);

  // The axios layer fires this when a refresh fails mid-session.
  useEffect(() => {
    const onForcedLogout = () => reset();
    window.addEventListener('auth:logout', onForcedLogout);
    return () => window.removeEventListener('auth:logout', onForcedLogout);
  }, [reset]);

  const login = useCallback(
    async (credentials) => {
      const { data } = await authApi.login(credentials);
      adopt(data.data.user, data.data.accessToken);
    },
    [adopt]
  );

  const register = useCallback(
    async (details) => {
      const { data } = await authApi.register(details);
      adopt(data.data.user, data.data.accessToken);
    },
    [adopt]
  );

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      /* the local session is cleared regardless */
    }
    clearSession();
    reset();
  }, [clearSession, reset]);

  /** Permanently deletes the account and all its data; rejects (e.g. wrong password) without signing out. */
  const deleteAccount = useCallback(
    async (password) => {
      await authApi.deleteAccount(password);
      try {
        localStorage.removeItem(LAST_USER_KEY);
        sessionStorage.setItem(AUTH_NOTICE_KEY, 'Your account and all of its data have been deleted.');
      } catch {
        /* storage unavailable */
      }
      clearSession();
      reset();
    },
    [clearSession, reset]
  );

  const value = useMemo(
    () => ({ user, status, login, register, logout, deleteAccount }),
    [user, status, login, register, logout, deleteAccount]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
