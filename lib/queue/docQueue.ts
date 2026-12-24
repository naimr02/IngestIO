/**
 * IngestIO — BullMQ queue configuration.
 *
 * Pipeline:
 *
 *   web (Next.js) ──enqueue──▶ ingestio.docs ──▶ worker ──▶ Gemini
 *
 * Retry strategy (exponential backoff, 3 attempts, so 2 waits):
 *   generic failures → 2s, 4s
 *   rate-limited (429) → 60s, 120s
 *   permanent failures (`PermanentJobError`) → no retry
 *   After the final attempt the worker marks the `jobs` row as `failed` and
 *   deletes the PDF and the user's Gemini key.
 *
 * The queue runs on Upstash Redis; the free tier (256 MB) is why completed/failed
 * job history is capped via `removeOnComplete` / `removeOnFail`.
 */

import { Queue, type BackoffStrategy, type BackoffOptions, type JobsOptions } from 'bullmq';
import IORedis, { type RedisOptions } from 'ioredis';
import { isRateLimited } from '@ingestio/lib/gemini/client';
import { sanitizeMessage } from '@ingestio/lib/sanitize';
import { extractJobDataSchema } from '@ingestio/shared';
import type { ExtractJobData } from '@ingestio/shared';

/** Redis keys / queue names — treat as an operational contract. */
export const QUEUES = {
  /** Primary extraction queue (web app enqueues, worker consumes). */
  docs: 'ingestio.docs',
} as const;

/** Stable job names — treat as an API contract. */
export const JOB_NAMES = {
  extract: 'doc.extract',
} as const;

/** Base delay (ms) for generic transient failures: 2s → 4s. */
export const RETRY_BASE_DELAY_MS = 2_000;
/** Base delay (ms) for rate-limited (429) failures: 60s → 120s. */
export const RATE_LIMIT_BASE_DELAY_MS = 60_000;

/**
 * Custom backoff strategy. BullMQ's built-in strategies can't inspect the
 * error, so `custom` + this function is how we give 429s a much longer wait.
 * Must be passed as `WorkerOptions.settings.backoffStrategy`.
 */
export const backoffStrategy: BackoffStrategy = (attemptsMade, _type, err) => {
  const base = isRateLimited(err) ? RATE_LIMIT_BASE_DELAY_MS : RETRY_BASE_DELAY_MS;
  return base * 2 ** Math.max(0, attemptsMade - 1);
};

/** Job-level marker that routes retry delays through `backoffStrategy`. */
const CUSTOM_BACKOFF: BackoffOptions = { type: 'custom' };

/**
 * Defaults applied to every job on the primary queue.
 * 3 attempts = 1 initial run + 2 retries, so retries add ~6s of waiting for
 * generic failures and ~3 minutes for rate-limited jobs.
 */
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: CUSTOM_BACKOFF,
  removeOnComplete: { age: 24 * 60 * 60, count: 500 }, // keep 24h / last 500 completed
  removeOnFail: { age: 7 * 24 * 60 * 60, count: 1000 }, // keep 7d / last 1000 failed
};

/**
 * ioredis connection for Upstash Redis. The `rediss://` scheme enables TLS.
 *
 * With no options it suits a BullMQ `Worker`: `maxRetriesPerRequest: null` is
 * required there, and the offline queue stays on so the worker waits out a Redis
 * outage. Web requests must fail fast instead, so they override both.
 */
export function createRedisConnection(options: RedisOptions = {}): IORedis {
  const redisUrl = process.env.UPSTASH_REDIS_URL;
  if (!redisUrl) {
    throw new Error('UPSTASH_REDIS_URL is not set — see .env.example');
  }
  const redis = new IORedis(redisUrl, { maxRetriesPerRequest: null, ...options });
  // Without a listener ioredis prints the raw error to stderr.
  redis.on('error', (err) => console.error(`[redis] ${sanitizeMessage(err)}`));
  return redis;
}

// The web app's connections are module-level singletons, reused across requests.

let webRedis: IORedis | undefined;
let docQueue: Queue<ExtractJobData> | undefined;

/**
 * Connection for plain commands in web requests. Commands wait for a (re)connect,
 * but for 5 seconds at most, so an unreachable Redis can't hang an upload.
 */
export function getWebRedis(): IORedis {
  webRedis ??= createRedisConnection({ maxRetriesPerRequest: 1, commandTimeout: 5_000 });
  return webRedis;
}

/** Primary extraction queue, as used by the web app to enqueue. */
export function getDocQueue(): Queue<ExtractJobData> {
  if (!docQueue) {
    docQueue = new Queue<ExtractJobData>(QUEUES.docs, {
      // BullMQ advises no offline queue for a `Queue`, so `add` fails fast.
      connection: createRedisConnection({ enableOfflineQueue: false }),
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    });
    docQueue.on('error', (err) => console.error(`[queue] ${sanitizeMessage(err)}`));
  }
  return docQueue;
}

/**
 * Convenience enqueue helper. The BullMQ jobId is derived from the `jobs` row
 * PK, so enqueueing the same job twice is a no-op.
 *
 * The payload is validated before the queue is even touched. Unknown properties
 * are stripped, so nothing but the schema's fields can reach Redis.
 *
 * NOTE: the prefix uses a hyphen, not a colon — colons are reserved Redis key
 * delimiters and BullMQ rejects custom jobIds containing them (HTTP 503).
 */
export async function enqueueExtraction(data: ExtractJobData): Promise<void> {
  const valid = extractJobDataSchema.parse(data);
  await getDocQueue().add(JOB_NAMES.extract, valid, {
    jobId: `ingestio-${valid.jobId}`,
  });
}
