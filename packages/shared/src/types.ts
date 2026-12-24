/**
 * Shared domain and API types for IngestIO. Types with a runtime schema (queue
 * payload, extraction result) live in `schemas.ts`.
 */

export const JOB_STATUSES = ['pending', 'processing', 'completed', 'failed'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Row shape of `public.jobs`. */
export interface JobRow {
  id: string;
  user_id: string;
  /** Object path of the uploaded document inside the storage bucket. */
  payload_url: string;
  status: JobStatus;
  /** Worker-reported progress, 0–100. */
  progress: number;
  /** Normalized extraction output. */
  result_json: Record<string, unknown> | null;
  /** User-safe failure message; the detail is only in the worker log. */
  error: string | null;
  created_at: string;
  updated_at: string;
}

/** Response of `POST /api/jobs/upload` (HTTP 202). */
export interface UploadJobResponse {
  job_id: string;
  status: JobStatus;
}

/** Response of `GET /api/jobs/[id]`. */
export interface JobStatusResponse {
  job_id: string;
  status: JobStatus;
  progress: number;
  result: Record<string, unknown> | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

/** Response of `GET /api/jobs`: the caller's most recent jobs, newest first. */
export interface JobListResponse {
  jobs: JobStatusResponse[];
}
