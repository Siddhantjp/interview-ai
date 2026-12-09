import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

/**
 * SessionContext — the user's current working state (resume / job description ids).
 * Persisted to localStorage per browser; cleared on logout or when a different user signs in.
 *
 *   const { session, setSession, clearSession } = useSession();
 *   setSession({ ...session, jdId });            // value
 *   setSession((prev) => ({ ...prev, jdId }));   // updater
 */

const SessionContext = createContext(null);
const STORAGE_KEY = 'session';

export function SessionProvider({ children }) {
  const [session, setSessionState] = useState(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    try {
      if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* storage unavailable (private mode / quota) — keep working in memory */
    }
  }, [session]);

  const setSession = useCallback((data) => setSessionState(data), []);
  const clearSession = useCallback(() => setSessionState(null), []);

  const value = useMemo(() => ({ session, setSession, clearSession }), [session, setSession, clearSession]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error('useSession must be used inside <SessionProvider>');
  }
  return ctx;
}
