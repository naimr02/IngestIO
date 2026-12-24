const STEPS = [
  'Upload a PDF. It goes to private storage and is deleted when the job ends.',
  'A BullMQ worker picks up the job and extracts structured JSON with Gemini.',
  'Watch the progress here and copy the JSON when it’s done.',
];

/** A footer disclosure. Open, it takes a full row, so it never moves the workspace down. */
export function HowItWorks() {
  return (
    <details className="group open:basis-full">
      <summary className="flex min-h-6 w-fit cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-fg [&::-webkit-details-marker]:hidden">
        How it works
        <svg
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
          className="size-3 group-open:rotate-180"
        >
          <path d="m2.5 4.5 3.5 3.5 3.5-3.5" />
        </svg>
      </summary>
      <ol className="mt-2 grid gap-x-8 gap-y-2 text-sm md:grid-cols-3">
        {STEPS.map((step, index) => (
          <li key={step} className="flex gap-2">
            <span aria-hidden="true" className="font-mono text-fg">
              {index + 1}
            </span>
            {step}
          </li>
        ))}
      </ol>
    </details>
  );
}
