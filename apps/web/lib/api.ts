import { GEMINI_KEY_HEADER } from '@ingestio/shared';
import type { JobListResponse, JobStatusResponse, UploadJobResponse } from '@ingestio/shared';

/** The API answered, but not with success. `message` is safe to show. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Rejects with an `ApiError`, or with fetch's own error if there was no answer. */
async function request<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(path, { ...init, headers });
  if (response.ok) return (await response.json()) as T;

  // A proxy in front of the API may answer with HTML instead of `{ error }`.
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  throw new ApiError(
    response.status,
    typeof body?.error === 'string' ? body.error : `Request failed (HTTP ${response.status}).`,
  );
}

/** The key travels in a header only: never in the URL or the form body. */
export function uploadPdf(
  token: string,
  geminiKey: string,
  file: File,
): Promise<UploadJobResponse> {
  const body = new FormData();
  body.append('file', file);
  return request('/api/jobs/upload', token, {
    method: 'POST',
    headers: { [GEMINI_KEY_HEADER]: geminiKey },
    body,
  });
}

export function fetchJob(
  token: string,
  jobId: string,
  signal: AbortSignal,
): Promise<JobStatusResponse> {
  return request(`/api/jobs/${encodeURIComponent(jobId)}`, token, { signal });
}

export function fetchJobs(token: string, signal: AbortSignal): Promise<JobListResponse> {
  return request('/api/jobs', token, { signal });
}
