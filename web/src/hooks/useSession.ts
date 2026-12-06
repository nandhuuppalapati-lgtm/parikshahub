import { useCallback, useState } from 'react';
import type { Session } from '../api/types';

const key = (scope: string) => `parikshahub.session.${scope}`;

function read(scope: string): Session | null {
  try {
    const raw = localStorage.getItem(key(scope));
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null; // storage blocked (private mode): just not remembered
  }
}

function write(scope: string, session: Session | null): void {
  try {
    if (session) localStorage.setItem(key(scope), JSON.stringify(session));
    else localStorage.removeItem(key(scope));
  } catch {
    /* storage blocked: the session lives only in memory */
  }
}

/** A login kept per area (candidate / admin), surviving reloads where storage allows. */
export function useSession(scope: 'candidate' | 'admin' | 'hub' | 'centre') {
  const [session, setSession] = useState<Session | null>(() => read(scope));
  const login = useCallback((s: Session) => {
    write(scope, s);
    setSession(s);
  }, [scope]);
  const logout = useCallback(() => {
    write(scope, null);
    setSession(null);
  }, [scope]);
  return { session, login, logout };
}
