import Image from 'next/image';
import { HowItWorks } from '../components/HowItWorks';
import { Workspace } from '../components/Workspace';

export default function Home() {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-fg px-4 py-2.5 sm:px-5">
        <Image src="/assets/ingestio-logo.png" alt="" width={28} height={28} />
        <h1 className="text-lg leading-none font-bold tracking-tight">IngestIO</h1>
        <p className="order-last basis-full text-sm text-soft lg:order-none lg:ml-2 lg:basis-auto">
          Upload a PDF and get structured JSON, extracted in the background by Google Gemini.
        </p>
        <a
          href="https://github.com/naimr02/IngestIO"
          target="_blank"
          rel="noopener noreferrer"
          className="text-action ml-auto content-center"
        >
          View on GitHub
        </a>
      </header>

      <main className="flex flex-1 flex-col">
        <Workspace />
      </main>

      <footer className="flex flex-wrap items-baseline gap-x-8 gap-y-2 border-t border-rule bg-sunken px-4 py-3 text-xs text-soft sm:px-5">
        <p className="min-w-60 flex-1 leading-relaxed">
          IngestIO is an open-source demo. Your PDF is sent to Google Gemini and deleted from our
          storage when the job ends; the extracted JSON is kept with the job. Do not upload
          sensitive personal, financial or confidential documents.
        </p>
        <HowItWorks />
      </footer>
    </div>
  );
}
