/**
 * IngestIO — worker bootstrap.
 *
 * Boots the `ingestio.docs` extraction worker (see workers/docWorker.ts) and a
 * small health-check server. The `failed` listener marks a job failed in
 * Postgres once its attempts are exhausted.
 *
 * Run: npm run dev:worker (tsx) | npm run build && npm start (tsup → node)
 */

import 'dotenv/config';

import http from 'node:http';

import type { Job } from 'bullmq';
import { QUEUES } from '@ingestio/lib/queue/docQueue';
import { getSupabaseAdmin } from '@ingestio/lib/supabase/admin';
import { sanitizeMessage } from '@ingestio/lib/sanitize';
import { createDocWorker } from '@ingestio/workers/docWorker';
import type { ExtractJobData } from '@ingestio/shared';

const supabase = getSupabaseAdmin();

const CONCURRENCY = Number(process.env.WORKER_CONCURRENCY ?? 4);

// All stdout goes through the sanitizer — error messages can embed URLs,
// Redis connection strings, or tokens that must never reach log drains.
const log = (msg: unknown) => console.log(sanitizeMessage(msg));
const warn = (msg: unknown) => console.warn(sanitizeMessage(msg));
const logError = (msg: unknown) => console.error(sanitizeMessage(msg));

/**
 * Lightweight HTTP server so Render's health checks find an open port.
 * Render expects the service to bind to PORT (default 10000) and will
 * otherwise report "No open ports detected".
 */
function startHealthServer(): http.Server {
  const port = Number(process.env.PORT ?? 10000);
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('IngestIO Worker Running\n');
  });
  server.listen(port, () => {
    log(`Health check server listening on port ${port}`);
  });
  return server;
}

/**
 * BullMQ emits `failed` after EVERY failed attempt, so only update the `jobs`
 * row when the last attempt is exhausted.
 */
async function handleFailed(job: Job<ExtractJobData> | undefined, error: Error): Promise<void> {
  if (!job) return;

  const maxAttempts = job.opts.attempts ?? 1;
  // Unrecoverable errors (e.g. corrupt payloads) fail the job immediately,
  // even though attemptsMade is below the limit — treat them as final.
  const isFinalAttempt =
    error.name === 'UnrecoverableError' || job.attemptsMade >= maxAttempts;

  if (!isFinalAttempt) {
    warn(
      `[${job.name}] attempt ${job.attemptsMade}/${maxAttempts} failed, retrying with backoff: ${error.message}`,
    );
    return;
  }

  await supabase
    .from('jobs')
    .update({ status: 'failed', error: error.message })
    .eq('id', job.data.jobId);

  logError(`[${job.name}] failed after ${job.attemptsMade} attempt(s): ${error.message}`);
}

async function main(): Promise<void> {
  const healthServer = startHealthServer();

  const docWorker = createDocWorker(supabase, { concurrency: CONCURRENCY });

  docWorker.on('failed', handleFailed);
  docWorker.on('completed', (job) => log(`[${job.name}] completed (${job.id})`));
  docWorker.on('error', (err) => logError(`doc worker error: ${err.message}`));

  log(`IngestIO worker listening on: ${QUEUES.docs} (concurrency ${CONCURRENCY})`);

  const shutdown = async (): Promise<void> => {
    log('Shutting down…');
    await new Promise<void>((resolve) => healthServer.close(() => resolve()));
    await docWorker.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  logError(`Fatal worker error: ${sanitizeMessage(err)}`);
  process.exit(1);
});
