import type { ReactNode } from 'react';

/** Announced by screen readers as soon as it appears. */
export function ErrorMessage({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <div
      id={id}
      role="alert"
      className="rounded-sm border border-failed/50 bg-failed/8 px-3 py-2 text-sm wrap-anywhere text-failed"
    >
      {children}
    </div>
  );
}
