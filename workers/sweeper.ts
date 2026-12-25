/**
 * IngestIO — clean-up sweep.
 *
 * A job normally ends in the worker, which marks the row and deletes the PDF. An
 * outage or a killed process can prevent either one, and BullMQ won't retry a job it
 * has already recorded as finished. The sweep repairs both from the database alone.
 *
 * It runs only while the worker is awake. Running it twice at once does no harm.
 */

import { STORAGE_BUCKET, deleteJobFiles } from '@ingestio/lib/job-files';
import { sanitizeMessage } from '@ingestio/lib/sanitize';
import { UNFINISHED_STATUSES } from '@ingestio/shared';
import type { SupabaseClient } from '@supabase/supabase-js';

export const SWEEP_INTERVAL_MS = 10 * 60_000;
/**
 * A job without an update for this long can't finish any more: the user's key
 * expired an hour after the upload (`BYOK_TTL_SECONDS`).
 */
export const STRANDED_AFTER_MS = 2 * 60 * 60_000;
const BATCH_SIZE = 100;
const STRANDED_MESSAGE = 'The job did not finish in time. Please upload the document again.';

const log = (msg: unknown) => console.log(sanitizeMessage(msg));
const logError = (msg: unknown) => console.error(sanitizeMessage(msg));

/** Sweep once. Never throws: the next run tries again. */
export async function sweepJobs(supabase: SupabaseClient): Promise<void> {
  try {
    await failStrandedJobs(supabase);
  } catch (err) {
    logError(`[sweep] could not fail stranded jobs: ${sanitizeMessage(err)}`);
  }
  try {
    await deleteLeftoverFiles(supabase);
  } catch (err) {
    logError(`[sweep] could not delete leftover PDFs: ${sanitizeMessage(err)}`);
  }
}

async function failStrandedJobs(supabase: SupabaseClient): Promise<void> {
  const { error } = await supabase
    .from('jobs')
    .update({ status: 'failed', error: STRANDED_MESSAGE })
    .in('status', UNFINISHED_STATUSES)
    .lt('updated_at', new Date(Date.now() - STRANDED_AFTER_MS).toISOString());
  if (error) throw new Error(error.message);
}

async function deleteLeftoverFiles(supabase: SupabaseClient): Promise<void> {
  for (;;) {
    const { data, error } = await supabase
      .from('jobs')
      .select('id, payload_url')
      .in('status', ['completed', 'failed'])
      .is('file_deleted_at', null)
      .order('created_at', { ascending: true })
      .limit(BATCH_SIZE);
    if (error) throw new Error(error.message);
    if (data.length === 0) return;

    // Throws unless every row is marked, so the loop always makes progress.
    await deleteJobFiles(
      supabase,
      STORAGE_BUCKET,
      data.map((row) => ({ jobId: row.id, storagePath: row.payload_url })),
    );
    log(`[sweep] deleted the PDFs of ${data.length} finished job(s)`);
    if (data.length < BATCH_SIZE) return;
  }
}

/** Sweep now and then every 10 minutes. Returns a function that stops it. */
export function startSweeper(supabase: SupabaseClient): () => void {
  void sweepJobs(supabase);
  const timer = setInterval(() => void sweepJobs(supabase), SWEEP_INTERVAL_MS);
  return () => clearInterval(timer);
}
