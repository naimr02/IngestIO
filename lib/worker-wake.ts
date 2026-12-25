/**
 * IngestIO — waking the worker.
 *
 * Render's free tier stops the worker after 15 idle minutes, and only an HTTP
 * request starts it again. Each upload sends one. A status poll sends another when
 * its job has stopped moving, in case the first was lost or the worker was stopped
 * since.
 *
 * Render answers 429 (`x-render-routing: hibernate-rate-limited`) when it is asked
 * too often. So the pings from polls share one cooldown, kept in Redis because it
 * has to hold across users and server instances. Nothing here throws or retries.
 */

import { getWebRedis } from '@ingestio/lib/queue/docQueue';
import { sanitizeMessage } from '@ingestio/lib/sanitize';
import { UNFINISHED_STATUSES } from '@ingestio/shared';
import type { JobRow } from '@ingestio/shared';

/** A cold start takes about a minute, but the request has done its work long before. */
const WAKE_TIMEOUT_MS = 10_000;
/** How long a job must go without an update before a poll may wake the worker. */
export const STALE_AFTER_MS = 60_000;
export const WAKE_COOLDOWN_SECONDS = 2 * 60;
/** Cooldown after a 429, to stay clear of Render's limit. */
export const RATE_LIMITED_COOLDOWN_SECONDS = 10 * 60;
export const WAKE_COOLDOWN_KEY = 'ingestio:worker-wake';

/** How often one server instance looks at the shared cooldown, to save commands. */
const COOLDOWN_CHECK_INTERVAL_MS = 30_000;
let nextCooldownCheck = 0;

/** Wake the worker for a new job. Also starts the cooldown for polls. */
export async function wakeWorkerForUpload(): Promise<void> {
  const url = process.env.WORKER_WAKE_URL;
  if (!url) return;
  await startCooldown();
  await ping(url);
}

/** Whether a job should have moved on by now. */
export function isStale(job: Pick<JobRow, 'status' | 'updated_at'>): boolean {
  return (
    UNFINISHED_STATUSES.some((status) => status === job.status) &&
    Date.now() - Date.parse(job.updated_at) >= STALE_AFTER_MS
  );
}

/** Wake the worker for a stale job, unless it was woken recently. */
export async function wakeWorkerForStaleJob(): Promise<void> {
  const url = process.env.WORKER_WAKE_URL;
  if (!url || Date.now() < nextCooldownCheck) return;
  nextCooldownCheck = Date.now() + COOLDOWN_CHECK_INTERVAL_MS;
  if (await startCooldown()) await ping(url);
}

/** Returns whether the cooldown was over. False too when Redis can't say. */
async function startCooldown(): Promise<boolean> {
  try {
    const reply = await getWebRedis().set(
      WAKE_COOLDOWN_KEY,
      '1',
      'EX',
      WAKE_COOLDOWN_SECONDS,
      'NX',
    );
    return reply === 'OK';
  } catch (err) {
    console.warn(`[wake] could not read the cooldown: ${sanitizeMessage(err)}`);
    return false;
  }
}

async function ping(url: string): Promise<void> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(WAKE_TIMEOUT_MS) });
    if (response.ok) return;
    const routing = response.headers.get('x-render-routing') ?? 'none';
    console.warn(
      `[wake] worker wake-up answered ${response.status} (x-render-routing: ${sanitizeMessage(routing)})`,
    );
    if (response.status === 429) {
      await getWebRedis().set(WAKE_COOLDOWN_KEY, '1', 'EX', RATE_LIMITED_COOLDOWN_SECONDS);
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') return;
    console.warn(`[wake] worker wake-up failed: ${sanitizeMessage(err)}`);
  }
}
