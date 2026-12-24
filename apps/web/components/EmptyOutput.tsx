/** Matches `extractionResultSchema`, which can't be imported here without loading Zod. */
const RESULT_KEYS = [
  { name: 'document_type', description: 'Kind of document' },
  { name: 'summary', description: 'One or two sentences' },
  { name: 'fields', description: 'Key facts, as name and value pairs' },
  { name: 'line_items', description: 'Rows of an itemised table' },
];

/** The output pane before a job is open: what a result will contain. */
export function EmptyOutput() {
  return (
    <section
      aria-labelledby="empty-output-heading"
      className="px-4 py-5 sm:px-5 md:my-auto md:px-10 lg:px-16"
    >
      <h2 id="empty-output-heading" className="text-xl font-semibold tracking-tight">
        No job open
      </h2>
      <p className="mt-1 max-w-prose text-sm text-soft">
        Status and extracted JSON appear here. Every result has the same four keys.
      </p>
      <dl className="mt-5 max-w-xl border-t border-rule text-sm">
        {RESULT_KEYS.map(({ name, description }) => (
          <div
            key={name}
            className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-x-4 border-b border-rule py-2"
          >
            <dt className="font-mono">{name}</dt>
            <dd className="text-soft">{description}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
