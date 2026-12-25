/**
 * IngestIO — worker bootstrap.
 *
 * Boots the `ingestio.docs` extraction worker (see workers/docWorker.ts), the
 * clean-up sweep (workers/sweeper.ts) and a small health-check server, which the web
 * app also calls to wake the worker on Render's free tier.
 *
 * Run: npm run dev:worker (tsx) | npm run build && npm start (tsup → node)
 */

import 'dotenv/config';

import http from 'node:http';

import { assertByokConfigured } from '@ingestio/lib/byok';
import { QUEUES } from '@ingestio/lib/queue/docQueue';
import { sanitizeMessage } from '@ingestio/lib/sanitize';
import { getSupabaseAdmin } from '@ingestio/lib/supabase/admin';
import { createDocWorker } from '@ingestio/workers/docWorker';
import { startSweeper } from '@ingestio/workers/sweeper';

const CONCURRENCY = Number(process.env.WORKER_CONCURRENCY ?? 4);

// All stdout goes through the sanitizer — error messages can embed URLs,
// Redis connection strings, or tokens that must never reach log drains.
const log = (msg: unknown) => console.log(sanitizeMessage(msg));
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

async function main(): Promise<void> {
  assertByokConfigured();

  const healthServer = startHealthServer();
  const docWorker = createDocWorker({ concurrency: CONCURRENCY });
  const stopSweeper = startSweeper(getSupabaseAdmin());

  log(`IngestIO worker listening on: ${QUEUES.docs} (concurrency ${CONCURRENCY})`);

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log('Shutting down…');
    stopSweeper();
    let exitCode = 0;
    try {
      // Worker first: the host must keep seeing a healthy service while active
      // jobs finish.
      await docWorker.close();
    } catch (err) {
      logError(`Shutdown error: ${sanitizeMessage(err)}`);
      exitCode = 1;
    }
    healthServer.close();
    process.exit(exitCode);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  logError(`Fatal worker error: ${sanitizeMessage(err)}`);
  process.exit(1);
});
