/**
 * IngestIO — extraction worker (`ingestio.docs`).
 *
 * Lifecycle for one job:
 *   processing (0%) → download the PDF via a fresh signed URL → 25%
 *   → decrypt the user's Gemini key → Gemini extraction → 50%
 *   → persist result_json (100%) → delete the PDF and the key.
 *
 * Failures re-throw so BullMQ applies `backoffStrategy` (lib/queue/docQueue.ts).
 * Once a job has finally failed, `handleFailedJob` marks the row and cleans up.
 * What an outage prevents here, the sweep (workers/sweeper.ts) does later.
 */

import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type IORedis from 'ioredis';
import { deleteApiKey, loadApiKey } from '@ingestio/lib/byok';
import { JobError, PermanentJobError, getUserMessage } from '@ingestio/lib/errors';
import { deleteJobFiles } from '@ingestio/lib/job-files';
import { QUEUES, backoffStrategy, createRedisConnection } from '@ingestio/lib/queue/docQueue';
import { getSupabaseAdmin } from '@ingestio/lib/supabase/admin';
import { redactError, sanitizeMessage } from '@ingestio/lib/sanitize';
import { GeminiExtractionProvider } from '@ingestio/lib/extraction/gemini-provider';
import type { ExtractionProvider } from '@ingestio/lib/extraction/provider';
import { MAX_UPLOAD_BYTES, extractJobDataSchema, jobIdSchema } from '@ingestio/shared';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type { ExtractJobData, JobStatus } from '@ingestio/shared';

/**
 * Seconds an idle worker blocks waiting for a job. New jobs wake it at once, so
 * this only sets how often it re-polls. BullMQ's default of 5 burns through
 * Upstash's free command allowance.
 */
const DRAIN_DELAY_SECONDS = 30;

/** Tries and base delay for the write that ends a job. */
const FINAL_WRITE_TRIES = 3;
const FINAL_WRITE_DELAY_MS = 1_000;

// Route stdout through the sanitizer so tokens/keys never reach log drains.
const log = (msg: unknown) => console.log(sanitizeMessage(msg));
const warn = (msg: unknown) => console.warn(sanitizeMessage(msg));
const logError = (msg: unknown) => console.error(sanitizeMessage(msg));

export interface DocWorkerDeps {
  supabase: SupabaseClient;
  redis: IORedis;
  provider: ExtractionProvider;
}

export interface DocWorkerOptions extends Partial<DocWorkerDeps> {
  concurrency?: number;
}

export interface DocWorker {
  worker: Worker<ExtractJobData>;
  /** Finish active jobs and their failure handling, then disconnect. */
  close(): Promise<void>;
}

/** Start the extraction worker. Pass dependencies to override them in tests. */
export function createDocWorker(options: DocWorkerOptions = {}): DocWorker {
  const deps: DocWorkerDeps = {
    supabase: options.supabase ?? getSupabaseAdmin(),
    redis: options.redis ?? createRedisConnection(),
    provider: options.provider ?? new GeminiExtractionProvider(),
  };

  const worker = new Worker<ExtractJobData>(QUEUES.docs, (job) => processDocJob(job, deps), {
    // BullMQ duplicates this connection for its blocking calls.
    connection: deps.redis,
    concurrency: options.concurrency ?? 4,
    drainDelay: DRAIN_DELAY_SECONDS,
    settings: { backoffStrategy },
  });

  // BullMQ doesn't await listeners, so track them for shutdown. An uncaught
  // rejection in one would kill the process.
  const failureHandlers = new Set<Promise<void>>();
  worker.on('failed', (job, error) => {
    const handler = handleFailedJob(job, error, deps)
      .catch((err: unknown) => logError(`[doc.extract] failure handler: ${sanitizeMessage(err)}`))
      .finally(() => failureHandlers.delete(handler));
    failureHandlers.add(handler);
  });
  worker.on('error', (err) => logError(`doc worker error: ${err.message}`));

  return {
    worker,
    async close() {
      await worker.close();
      await Promise.all(failureHandlers);
      // BullMQ leaves connections it was given open.
      await deps.redis.quit().catch(() => deps.redis.disconnect());
    },
  };
}

