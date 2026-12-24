import type { ReactNode } from 'react';

const STEPS: Array<{ text: string; icon: ReactNode }> = [
  {
    text: 'Upload a PDF. It goes to private storage and is deleted when the job ends.',
    icon: (
      <>
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="17 8 12 3 7 8" />
        <line x1="12" y1="3" x2="12" y2="15" />
      </>
    ),
  },
  {
    text: 'A BullMQ worker picks up the job and extracts structured JSON with Gemini.',
    icon: (
      <>
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <rect x="9" y="9" width="6" height="6" />
        <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 15h3M1 9h3M1 15h3" />
      </>
    ),
  },
  {
    text: 'Watch the progress here and copy the JSON when it’s done.',
    icon: (
      <>
        <polygon points="12 2 2 7 12 12 22 7 12 2" />
        <polyline points="2 17 12 22 22 17" />
        <polyline points="2 12 12 17 22 12" />
      </>
    ),
  },
];

export function HowItWorks() {
  return (
    <details className="group rounded-2xl border border-slate-700 bg-slate-900/60 p-4">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium text-slate-300">
        How it works
        <svg
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          className="h-4 w-4 transition-transform group-open:rotate-180"
        >
          <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z" />
        </svg>
      </summary>
      <ol className="mt-4 grid gap-4 text-sm text-slate-400 sm:grid-cols-3">
        {STEPS.map(({ text, icon }) => (
          <li key={text}>
            <div className="mb-2 flex h-8 w-8 items-center justify-center rounded-lg border border-blue-500/20 bg-blue-500/10 text-blue-400">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4"
              >
                {icon}
              </svg>
            </div>
            {text}
          </li>
        ))}
      </ol>
    </details>
  );
}
