import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { getBrowserSupabase } from '@ingestio/lib/supabase/client';

/** `unavailable`: this build has no Supabase settings, so nobody can sign in. */
export type SessionStatus = 'loading' | 'unavailable' | 'signed-out' | 'signed-in';

export interface SessionState {
  status: SessionStatus;
  /** Null unless `status` is `signed-in`. Changes whenever Supabase refreshes it. */
  token: string | null;
  userId: string | null;
  isGuest: boolean;
  isSigningIn: boolean;
  error: string | null;
  signInAsGuest: () => Promise<void>;
  /** Report a token the API answered with 401. */
  rejectToken: (token: string) => void;
}

/** The visitor's Supabase session, kept current by `onAuthStateChange`. */
export function useSession(): SessionState {
  const supabase = getBrowserSupabase();
  // `undefined` until Supabase has read the stored session.
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [rejectedToken, setRejectedToken] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);

  useEffect(() => {
    if (!supabase) return;
    // Fires once with the stored session, then on every sign-in and refresh.
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => data.subscription.unsubscribe();
  }, [supabase]);

  const signInAsGuest = useCallback(async () => {
    if (!supabase) return;
    setIsSigningIn(true);
    setSignInError(null);
    try {
      const { error } = await supabase.auth.signInAnonymously();
      if (error) throw error;
    } catch (err) {
      const reason = err instanceof Error && err.message ? err.message : 'unknown error';
      setSignInError(`Guest sign-in failed: ${reason}`);
    } finally {
      setIsSigningIn(false);
    }
  }, [supabase]);

  // Comparing tokens, rather than keeping an "expired" flag, means a refreshed
  // token signs the user back in with no further bookkeeping.
  const isRejected = !!session && session.access_token === rejectedToken;
  const active = session && !isRejected ? session : null;

  let status: SessionStatus;
  if (!supabase) status = 'unavailable';
  else if (session === undefined) status = 'loading';
  else status = active ? 'signed-in' : 'signed-out';

  return {
    status,
    token: active?.access_token ?? null,
    userId: active?.user.id ?? null,
    isGuest: active?.user.is_anonymous ?? false,
    isSigningIn,
    error:
      signInError ??
      (isRejected ? 'Your session has expired. Start a new guest session to continue.' : null),
    signInAsGuest,
    rejectToken: setRejectedToken,
  };
}
