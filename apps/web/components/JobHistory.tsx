import type { JobStatusResponse } from '@ingestio/shared';
import { useJobHistory } from '../hooks/useJobHistory';
import { formatTime, shortJobId } from '../lib/jobs';
import { ErrorMessage } from './ErrorMessage';
import { StatusBadge } from './StatusBadge';

interface JobHistoryProps {
  token: string;
  /** Changes when the list may be out of date. */
  revision: string;
  /** The job in the output pane, marked in the list. */
  openJobId: string | null;
  rejectToken: (token: string) => void;
  onView: (job: JobStatusResponse) => void;
}

export function JobHistory({ token, revision, openJobId, rejectToken, onView }: JobHistoryProps) {
  const { jobs, hasError, retry } = useJobHistory(token, revision, rejectToken);

  return (
    <section
      aria-labelledby="history-heading"
      className="flex flex-col border-t border-rule"
    >
      <h2 id="history-heading" className="px-4 pt-4 pb-2 text-sm font-semibold sm:px-5">
        Recent extractions
      </h2>

      {hasError && (
        <div className="px-4 pb-4 sm:px-5">
          <ErrorMessage>
            Could not load your recent jobs.{' '}
            <button
              type="button"
              onClick={retry}
              className="cursor-pointer font-semibold underline underline-offset-2"
            >
              Try again
            </button>
          </ErrorMessage>
        </div>
      )}
      {!jobs && !hasError && (
        <p className="px-4 pb-4 text-sm text-soft sm:px-5">Loading your recent jobs…</p>
      )}
      {jobs?.length === 0 && (
        <p className="px-4 pb-4 text-sm text-soft sm:px-5">
          No extractions yet. Upload a PDF and it will show up here.
        </p>
      )}

      {jobs && jobs.length > 0 && (
        // In the rail, the list scrolls inside the space the controls leave.
        <div className="relative flex-1 md:min-h-48">
          <ul className="border-t border-rule md:absolute md:inset-0 md:overflow-y-auto">
            {jobs.map((job) => {
              const isOpen = job.job_id === openJobId;
              return (
                <li
                  key={job.job_id}
                  aria-current={isOpen || undefined}
                  className={`flex items-center gap-3 border-b border-rule px-4 py-2 sm:px-5 ${isOpen ? 'bg-sunken' : ''}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-sm">{shortJobId(job.job_id)}</span>
                      <StatusBadge status={job.status} />
                    </div>
                    <span className="block text-xs text-soft tabular-nums">
                      {formatTime(job.created_at)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onView(job)}
                    aria-label={`View job ${shortJobId(job.job_id)}`}
                    className="text-action"
                  >
                    View
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
