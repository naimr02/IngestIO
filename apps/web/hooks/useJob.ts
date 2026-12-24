import { useCallback, useEffect, useState } from 'react';
import type { JobStatusResponse } from '@ingestio/shared';
import { ApiError, fetchJob, uploadPdf } from '../lib/api';
import { isFinished } from '../lib/jobs';

const POLL_INTERVAL_MS = 2000;
/** Holds a job ID, nothing else. The Gemini key must never be stored. */
const ACTIVE_JOB_STORAGE_KEY = 'active_job_id';

export interface JobState {
  /** The job on screen. */
  job: JobStatusResponse | null;
  /** A job from before a reload is known by ID only and is being fetched. */
  isResuming: boolean;
  isUploading: boolean;
  error: string | null;
  /** Resolves to whether the upload was accepted. */
  upload: (file: File, geminiKey: string) => Promise<boolean>;
  /** Show a job from the history, and follow it if it is still running. */
  view: (job: JobStatusResponse) => void;
  reset: () => void;
}

/** Uploads a document and follows its job until it finishes. */
export function useJob(token: string | null, rejectToken: (token: string) => void): JobState {
  const [job, setJob] = useState<JobStatusResponse | null>(null);
  // Reading localStorage here can't cause a hydration mismatch: nothing derived
  // from this renders until there is a token, which arrives after hydration.
  const [followedId, setFollowedId] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : window.localStorage.getItem(ACTIVE_JOB_STORAGE_KEY),
  );
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const follow = useCallback((jobId: string | null) => {
    if (jobId) window.localStorage.setItem(ACTIVE_JOB_STORAGE_KEY, jobId);
    else window.localStorage.removeItem(ACTIVE_JOB_STORAGE_KEY);
    setFollowedId(jobId);
  }, []);

  useEffect(() => {
    if (!followedId || !token) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    // Each poll schedules the next one, so a slow response never overlaps another.
    const poll = async () => {
      try {
        const next = await fetchJob(token, followedId, controller.signal);
        if (controller.signal.aborted) return;
        setJob(next);
        setError(null);
        if (isFinished(next.status)) {
          follow(null);
          return;
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const status = err instanceof ApiError ? err.status : null;
        if (status === 401) {
          rejectToken(token); // polling resumes with the next token
          return;
        }
        if (status !== null && status < 500 && status !== 429) {
          setError(
            status === 404
              ? 'Job not found. It may belong to an earlier guest session.'
              : `Could not check the job: ${(err as ApiError).message}`,
          );
          setJob(null);
          follow(null);
          return;
        }
        setError('Could not check the job status. Retrying…');
      }
      timer = setTimeout(poll, POLL_INTERVAL_MS);
    };
    void poll();

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [followedId, token, follow, rejectToken]);

  const upload = async (file: File, geminiKey: string): Promise<boolean> => {
    if (!token) return false;
    setIsUploading(true);
    setError(null);
    try {
      const { job_id, status } = await uploadPdf(token, geminiKey, file);
      const now = new Date().toISOString();
      setJob({
        job_id,
        status,
        progress: 0,
        result: null,
        error: null,
        created_at: now,
        updated_at: now,
      });
      follow(job_id);
      return true;
    } catch (err) {
      if (!(err instanceof ApiError)) {
        setError('Network error: could not reach the server. Please try again.');
      } else if (err.status === 401) {
        rejectToken(token);
      } else {
        setError(err.message);
      }
      return false;
    } finally {
      setIsUploading(false);
    }
  };

  const view = (next: JobStatusResponse) => {
    setError(null);
    setJob(next);
    follow(isFinished(next.status) ? null : next.job_id);
  };

  const reset = () => {
    setError(null);
    setJob(null);
    follow(null);
  };

  return {
    job,
    isResuming: token !== null && followedId !== null && job === null,
    isUploading,
    error,
    upload,
    view,
    reset,
  };
}
