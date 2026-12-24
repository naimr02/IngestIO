import type { ReactNode } from 'react';
import type { JobStatus } from '@ingestio/shared';

/** Each state has its own shape, so none depends on colour alone. */
const STATES: Record<JobStatus, { label: string; color: string; glyph: ReactNode }> = {
  pending: {
    label: 'Pending',
    color: 'text-pending',
    glyph: <circle cx="6" cy="6" r="4.25" />,
  },
  processing: {
    label: 'Processing',
    color: 'text-processing',
    glyph: (
      <>
        <circle cx="6" cy="6" r="4.25" />
        <path
          d="M6 1.75a4.25 4.25 0 0 1 0 8.5Z"
          fill="currentColor"
          className="origin-center motion-safe:animate-[spin_2s_linear_infinite]"
        />
      </>
    ),
  },
  completed: {
    label: 'Completed',
    color: 'text-completed',
    glyph: <path d="m1.75 6.5 2.75 2.75 5.75-6.5" />,
  },
  failed: {
    label: 'Failed',
    color: 'text-failed',
    glyph: <path d="m2.25 2.25 7.5 7.5m0-7.5-7.5 7.5" />,
  },
};

export function StatusBadge({ status }: { status: JobStatus }) {
  const { label, color, glyph } = STATES[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-sm font-medium ${color}`}>
      <svg
        viewBox="0 0 12 12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        aria-hidden="true"
        className="size-3 shrink-0"
      >
        {glyph}
      </svg>
      {label}
    </span>
  );
}
