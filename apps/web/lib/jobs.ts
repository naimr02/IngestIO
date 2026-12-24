import type { JobStatus } from '@ingestio/shared';

export function isFinished(status: JobStatus): boolean {
  return status === 'completed' || status === 'failed';
}

export function shortJobId(jobId: string): string {
  return `${jobId.slice(0, 8)}…`;
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleString();
}
