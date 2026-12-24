'use client';

import { useState } from 'react';
import { useJob } from '../hooks/useJob';
import { useSession } from '../hooks/useSession';
import { isFinished } from '../lib/jobs';
import { Dropzone } from './Dropzone';
import { ErrorMessage } from './ErrorMessage';
import { GeminiKeyField, isValidGeminiKey } from './GeminiKeyField';
import { JobHistory } from './JobHistory';
import { JobStatus } from './JobStatus';
import { ResultView } from './ResultView';
import { SessionPanel } from './SessionPanel';

/** The interactive part of the page: sign in, upload, follow the job. */
export function Workspace() {
  const session = useSession();
  const { token, userId, rejectToken } = session;
  const { job, isResuming, isUploading, error, upload, view, reset } = useJob(token, rejectToken);
  // Memory only. Never write the key to storage, a cookie or the URL.
  const [geminiKey, setGeminiKey] = useState('');
  const [file, setFile] = useState<File | null>(null);

  const isRunning = isResuming || (job !== null && !isFinished(job.status));
  const canSubmit =
    token !== null && file !== null && isValidGeminiKey(geminiKey) && !isUploading && !isRunning;

  const submit = async () => {
    if (!canSubmit) return;
    const accepted = await upload(file, geminiKey.trim());
    if (accepted) setFile(null);
  };

  return (
    <>
      <section
        aria-label="Access"
        className="grid gap-6 rounded-2xl border border-slate-800 bg-slate-900/60 p-5"
      >
        <SessionPanel session={session} />
        <GeminiKeyField value={geminiKey} onChange={setGeminiKey} />
      </section>

      <Dropzone file={file} onChange={setFile} />

      {error && <ErrorMessage>{error}</ErrorMessage>}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={submit}
          disabled={!canSubmit}
          className="rounded-xl bg-linear-to-r from-cyan-700 to-blue-700 px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-900/40 transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {isUploading ? 'Uploading…' : 'Start extraction'}
        </button>
        {job && (
          <button
            type="button"
            onClick={reset}
            className="rounded-xl border border-slate-700 px-5 py-2.5 text-sm text-slate-300 hover:border-slate-500"
          >
            Clear this job
          </button>
        )}
      </div>

      {isResuming && (
        <p role="status" className="text-sm text-slate-400">
          Resuming your last job…
        </p>
      )}
      {job && <JobStatus job={job} />}
      {/* The keys drop state that belongs to another job or another user. */}
      {job?.status === 'completed' && <ResultView key={job.job_id} result={job.result} />}
      {token && userId && (
        <JobHistory
          key={userId}
          token={token}
          revision={job ? `${job.job_id}:${job.status}` : ''}
          rejectToken={rejectToken}
          onView={view}
        />
      )}
    </>
  );
}
