import { useCallback, useEffect, useState } from 'react';
import type { JobStatusResponse } from '@ingestio/shared';
import { ApiError, fetchJobs } from '../lib/api';

export interface JobHistoryState {
  /** Null until the first successful load. */
  jobs: JobStatusResponse[] | null;
  hasError: boolean;
  retry: () => void;
}

/** The user's recent jobs, fetched again whenever `revision` changes. */
export function useJobHistory(
  token: string,
  revision: string,
  rejectToken: (token: string) => void,
): JobHistoryState {
  const [jobs, setJobs] = useState<JobStatusResponse[] | null>(null);
  const [hasError, setHasError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetchJobs(token, controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return;
        setJobs(list.jobs);
        setHasError(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 401) rejectToken(token);
        else setHasError(true);
      });
    return () => controller.abort();
  }, [token, revision, attempt, rejectToken]);

  const retry = useCallback(() => {
    setHasError(false);
    setAttempt((previous) => previous + 1);
  }, []);

  return { jobs, hasError, retry };
}
