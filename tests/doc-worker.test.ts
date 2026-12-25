import { randomUUID } from 'node:crypto';
import { UnrecoverableError, type Job } from 'bullmq';
import type IORedis from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { byokRedisKey, storeApiKey } from '@ingestio/lib/byok';
import { JobError, PermanentJobError } from '@ingestio/lib/errors';
import type { ExtractionProvider } from '@ingestio/lib/extraction/provider';
import { MAX_UPLOAD_BYTES } from '@ingestio/shared';
import type { ExtractJobData } from '@ingestio/shared';
import { handleFailedJob, processDocJob, type DocWorkerDeps } from '@ingestio/workers/docWorker';
import {
  EXTRACTION,
  FakeRedis,
  FakeSupabase,
  GEMINI_KEY,
  PDF,
  captureConsole,
  newByokSecret,
} from './helpers';

const extract = vi.fn<ExtractionProvider['extract']>();
const fetchMock = vi.fn<typeof fetch>();
let supabase: FakeSupabase;
let redis: FakeRedis;
let deps: DocWorkerDeps;
let data: ExtractJobData;
let printed: () => string;

/** A BullMQ job as the worker sees it. */
function bullJob(overrides: Partial<Job<ExtractJobData>> = {}): Job<ExtractJobData> {
  return {
    id: `ingestio-${data.jobId}`,
    data,
    opts: { attempts: 3 },
    attemptsMade: 0,
    updateProgress: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as Job<ExtractJobData>;
}

const row = () => supabase.rows[0]!;
const process = (job = bullJob()) => processDocJob(job, deps);
const processError = () => process().then(() => undefined, (err: unknown) => err);

function expectCleanedUp() {
  expect(supabase.files.size).toBe(0);
  expect(redis.entries.size).toBe(0);
}
function expectNotCleanedUp() {
  expect(supabase.files.size).toBe(1);
  expect(redis.entries.has(byokRedisKey(data.jobId))).toBe(true);
}

beforeEach(async () => {
  vi.stubEnv('BYOK_ENCRYPTION_KEY', newByokSecret());
  printed = captureConsole();
  supabase = new FakeSupabase();
  redis = new FakeRedis();
  deps = {
    supabase: supabase.client,
    redis: redis as unknown as IORedis,
    provider: { extract },
  };
  extract.mockReset().mockResolvedValue(EXTRACTION);
  fetchMock.mockReset().mockImplementation(async () => new Response(PDF));
  vi.stubGlobal('fetch', fetchMock);

  data = {
    jobId: randomUUID(),
    userId: randomUUID(),
    bucket: 'documents',
    storagePath: 'user/file.pdf',
    mimeType: 'application/pdf',
  };
  supabase.addJob({ id: data.jobId, user_id: data.userId });
  supabase.files.set(data.storagePath, PDF);
  await storeApiKey(deps.redis, data.jobId, GEMINI_KEY);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('processDocJob', () => {
  it('extracts with the user’s key, saves the result and cleans up', async () => {
    await expect(process()).resolves.toEqual({ ok: true });
    expect(extract).toHaveBeenCalledExactlyOnceWith({
      pdf: PDF,
      apiKey: GEMINI_KEY,
      mimeType: 'application/pdf',
    });
    expect(row()).toMatchObject({ status: 'completed', progress: 100, result_json: EXTRACTION });
    expect(supabase.writes.flatMap((write) => write.progress ?? [])).toEqual([0, 25, 50, 100]);
    expect(row().file_deleted_at).toEqual(expect.any(String));
    expectCleanedUp();
    expect(printed() + JSON.stringify(supabase.writes)).not.toContain(GEMINI_KEY);
  });

  it('throws when the completed write fails, and keeps what a retry needs', async () => {
    vi.useFakeTimers();
    supabase.fail = (operation, values) => operation === 'update' && values?.status === 'completed';
    const pending = processError();
    await vi.runAllTimersAsync();
    const error = await pending;
    expect(supabase.writes.filter((write) => write.status === 'completed')).toHaveLength(3);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).toContain('failed to save the result');
    expect(row().status).toBe('processing');
    expectNotCleanedUp();

    supabase.fail = () => false;
    await process(bullJob({ attemptsMade: 1 }));
    expect(row()).toMatchObject({ status: 'completed', result_json: EXTRACTION });
    expectCleanedUp();
  });

  it('retries the completed write by itself before extracting again', async () => {
    vi.useFakeTimers();
    let failures = 2;
    supabase.fail = (_operation, values) => values?.status === 'completed' && failures-- > 0;
    const pending = process();
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual({ ok: true });
    expect(extract).toHaveBeenCalledOnce();
    expect(row()).toMatchObject({ status: 'completed', result_json: EXTRACTION });
  });

  it('gives up at once when Postgres rejects the result itself', async () => {
    supabase.failCode = '22P05'; // untranslatable_character
    supabase.fail = (_operation, values) => values?.status === 'completed';
    expect(await processError()).toBeInstanceOf(UnrecoverableError);
    expect(supabase.writes.filter((write) => write.status === 'completed')).toHaveLength(1);
  });

  it('stops early when a failure has a lower limit of attempts', async () => {
    extract.mockRejectedValue(new JobError(`timed out ${GEMINI_KEY}`, 'Too long.', 2));
    expect(await processError()).not.toBeInstanceOf(UnrecoverableError);
    const last = await process(bullJob({ attemptsMade: 1 })).catch((err: unknown) => err);
    expect(last).toBeInstanceOf(PermanentJobError);
    expect(last).toMatchObject({ userMessage: 'Too long.' });
    expect(`${(last as Error).message}${(last as Error).stack}`).not.toContain(GEMINI_KEY);
  });

  it.each(['completed', 'failed'])('does not extract again when the row is %s', async (status) => {
    row().status = status;
    await expect(process()).resolves.toEqual({ ok: true });
    expect(extract).not.toHaveBeenCalled();
    expect(row().status).toBe(status);
    expectCleanedUp();
  });

  it('carries on when a progress write fails', async () => {
    supabase.fail = (_operation, values) => values?.progress === 25;
    const job = bullJob({ updateProgress: vi.fn(async () => Promise.reject(new Error('down'))) });
    await expect(process(job)).resolves.toEqual({ ok: true });
    expect(row().status).toBe('completed');
  });

  it('stays completed when the clean-up fails', async () => {
    supabase.fail = (operation) => operation === 'remove';
    redis.del.mockRejectedValue(new Error('down'));
    await expect(process()).resolves.toEqual({ ok: true });
    expect(row().status).toBe('completed');
    expect(row().file_deleted_at).toBeNull(); // so the sweep finds it
    expect(printed()).toContain('could not delete the PDF');
    expect(printed()).toContain('could not delete the key');
  });

  it('keeps the key and the PDF for the retry when extraction fails', async () => {
    extract.mockRejectedValue(new JobError('try later'));
    expect(await processError()).toBeInstanceOf(JobError);
    expectNotCleanedUp();
  });

  it('removes the key from an error before BullMQ can store it', async () => {
    extract.mockRejectedValue(new PermanentJobError(`key ${GEMINI_KEY} rejected`));
    const error = (await processError()) as Error;
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect(`${error.message}${error.stack}`).not.toContain(GEMINI_KEY);
  });

  it('does not retry when the key has expired', async () => {
    redis.entries.clear();
    const error = await processError();
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect(error).toMatchObject({ userMessage: expect.stringContaining('upload') });
    expect(extract).not.toHaveBeenCalled();
  });

  it('does not retry a corrupt payload, a missing row or a file of the wrong size', async () => {
    const corrupt = bullJob({ data: { jobId: 'x' } as ExtractJobData });
    await expect(process(corrupt)).rejects.toBeInstanceOf(UnrecoverableError);

    for (const size of [0, MAX_UPLOAD_BYTES + 1]) {
      fetchMock.mockResolvedValueOnce(new Response(Buffer.alloc(size)));
      expect(await processError()).toBeInstanceOf(UnrecoverableError);
    }

    supabase.rows = [];
    expect(await processError()).toBeInstanceOf(UnrecoverableError);
    expect(extract).not.toHaveBeenCalled();
  });

  it('retries when the row can’t be read or the download fails', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 503 }));
    expect(await processError()).not.toBeInstanceOf(UnrecoverableError);
    supabase.fail = (operation) => operation === 'select';
    expect(await processError()).not.toBeInstanceOf(UnrecoverableError);
  });
});