/** Core processor: download → extract → persist → clean up. */
export async function processDocJob(
  job: Job<ExtractJobData>,
  deps: DocWorkerDeps,
): Promise<{ ok: true }> {
  const { supabase, redis, provider } = deps;

  // A corrupt payload will never succeed — fail immediately, skip retries.
  const parsed = extractJobDataSchema.safeParse(job.data);
  if (!parsed.success) {
    const paths = parsed.error.issues.map((issue) => issue.path.join('.') || '(root)');
    throw new PermanentJobError(`invalid job payload at: ${paths.join(', ')}`);
  }
  const data = parsed.data;
  const { jobId, bucket, storagePath, mimeType } = data;

  // BullMQ can deliver a job twice (a stalled worker, or a lost acknowledgement).
  // Don't spend the user's quota on a job that already finished.
  const status = await getJobStatus(supabase, jobId);
  if (status === 'completed' || status === 'failed') {
    log(`[doc.extract] job ${jobId} is already ${status}, skipping`);
    await cleanUp(data, deps);
    return { ok: true };
  }

  await reportProgress(job, supabase, jobId, 0, { status: 'processing' });

  const pdf = await downloadPdf(supabase, bucket, storagePath);
  await reportProgress(job, supabase, jobId, 25);

  const apiKey = await loadApiKey(redis, jobId);
  let result;
  try {
    result = await provider.extract({ pdf, apiKey, mimeType });
  } catch (err) {
    // BullMQ persists this error in Redis, so the key must be gone from it.
    const error = redactError(err, [apiKey]);
    if (error instanceof JobError && job.attemptsMade + 1 >= error.maxAttempts) {
      throw new PermanentJobError(error.message, error.userMessage);
    }
    throw error;
  }
  await reportProgress(job, supabase, jobId, 50);

  // The one write that must not fail quietly: without it the result is lost
  // while BullMQ reports success. Throwing makes BullMQ retry the whole job, which
  // spends the user's quota again, so retry the write itself first.
  const error = await writeWithRetries(`failed to save the result of job ${jobId}`, () =>
    supabase
      .from('jobs')
      .update({ status: 'completed', progress: 100, result_json: result, error: null })
      .eq('id', jobId),
  );
  if (error) {
    const message = `failed to save the result of job ${jobId}: ${error.message}`;
    throw isDataError(error)
      ? new PermanentJobError(message, 'The extracted result could not be saved.')
      : new Error(message);
  }

  await cleanUp(data, deps);
  log(`[doc.extract] job ${jobId} completed`);
  return { ok: true };
}

/**
 * BullMQ emits `failed` after every failed attempt. Act on the last one only:
 * mark the row as failed, then delete the PDF and the key.
 */
export async function handleFailedJob(
  job: Job<ExtractJobData> | undefined,
  error: Error,
  deps: DocWorkerDeps,
): Promise<void> {
  if (!job) {
    logError(`[doc.extract] a job that no longer exists failed: ${error.message}`);
    return;
  }

  const maxAttempts = job.opts.attempts ?? 1;
  // BullMQ compares the name too, for errors from another copy of the package.
  const isPermanent = error instanceof UnrecoverableError || error.name === 'UnrecoverableError';
  if (!isPermanent && job.attemptsMade < maxAttempts) {
    warn(
      `[doc.extract] attempt ${job.attemptsMade}/${maxAttempts} of ${job.id} failed, will retry: ${error.message}`,
    );
    return;
  }
  logError(
    `[doc.extract] ${job.id} failed after ${job.attemptsMade} attempt(s): ${error.message}`,
  );

  // Even a corrupt payload may still name its row.
  const jobId = jobIdSchema.safeParse(job.data?.jobId);
  if (jobId.success) await markFailed(deps.supabase, jobId.data, getUserMessage(error));

  const data = extractJobDataSchema.safeParse(job.data);
  if (data.success) await cleanUp(data.data, deps);
}

