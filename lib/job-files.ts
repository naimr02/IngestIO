import type { SupabaseClient } from '@supabase/supabase-js';

/** Must be the same on web and worker: the sweep has only this to find the files by. */
export const STORAGE_BUCKET = process.env.SUPABASE_STORAGE_BUCKET || 'documents';

export interface JobFile {
  jobId: string;
  storagePath: string;
}

/**
 * Delete the PDFs of finished jobs and record it in `file_deleted_at`. Deleting a
 * file that is already gone succeeds. Throws on failure: the row then stays
 * unmarked, and the worker's sweep tries again.
 */
export async function deleteJobFiles(
  supabase: SupabaseClient,
  bucket: string,
  files: readonly JobFile[],
): Promise<void> {
  const { error: removeError } = await supabase.storage
    .from(bucket)
    .remove(files.map((file) => file.storagePath));
  if (removeError) throw removeError;

  const { error: updateError } = await supabase
    .from('jobs')
    .update({ file_deleted_at: new Date().toISOString() })
    .in(
      'id',
      files.map((file) => file.jobId),
    );
  if (updateError) throw new Error(`deleted, but not recorded: ${updateError.message}`);
}
