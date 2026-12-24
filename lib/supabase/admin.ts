import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Service-role client, shared by the web API routes and the worker.
 *
 * Bypasses RLS — never import this into browser code and never expose the
 * service-role key to the client.
 */
export function getSupabaseAdmin(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      'NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set — see .env.example',
    );
  }
  return createClient(url, key, { auth: { persistSession: false } });
}