/** Without this write the page keeps polling until the sweep finds the job. */
async function markFailed(
  supabase: SupabaseClient,
  jobId: string,
  userMessage: string,
): Promise<void> {
  const error = await writeWithRetries(`could not mark job ${jobId} as failed`, () =>
    supabase
      .from('jobs')
      .update({ status: 'failed', error: userMessage })
      .eq('id', jobId)
      .neq('status', 'completed'),
  );
  if (error) logError(`[doc.extract] could not mark job ${jobId} as failed: ${error.message}`);
}

/** Postgres rejected the values themselves (SQLSTATE class 22), so no retry can help. */
const isDataError = (error: PostgrestError) => error.code?.startsWith('22') ?? false;

/** Try a write up to 3 times. Returns the last error, or null once it worked. */
async function writeWithRetries(
  failure: string,
  write: () => PromiseLike<{ error: PostgrestError | null }>,
): Promise<PostgrestError | null> {
  for (let attempt = 1; ; attempt++) {
    const { error } = await write();
    if (!error || attempt === FINAL_WRITE_TRIES || isDataError(error)) return error;
    warn(`[doc.extract] ${failure}, trying again: ${error.message}`);
    await new Promise((resolve) => setTimeout(resolve, FINAL_WRITE_DELAY_MS * attempt));
  }
}

/** Delete the user's PDF and key. The job is over either way, so never throws. */
async function cleanUp(data: ExtractJobData, { supabase, redis }: DocWorkerDeps): Promise<void> {
  const { jobId, bucket, storagePath } = data;
  await Promise.all([
    deleteJobFiles(supabase, bucket, [{ jobId, storagePath }]).catch((err: unknown) =>
      warn(
        `[doc.extract] could not delete the PDF of job ${jobId}, the sweep will: ${sanitizeMessage(err)}`,
      ),
    ),
    deleteApiKey(redis, jobId).catch((err: unknown) =>
      warn(
        `[doc.extract] could not delete the key of job ${jobId}, it will expire: ${sanitizeMessage(err)}`,
      ),
    ),
  ]);
}

async function getJobStatus(supabase: SupabaseClient, jobId: string): Promise<JobStatus> {
  const { data, error } = await supabase
    .from('jobs')
    .select('status')
    .eq('id', jobId)
    .maybeSingle();
  if (error) throw new Error(`failed to read job ${jobId}: ${error.message}`);
  if (!data) throw new PermanentJobError(`job ${jobId} has no row`);
  return data.status;
}

/** Download the PDF using a short-lived signed URL generated on demand. */
async function downloadPdf(
  supabase: SupabaseClient,
  bucket: string,
  storagePath: string,
): Promise<Buffer> {
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(storagePath, 60);
  if (error || !data) {
    throw new Error(
      `failed to create signed URL for ${bucket}/${storagePath}: ${error?.message ?? 'unknown error'}`,
    );
  }

  const res = await fetch(data.signedUrl, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) {
    throw new Error(`PDF download from ${bucket}/${storagePath} returned ${res.status}`);
  }

  const pdf = Buffer.from(await res.arrayBuffer());
  if (pdf.byteLength === 0 || pdf.byteLength > MAX_UPLOAD_BYTES) {
    throw new PermanentJobError(
      `PDF at ${bucket}/${storagePath} has an invalid size: ${pdf.byteLength} bytes`,
    );
  }
  return pdf;
}

/**
 * Progress lives in two places: Postgres (jobs row) and Redis (BullMQ job). It is
 * informational, so a failed write is logged and the job carries on.
 */
async function reportProgress(
  job: Job<ExtractJobData>,
  supabase: SupabaseClient,
  jobId: string,
  progress: number,
  patch: { status?: JobStatus } = {},
): Promise<void> {
  const { error } = await supabase.from('jobs').update({ progress, ...patch }).eq('id', jobId);
  if (error) warn(`[doc.extract] failed to update job ${jobId}: ${error.message}`);
  await job
    .updateProgress(progress)
    .catch((err: unknown) =>
      warn(`[doc.extract] failed to report progress of job ${jobId}: ${sanitizeMessage(err)}`),
    );
}
