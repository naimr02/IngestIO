/** Limits and header names shared by the browser, the API routes and the worker. */

/**
 * Upload cap. Vercel rejects request bodies over 4.5 MB before they reach the
 * route, so 4 MB leaves room for the multipart framing. The storage bucket has
 * the same limit (supabase/migrations/002_harden.sql).
 */
export const MAX_UPLOAD_MB = 4;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
export const FILE_TOO_LARGE_MESSAGE = `File exceeds the ${MAX_UPLOAD_MB} MB limit.`;

/** Request header carrying the user's own Gemini API key. */
export const GEMINI_KEY_HEADER = 'x-gemini-api-key';

/**
 * Only the character set and length: AI Studio issues more than one key format,
 * and Google decides whether a key is valid. Kept out of `schemas.ts` so the
 * browser can check a key without loading Zod.
 */
export const GEMINI_KEY_PATTERN = /^[A-Za-z0-9._-]{20,256}$/;
