/**
 * IngestIO — BullMQ queue configuration.
 *
 * Pipeline:
 *
 *   web (Next.js) ──enqueue──▶ ingestio.docs ──▶ worker ──▶ Gemini
 *
 * Retry strategy (exponential backoff, 3 attempts, so 2 waits):
 *   generic failures → 2s, 4s
 *   Gemini unavailable (5xx, network) → 15s, 60s
 *   rate-limited (429) → the wait Google asks for (5 min at most), else 60s, 120s
 *   timeouts and unreadable replies → 2 attempts (`JobError.maxAttempts`)
 *   permanent failures (`PermanentJobError`) → no retry
 *   After the final attempt the worker marks the `jobs` row as `failed` and
 *   deletes the PDF and the user's Gemini key.
 *
 * The queue runs on Upstash Redis; the free tier (256 MB) is why completed/failed
 * job history is capped via `removeOnComplete` / `removeOnFail`.
 */

import { Queue, type BackoffStrategy, type BackoffOptions, type JobsOptions } from 'bullmq';
import IORedis, { type RedisOptions } from 'ioredis';
import { GeminiRateLimitError, GeminiUnavailableError } from '@ingestio/lib/gemini/client';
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
/** Longest wait after a 429, whatever Google asks: the user's key expires in an hour. */
export const RATE_LIMIT_MAX_DELAY_MS = 5 * 60_000;
/** Base delay (ms) when Gemini is unavailable: 15s → 60s. */
export const UNAVAILABLE_BASE_DELAY_MS = 15_000;

/** Add up to 20%, so jobs that failed together don't all retry together. */
const withJitter = (delayMs: number) => Math.round(delayMs * (1 + Math.random() * 0.2));

/**
 * Custom backoff strategy. BullMQ's built-in strategies can't inspect the
 * error, so `custom` + this function is how each kind of failure gets its own wait.
 * Must be passed as `WorkerOptions.settings.backoffStrategy`.
 */
export const backoffStrategy: BackoffStrategy = (attemptsMade, _type, err) => {
  const retries = Math.max(0, attemptsMade - 1);
  if (err instanceof GeminiRateLimitError) {
    const delay = err.retryDelayMs ?? RATE_LIMIT_BASE_DELAY_MS * 2 ** retries;
    return Math.min(withJitter(Math.max(delay, RETRY_BASE_DELAY_MS)), RATE_LIMIT_MAX_DELAY_MS);
  }
  if (err instanceof GeminiUnavailableError) {
    return withJitter(UNAVAILABLE_BASE_DELAY_MS * 4 ** retries);
  }
  return RETRY_BASE_DELAY_MS * 2 ** retries;
};

/** Job-level marker that routes retry delays through `backoffStrategy`. */
const CUSTOM_BACKOFF: BackoffOptions = { type: 'custom' };

/**
 * Defaults applied to every job on the primary queue.
 * 3 attempts = 1 initial run + 2 retries. `backoffStrategy` sets the waits.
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
 * Limit how long a web request waits for the queue. BullMQ waits for a connection
 * for as long as ioredis keeps trying, which is forever.
 */
const QUEUE_TIMEOUT_MS = 5_000;

async function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('the queue timed out')), QUEUE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Most jobs that may wait for a worker slot. A Gemini call can hold one of the 4
 * slots for 2 minutes, so 40 jobs are up to 20 minutes of waiting: well within the
 * hour that a user's key is kept.
 */
export const MAX_WAITING_JOBS = 40;

/** Whether to turn new uploads away. Throws when the queue can't be reached. */
export async function isQueueFull(): Promise<boolean> {
  return (await withTimeout(getDocQueue().getWaitingCount())) >= MAX_WAITING_JOBS;
}

/**
 * Convenience enqueue helper. The BullMQ jobId is derived from the `jobs` row
 * PK, so enqueueing the same job twice is a no-op.
 *
 * The payload is validated before the queue is even touched. Unknown properties
 * are stripped, so nothing but the schema's fields can reach Redis.
 *
 * After a timeout the job may still reach the queue. The worker then finds its row
 * marked as failed and skips it.
 *
 * NOTE: the prefix uses a hyphen, not a colon — colons are reserved Redis key
 * delimiters and BullMQ rejects custom jobIds containing them (HTTP 503).
 */
export async function enqueueExtraction(data: ExtractJobData): Promise<void> {
  const valid = extractJobDataSchema.parse(data);
  await withTimeout(
    getDocQueue().add(JOB_NAMES.extract, valid, { jobId: `ingestio-${valid.jobId}` }),
  );
}
