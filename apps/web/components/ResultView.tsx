import { useState, type CSSProperties } from 'react';
import type { JobStatusResponse } from '@ingestio/shared';

/** A line of pretty-printed JSON that starts with a property name. */
const PROPERTY_LINE = /^(\s*"(?:[^"\\]|\\.)*":)(.*)$/;

function JsonLine({ line }: { line: string }) {
  const [, name, value] = PROPERTY_LINE.exec(line) ?? [];
  const indent = line.length - line.trimStart().length;
  return (
    <span className="json-line" style={{ '--indent': indent } as CSSProperties}>
      {name ? (
        <>
          <span className="text-soft">{name}</span>
          {value}
        </>
      ) : (
        line
      )}
    </span>
  );
}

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
      className="flex flex-1 flex-col border-t border-rule"
    >
      <div className="flex min-h-13 items-center justify-between gap-3 px-4 sm:px-5">
        <h2 id="result-heading" className="text-sm font-semibold">
          Extracted result
        </h2>
        {result && (
          <button type="button" onClick={copy} className="btn">
            {copyLabel}
          </button>
        )}
      </div>
      {result ? (
        // Beside the controls, the JSON fills the pane and scrolls inside it. Out of
        // flow there, a long result never makes the page taller.
        <div className="relative flex-1 border-t border-rule md:min-h-80">
          {/* Focusable so that keyboard users can scroll it. */}
          <pre
            tabIndex={0}
            role="region"
            aria-label="Extracted JSON"
            className="max-h-[32rem] overflow-auto py-3 pr-4 font-mono text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap [--gutter:3.5rem] focus-visible:-outline-offset-2 md:absolute md:inset-0 md:max-h-none"
          >
            {json.split('\n').map((line, index) => (
              <JsonLine key={index} line={line} />
            ))}
          </pre>
        </div>
      ) : (
        <p className="px-4 pb-4 text-sm text-soft sm:px-5">
          The job completed without a result.
        </p>
      )}
    </section>
  );
}
