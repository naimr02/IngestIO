import type { SessionState } from '../hooks/useSession';
import { ErrorMessage } from './ErrorMessage';

/** Sign-in state, with the "Try as guest" button when there is no session. */
export function SessionPanel({ session }: { session: SessionState }) {
  const { status, isGuest, isSigningIn, error, signInAsGuest } = session;

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 className="text-sm font-semibold">Session</h2>
        <p role="status" className="text-sm text-soft">
          {status === 'loading' && 'Checking for a session…'}
          {status === 'signed-in' && (isGuest ? 'Guest session active' : 'Signed in')}
        </p>
      </div>

      {status === 'signed-out' && (
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={signInAsGuest}
            disabled={isSigningIn}
            className="btn shrink-0"
          >
            {isSigningIn ? 'Signing in…' : 'Try as guest'}
          </button>
          <p className="text-xs text-soft">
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