describe('handleFailedJob', () => {
  it('leaves everything in place while retries remain', async () => {
    await handleFailedJob(bullJob({ attemptsMade: 2 }), new Error('boom'), deps);
    expect(row().status).toBe('pending');
    expectNotCleanedUp();
  });

  it('marks the row and cleans up after the last attempt, hiding the detail', async () => {
    const error = new Error('connect ECONNREFUSED 10.0.0.1:6379');
    await handleFailedJob(bullJob({ attemptsMade: 3 }), error, deps);
    expect(row()).toMatchObject({
      status: 'failed',
      error: 'Extraction failed. Please try uploading the document again.',
    });
    expect(printed()).toContain('ECONNREFUSED');
    expectCleanedUp();
  });

  it('acts on a permanent error at the first attempt', async () => {
    const error = new PermanentJobError('400', 'Your Gemini API key was rejected.');
    await handleFailedJob(bullJob({ attemptsMade: 1 }), error, deps);
    expect(row()).toMatchObject({ status: 'failed', error: 'Your Gemini API key was rejected.' });
    expectCleanedUp();
  });

  it('never overwrites a completed row', async () => {
    row().status = 'completed';
    await handleFailedJob(bullJob({ attemptsMade: 3 }), new Error('late'), deps);
    expect(row().status).toBe('completed');
  });

  it('retries the failed write, and still cleans up if it never works', async () => {
    vi.useFakeTimers();
    let failures = 2;
    supabase.fail = (operation) => operation === 'update' && failures-- > 0;
    const recovered = handleFailedJob(bullJob({ attemptsMade: 3 }), new Error('boom'), deps);
    await vi.runAllTimersAsync();
    await recovered;
    expect(row().status).toBe('failed');
    expectCleanedUp();

    supabase.files.set(data.storagePath, PDF);
    supabase.fail = (operation) => operation === 'update';
    const stuck = handleFailedJob(bullJob({ attemptsMade: 3 }), new Error('boom'), deps);
    await vi.runAllTimersAsync();
    await stuck;
    expect(printed()).toContain('could not mark job');
    expectCleanedUp();
  });

  it('copes with a missing job and a corrupt payload', async () => {
    await handleFailedJob(undefined, new Error('gone'), deps);
    const corrupt = bullJob({ data: { jobId: data.jobId } as ExtractJobData, attemptsMade: 1 });
    await handleFailedJob(corrupt, new PermanentJobError('invalid payload'), deps);
    expect(row().status).toBe('failed');
  });
});
