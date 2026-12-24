import type { SessionState } from '../hooks/useSession';
import { ErrorMessage } from './ErrorMessage';

/** Sign-in state, with the "Try as guest" button when there is no session. */
export function SessionPanel({ session }: { session: SessionState }) {
  const { status, isGuest, isSigningIn, error, signInAsGuest } = session;

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-slate-300">Session</h2>
        <p role="status" className="text-sm text-slate-400">
          {status === 'loading' && 'Checking for a session…'}
          {status === 'signed-in' && (
            <span className="text-emerald-300">
              {isGuest ? 'Guest session active' : 'Signed in'}
            </span>
          )}
        </p>
      </div>

      {status === 'signed-out' && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={signInAsGuest}
            disabled={isSigningIn}
            className="rounded-lg border border-slate-600 px-4 py-2 text-sm text-slate-200 hover:border-cyan-500 hover:text-cyan-300 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSigningIn ? 'Signing in…' : 'Try as guest'}
          </button>
          <p className="text-xs text-slate-400">
            No account needed. Your jobs stay tied to this browser.
          </p>
        </div>
      )}

      {status === 'unavailable' && (
        <ErrorMessage>
          Sign-in is not configured on this deployment, so uploads are unavailable.
        </ErrorMessage>
      )}
      {error && <ErrorMessage>{error}</ErrorMessage>}
    </div>
  );
}
