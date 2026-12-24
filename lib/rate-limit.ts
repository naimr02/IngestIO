/**
 * IngestIO — upload rate limiting.
 *
 * Two sliding windows apply to every upload: one per user, and a looser one per
 * IP, because guests can create new user IDs at will.
 *
 * Counters live in Upstash Redis. Without it, or when it is unreachable, they fall
 * back to an in-memory Map, which is not shared across instances.
 */

import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { NextResponse } from 'next/server';
import { sanitizeMessage } from '@ingestio/lib/sanitize';

export const RATE_WINDOW_SECONDS = 60;
export const UPLOAD_LIMITS = {
  user: 5,
  /** Higher than the user limit, since people can share an IP. */
  ip: 15,
} as const;
type LimitScope = keyof typeof UPLOAD_LIMITS;

interface LimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  /** Unix time in milliseconds, as in @upstash/ratelimit. */
  reset: number;
}

/** Accepted request times per key, oldest first. Exported for tests. */
export const memoryStore = new Map<string, number[]>();
const MEMORY_MAX_KEYS = 1_000;

function memoryLimit(scope: LimitScope, id: string): LimitResult {
  const now = Date.now();
  const windowMs = RATE_WINDOW_SECONDS * 1000;
  const isLive = (time: number) => time > now - windowMs;

  // Drop stale keys once the map grows, so it can't grow without bound.
  if (memoryStore.size >= MEMORY_MAX_KEYS) {
    for (const [key, times] of memoryStore) if (!times.some(isLive)) memoryStore.delete(key);
  }

  const key = `${scope}:${id}`;
  const times = (memoryStore.get(key) ?? []).filter(isLive);
  const limit = UPLOAD_LIMITS[scope];
  const success = times.length < limit;
  // Rejected requests don't count, or a client that keeps trying never recovers.
  if (success) times.push(now);
  memoryStore.set(key, times);

  return { success, limit, remaining: limit - times.length, reset: times[0]! + windowMs };
}

let redisLimiters: Record<LimitScope, Ratelimit> | undefined;
let redisWarned = false;

function getRedisLimiters(): Record<LimitScope, Ratelimit> | null {
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    if (!redisWarned) {
      console.warn('[rate-limit] UPSTASH_REDIS_REST_URL/TOKEN not set — using in-memory fallback');
      redisWarned = true;
    }
    return null;
  }
  if (!redisLimiters) {
    const redis = Redis.fromEnv();
    const create = (scope: LimitScope) =>
      new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(UPLOAD_LIMITS[scope], `${RATE_WINDOW_SECONDS} s`),
        prefix: `ingestio:ratelimit:${scope}`,
      });
    redisLimiters = { user: create('user'), ip: create('ip') };
  }
  return redisLimiters;
}

async function checkLimit(scope: LimitScope, id: string): Promise<LimitResult> {
  const limiters = getRedisLimiters();
  if (!limiters) return memoryLimit(scope, id);
  try {
    const result = await limiters[scope].limit(id);
    // On a timeout the SDK lets the request through unchecked.
    if (result.reason === 'timeout') throw new Error('timed out');
    return result;
  } catch (err) {
    console.warn(`[rate-limit] Redis unavailable, using memory: ${sanitizeMessage(err)}`);
    return memoryLimit(scope, id);
  }
}

/**
 * First hop of x-forwarded-for. Vercel overwrites this header, so clients can't
 * spoof it there; behind another host, make sure the proxy does the same.
 */
export function getClientIp(headers: Headers): string {
  return headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}

/**
 * Enforce both upload limits. Returns a `429` response when the client is over
 * either one, or `null` to let the request through.
 */
export async function enforceUploadRateLimit(
  request: Request,
  userId: string,
): Promise<NextResponse | null> {
  let result = await checkLimit('user', userId);
  if (result.success) result = await checkLimit('ip', getClientIp(request.headers));
  if (result.success) return null;

  const retryAfter = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));
  return NextResponse.json(
    { error: `Too many uploads. Please try again in ${retryAfter} seconds.` },
    {
      status: 429,
      headers: {
        'retry-after': String(retryAfter),
        'x-ratelimit-limit': String(result.limit),
        'x-ratelimit-remaining': String(Math.max(0, result.remaining)),
        // Unix time in seconds.
        'x-ratelimit-reset': String(Math.ceil(result.reset / 1000)),
      },
    },
  );
}
