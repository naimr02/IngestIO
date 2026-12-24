import type { JobStatus } from '@ingestio/shared';

const STYLES: Record<JobStatus, { label: string; badge: string; dot: string }> = {
  pending: {
    label: 'Pending',
    badge: 'bg-amber-500/10 text-amber-300 ring-amber-500/30',
    dot: 'bg-amber-400 motion-safe:animate-pulse',
  },
  processing: {
    label: 'Processing',
    badge: 'bg-blue-500/10 text-blue-300 ring-blue-500/30',
    dot: 'bg-blue-400 motion-safe:animate-pulse',
  },
  completed: {
    label: 'Completed',
    badge: 'bg-emerald-500/10 text-emerald-300 ring-emerald-500/30',
    dot: 'bg-emerald-400',
  },
  failed: {
    label: 'Failed',
    badge: 'bg-red-500/10 text-red-300 ring-red-500/30',
    dot: 'bg-red-400',
  },
};

export function StatusBadge({ status }: { status: JobStatus }) {
  const { label, badge, dot } = STYLES[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${badge}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      {label}
    </span>
  );
}
