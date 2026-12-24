import type { SupabaseClient, User } from '@supabase/supabase-js';

/** Extract a `Bearer <token>` from request headers, if present. */
export function getBearerToken(headers: Headers): string | null {
  const header = headers.get('authorization');
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

/**
 * Resolve the user by asking the Auth server, or null when the token is missing,
 * expired or invalid. Also catches revoked sessions, so uploads use this.
 */
export async function getRequestUser(
  supabase: SupabaseClient,
  headers: Headers,
): Promise<User | null> {
  const token = getBearerToken(headers);
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  return error ? null : data.user;
}

/**
 * Resolve the user ID from the token's claims, or null as above. Verified locally
 * when the project uses asymmetric signing keys, which matters for the 2 s status
 * poll. With legacy symmetric keys supabase-js asks the Auth server instead.
 */
export async function getRequestUserId(
  supabase: SupabaseClient,
  headers: Headers,
): Promise<string | null> {
  const token = getBearerToken(headers);
  if (!token) return null;
  const { data, error } = await supabase.auth.getClaims(token);
  return error ? null : (data?.claims.sub ?? null);
}
