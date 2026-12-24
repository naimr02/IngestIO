import type { JobStatusResponse } from '@ingestio/shared';
import { useJobHistory } from '../hooks/useJobHistory';
import { formatTime, shortJobId } from '../lib/jobs';
import { ErrorMessage } from './ErrorMessage';
import { StatusBadge } from './StatusBadge';

interface JobHistoryProps {
  token: string;
  /** Changes when the list may be out of date. */
  revision: string;
  rejectToken: (token: string) => void;
  onView: (job: JobStatusResponse) => void;
}

export function JobHistory({ token, revision, rejectToken, onView }: JobHistoryProps) {
  const { jobs, hasError, retry } = useJobHistory(token, revision, rejectToken);

  return (
    <section
      aria-labelledby="history-heading"
      className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5"
    >
      <h2 id="history-heading" className="mb-3 text-sm font-medium text-slate-300">
        Recent extractions
      </h2>

      {hasError && (
        <ErrorMessage>
          Could not load your recent jobs.{' '}
          <button type="button" onClick={retry} className="font-medium underline">
            Try again
          </button>
        </ErrorMessage>
      )}
      {!jobs && !hasError && <p className="text-sm text-slate-400">Loading your recent jobs…</p>}
      {jobs?.length === 0 && (
        <p className="text-sm text-slate-400">
          No extractions yet. Upload a PDF and it will show up here.
        </p>
      )}

      {jobs && jobs.length > 0 && (
        <ul className="divide-y divide-slate-800">
          {jobs.map((job) => (
            <li
              key={job.job_id}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm text-slate-400"
            >
              <span className="font-mono text-slate-300">{shortJobId(job.job_id)}</span>
              <StatusBadge status={job.status} />
              <span className="text-xs">{formatTime(job.created_at)}</span>
              <button
                type="button"
                onClick={() => onView(job)}
                aria-label={`View job ${shortJobId(job.job_id)}`}
                className="ml-auto text-xs text-cyan-400 hover:underline"
              >
                View
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
