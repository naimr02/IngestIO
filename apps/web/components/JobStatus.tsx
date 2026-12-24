import type { JobStatus as Status, JobStatusResponse } from '@ingestio/shared';
import { formatTime, shortJobId } from '../lib/jobs';
import { ErrorMessage } from './ErrorMessage';
import { StatusBadge } from './StatusBadge';

const BAR_COLORS: Record<Status, string> = {
  pending: 'bg-amber-400',
  processing: 'bg-blue-400',
  completed: 'bg-emerald-400',
  failed: 'bg-red-400',
};

/** Live state of one job: badge, progress, and the reason if it failed. */
export function JobStatus({ job }: { job: JobStatusResponse }) {
  const progress = Math.max(0, Math.min(100, job.progress));

  return (
    <section
      aria-labelledby="job-status-heading"
      className="grid gap-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="job-status-heading" className="text-sm font-medium text-slate-300">
          Job <span className="font-mono">{shortJobId(job.job_id)}</span>
        </h2>
        <div className="flex items-center gap-3">
          <span role="status">
            <StatusBadge status={job.status} />
          </span>
          <span className="text-xs text-slate-400">{progress}%</span>
        </div>
      </div>

      <div
        role="progressbar"
        aria-label="Extraction progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress}
        className="h-2 w-full overflow-hidden rounded-full bg-slate-800"
      >
        <div
          className={`h-full rounded-full transition-all duration-500 ${BAR_COLORS[job.status]}`}
          style={{ width: `${progress}%` }}
        />
      </div>

      {job.status === 'pending' && (
        <p className="text-sm text-slate-400">
          Waiting for the worker. After a quiet period it can take about a minute to start.
        </p>
      )}

      <dl className="grid grid-cols-1 gap-3 text-xs text-slate-300 sm:grid-cols-2">
        <div>
          <dt className="text-slate-400">Created</dt>
          <dd>{formatTime(job.created_at)}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Last update</dt>
          <dd>{formatTime(job.updated_at)}</dd>
        </div>
      </dl>

      {job.status === 'failed' && (
        <ErrorMessage>{job.error ?? 'Extraction failed. Please try again.'}</ErrorMessage>
      )}
    </section>
  );
}
