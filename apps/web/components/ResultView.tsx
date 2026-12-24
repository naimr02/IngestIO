import { useState } from 'react';
import type { JobStatusResponse } from '@ingestio/shared';

/** The JSON extracted by a completed job. */
export function ResultView({ result }: { result: JobStatusResponse['result'] }) {
  const [copyLabel, setCopyLabel] = useState('Copy JSON');
  const json = JSON.stringify(result, null, 2);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(json);
      setCopyLabel('Copied');
    } catch {
      setCopyLabel('Copy failed'); // no permission, or not a secure context
    }
  };

  return (
    <section
      aria-labelledby="result-heading"
      className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5"
    >
      <div className="mb-3 flex items-center justify-between">
        <h2 id="result-heading" className="text-sm font-medium text-slate-300">
          Extracted result
        </h2>
        {result && (
          <button
            type="button"
            onClick={copy}
            className="text-xs text-slate-400 hover:text-cyan-300"
          >
            {copyLabel}
          </button>
        )}
      </div>
      {result ? (
        // Focusable so that keyboard users can scroll it.
        <pre
          tabIndex={0}
          role="region"
          aria-label="Extracted JSON"
          className="max-h-96 overflow-auto rounded-xl bg-slate-950 p-4 font-mono text-xs leading-relaxed text-emerald-200 ring-1 ring-slate-800"
        >
          {json}
        </pre>
      ) : (
        <p className="text-sm text-slate-400">The job completed without a result.</p>
      )}
    </section>
  );
}
