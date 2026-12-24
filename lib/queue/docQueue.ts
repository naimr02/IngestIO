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
 *   After the final attempt the worker's `failed` listener marks the `jobs` row
 *   as `failed`.
 *
 * The queue runs on Upstash Redis; the free tier (256 MB) is why completed/failed
 * job history is capped via `removeOnComplete` / `removeOnFail`.
 */

import { Queue, type BackoffStrategy, type BackoffOptions, type JobsOptions } from 'bullmq';
import IORedis from 'ioredis';
import { isRateLimited } from '@ingestio/lib/gemini/client';
import { validateExtractJobData } from '@ingestio/shared';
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
 * ioredis connection for Upstash Redis.
 *
 * BullMQ requires `maxRetriesPerRequest: null` (it owns its own retry logic) —
 * without it BullMQ throws "connection is not ready". The `rediss://` scheme
 * enables TLS; pass `tls: {}` here instead if you only have a `redis://` URL.
 *
 * Each Queue/Worker must get its own connection (BullMQ uses blocking commands),
 * so call this per instance rather than sharing a singleton.
 */
export function createRedisConnection(enableOfflineQueue = false, url?: string): IORedis {
  const redisUrl = url ?? process.env.UPSTASH_REDIS_URL;
  if (!redisUrl) {
    throw new Error('UPSTASH_REDIS_URL is not set — see .env.example');
  }
  return new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
    enableOfflineQueue,
  });
}

// A Queue holds a connection — keep it as a module-level singleton.

let docQueue: Queue<ExtractJobData> | undefined;

/** Primary extraction queue (web app enqueues, worker consumes). */
export function getDocQueue(): Queue<ExtractJobData> {
  if (!docQueue) {
    docQueue = new Queue<ExtractJobData>(QUEUES.docs, {
      connection: createRedisConnection(),
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    });
  }
  return docQueue;
}

/**
 * Convenience enqueue helper. The BullMQ jobId is derived from the `jobs` row
 * PK, so re-submitting the same document is idempotent (BullMQ ignores a jobId
 * that already exists) and the worker can look the row up deterministically.
 *
 * The payload is validated before the queue is even touched, so a malformed
 * payload fails fast instead of reaching a worker.
 *
 * NOTE: the prefix uses a hyphen, not a colon — colons are reserved Redis key
 * delimiters and BullMQ rejects custom jobIds containing them (HTTP 503).
 */
export async function enqueueExtraction(data: ExtractJobData): Promise<void> {
  const valid = validateExtractJobData(data);
  await getDocQueue().add(JOB_NAMES.extract, valid, {
    jobId: `ingestio-${valid.jobId}`,
  });
}
