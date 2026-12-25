import { NextResponse } from 'next/server';
import {
  isAuthRetryableFetchError,
  type AuthError,
  type SupabaseClient,
  type User,
} from '@supabase/supabase-js';
import { sanitizeMessage } from '@ingestio/lib/sanitize';

/** Extract a `Bearer <token>` from request headers, if present. */
export function getBearerToken(headers: Headers): string | null {
  const header = headers.get('authorization');
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

const unauthorized = () => NextResponse.json({ error: 'unauthorized' }, { status: 401 });

/**
 * 401 only when the token itself is bad. The page answers a 401 by dropping the
 * session, and a guest can't get a dropped session back. So when the Auth server
 * could not be asked, answer 503, which the page retries.
 */
function authErrorResponse(error: AuthError): NextResponse {
  const isUnavailable =
    isAuthRetryableFetchError(error) || // network errors and most 5xx
    error.name === 'AuthUnknownError' || // the reply was not JSON
    error.status === 429 ||
    (error.status ?? 0) >= 500;
  if (!isUnavailable) return unauthorized();

  console.error(`[auth] could not check a token: ${sanitizeMessage(error)}`);
  return NextResponse.json(
    { error: 'Sign-in could not be checked. Please try again in a moment.' },
    { status: 503 },
  );
}

/**
 * Resolve the user by asking the Auth server, or the response to send instead.
 * Also catches revoked sessions, so uploads use this.
 */
export async function getRequestUser(
  supabase: SupabaseClient,
  headers: Headers,
): Promise<User | NextResponse> {
  const token = getBearerToken(headers);
  if (!token) return unauthorized();
  const { data, error } = await supabase.auth.getUser(token);
  return error ? authErrorResponse(error) : data.user;
}

/**
 * Resolve the user ID from the token's claims, or a response as above. Verified
 * locally when the project uses asymmetric signing keys, which matters for the 2 s
 * status poll. With legacy symmetric keys supabase-js asks the Auth server instead.
 */
export async function getRequestUserId(
  supabase: SupabaseClient,
  headers: Headers,
): Promise<string | NextResponse> {
  const token = getBearerToken(headers);
  if (!token) return unauthorized();
  const { data, error } = await supabase.auth.getClaims(token);
  if (error) return authErrorResponse(error);
  return data?.claims.sub ?? unauthorized();
}
