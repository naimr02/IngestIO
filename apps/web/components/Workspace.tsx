'use client';

import { useState } from 'react';
import { useJob } from '../hooks/useJob';
import { useSession } from '../hooks/useSession';
import { isFinished } from '../lib/jobs';
import { Dropzone } from './Dropzone';
import { EmptyOutput } from './EmptyOutput';
import { ErrorMessage } from './ErrorMessage';
import { GeminiKeyField, isValidGeminiKey } from './GeminiKeyField';
import { JobHistory } from './JobHistory';
import { JobStatus } from './JobStatus';
import { ResultView } from './ResultView';
import { SessionPanel } from './SessionPanel';

const listFormat = new Intl.ListFormat('en');

/** The interactive part of the page: controls and history beside the job's output. */
export function Workspace() {
  const session = useSession();
  const { token, userId, rejectToken } = session;
  const { job, isResuming, isUploading, error, upload, view, reset } = useJob(token, rejectToken);
  // Memory only. Never write the key to storage, a cookie or the URL.
  const [geminiKey, setGeminiKey] = useState('');
  const [file, setFile] = useState<File | null>(null);

  const isRunning = isResuming || (job !== null && !isFinished(job.status));
  const missing = [
    token === null && 'a session',
    !isValidGeminiKey(geminiKey) && 'a valid Gemini API key',
    file === null && 'a PDF',
  ].filter((item) => item !== false);
  const canSubmit = missing.length === 0 && !isUploading && !isRunning;

  const submit = async () => {
    if (!canSubmit || !file) return;
    const accepted = await upload(file, geminiKey.trim());
    if (accepted) setFile(null);
  };

  let hint = '';
  if (isRunning) hint = 'Wait for the current job to finish, or clear it.';
  else if (missing.length > 0) hint = `Needs ${listFormat.format(missing)}.`;

  return (
    <div className="grid flex-1 grid-cols-1 md:grid-cols-[20rem_minmax(0,1fr)] md:grid-rows-[auto_1fr] lg:grid-cols-[24rem_minmax(0,1fr)] xl:grid-cols-[26rem_minmax(0,1fr)]">
      <div className="divide-y divide-rule *:px-4 *:py-4 sm:*:px-5">
        <section aria-label="Access" className="grid gap-4">
          <SessionPanel session={session} />
          <GeminiKeyField value={geminiKey} onChange={setGeminiKey} />
        </section>

        <div className="grid gap-3">
          <Dropzone file={file} onChange={setFile} />
          {/* While a job runs, the only errors are about following it: see the output pane. */}
          {error && !isRunning && <ErrorMessage>{error}</ErrorMessage>}
          <button
            type="button"
            onClick={submit}
            disabled={!canSubmit}
            aria-describedby="submit-hint"
            className="btn btn-primary w-full"
          >
            {isUploading ? 'Uploading…' : 'Start extraction'}
          </button>
          <p id="submit-hint" className="min-h-4 text-xs text-soft">
            {hint}
          </p>
        </div>
      </div>

      <div className="on-ink flex min-w-0 flex-col md:col-start-2 md:row-span-2 md:row-start-1">
        {error && isRunning && (
          <div className="px-4 pt-4 sm:px-5">
            <ErrorMessage>{error}</ErrorMessage>
          </div>
        )}
        {isResuming && (
          <p role="status" className="px-4 py-4 text-sm text-soft sm:px-5">
            Resuming your last job…
          </p>
        )}
        {job && <JobStatus job={job} onClear={reset} />}
        {/* The keys drop state that belongs to another job or another user. */}
        {job?.status === 'completed' && <ResultView key={job.job_id} result={job.result} />}
        {!job && !isResuming && <EmptyOutput />}
      </div>

      {token && userId && (
        <JobHistory
          key={userId}
          token={token}
          revision={job ? `${job.job_id}:${job.status}` : ''}
          openJobId={job?.job_id ?? null}
          rejectToken={rejectToken}
          onView={view}
        />
      )}
    </div>
  );
}
