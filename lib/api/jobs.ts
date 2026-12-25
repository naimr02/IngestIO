import type { JobRow, JobStatusResponse } from '@ingestio/shared';

/** Columns the API exposes, and nothing more. */
export const JOB_COLUMNS = 'id, status, progress, result_json, error, created_at, updated_at';

export function toJobStatusResponse(
  row: Omit<JobRow, 'user_id' | 'payload_url' | 'file_deleted_at'>,
): JobStatusResponse {
  return {
    job_id: row.id,
    status: row.status,
    progress: row.progress,
    result: row.result_json,
    error: row.error,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
