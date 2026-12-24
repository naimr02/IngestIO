import Image from 'next/image';
import { HowItWorks } from '../components/HowItWorks';
import { Workspace } from '../components/Workspace';

export default function Home() {
  return (
    <div className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 px-4 py-10">
      <header className="flex flex-wrap items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-700 bg-slate-800">
          <Image
            src="/assets/ingestio-logo.png"
            alt=""
            width={40}
            height={40}
            className="h-full w-full object-contain"
          />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight">IngestIO</h1>
          <p className="text-sm text-slate-400">
            Upload a PDF and get structured JSON, extracted in the background by Google Gemini.
          </p>
        </div>
        <a
          href="https://github.com/naimr02/IngestIO"
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-300 hover:border-cyan-500 hover:text-cyan-300"
        >
          View on GitHub
        </a>
      </header>

      <main className="flex flex-col gap-6">
        <HowItWorks />
        <Workspace />
      </main>

      <footer className="mt-auto rounded-xl border border-slate-800 p-4 text-center text-xs text-slate-400">
        IngestIO is an open-source demo. Your PDF is sent to Google Gemini and deleted from our
        storage when the job ends; the extracted JSON is kept with the job. Do not upload
        sensitive personal, financial or confidential documents.
      </footer>
    </div>
  );
}
