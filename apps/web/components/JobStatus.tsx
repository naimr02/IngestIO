import type { JobStatus as Status, JobStatusResponse } from '@ingestio/shared';
import { formatTime, shortJobId } from '../lib/jobs';
import { ErrorMessage } from './ErrorMessage';
import { StatusBadge } from './StatusBadge';

const BAR_COLORS: Record<Status, string> = {
  pending: 'bg-pending',
  processing: 'bg-processing',
  completed: 'bg-completed',
  failed: 'bg-failed',
};

interface JobStatusProps {
  job: JobStatusResponse;
  onClear: () => void;
}

/** Live state of one job: status, progress, and the reason if it failed. */
export function JobStatus({ job, onClear }: JobStatusProps) {
  const progress = Math.max(0, Math.min(100, job.progress));

  return (
    <section aria-labelledby="job-status-heading">
      <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 sm:px-5">
        <h2 id="job-status-heading" className="text-sm font-semibold sm:mr-2 sm:text-base">
          Job <span className="font-mono">{shortJobId(job.job_id)}</span>
        </h2>
        <div className="flex items-center gap-3">
          <span role="status">
            <StatusBadge status={job.status} />
          </span>
          <span className="font-mono text-sm text-soft">{progress}%</span>
        </div>
        <button type="button" onClick={onClear} className="text-action ml-auto">
          Clear this job
        </button>
      </div>

      <div
        role="progressbar"
        aria-label="Extraction progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress}
        className="h-1 w-full bg-rule"
      >
        <div
          className={`h-full transition-[width] duration-500 motion-reduce:transition-none ${BAR_COLORS[job.status]}`}
          style={{ width: `${progress}%` }}
        />
      </div>

      <div className="grid gap-4 px-4 py-4 sm:px-5">
        <dl className="flex flex-wrap gap-x-8 gap-y-3 text-sm">
          <div>
            <dt className="text-xs text-soft">Job ID</dt>
            <dd className="font-mono break-all">{job.job_id}</dd>
          </div>
          <div>
            <dt className="text-xs text-soft">Created</dt>
            <dd className="tabular-nums">{formatTime(job.created_at)}</dd>
          </div>
          <div>
            <dt className="text-xs text-soft">Last update</dt>
            <dd className="tabular-nums">{formatTime(job.updated_at)}</dd>
          </div>
        </dl>

        {job.status === 'pending' && (
          <p className="max-w-prose text-sm text-soft">
            Waiting for the worker. After a quiet period it can take about a minute to start.
          </p>
        )}
        {job.status === 'failed' && (
          <ErrorMessage>{job.error ?? 'Extraction failed. Please try again.'}</ErrorMessage>
        )}
      </div>
    </section>
  );
}
