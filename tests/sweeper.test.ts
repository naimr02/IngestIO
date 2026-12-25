import { randomUUID } from 'node:crypto';
import type IORedis from 'ioredis';
import type { Job } from 'bullmq';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BYOK_TTL_SECONDS } from '@ingestio/lib/byok';
import type { ExtractJobData } from '@ingestio/shared';
import { handleFailedJob } from '@ingestio/workers/docWorker';
import {
  STRANDED_AFTER_MS,
  SWEEP_INTERVAL_MS,
  startSweeper,
  sweepJobs,
} from '@ingestio/workers/sweeper';
import { FakeRedis, FakeSupabase, PDF, captureConsole } from './helpers';

let supabase: FakeSupabase;
let printed: () => string;
const sweep = () => sweepJobs(supabase.client);

function addJob(status: string, idleMs = 0) {
  const path = `user/${randomUUID()}.pdf`;
  supabase.files.set(path, PDF);
  return supabase.addJob({
    status,
    payload_url: path,
    updated_at: new Date(Date.now() - idleMs).toISOString(),
  });
}

beforeEach(() => {
  supabase = new FakeSupabase();
  printed = captureConsole();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('waits until a job’s key has long expired before calling it stranded', () => {
  expect(STRANDED_AFTER_MS).toBeGreaterThan(BYOK_TTL_SECONDS * 1000 + 30 * 60_000);
});

describe('sweepJobs', () => {
  it.each(['pending', 'processing'])('fails a stranded %s job and deletes its PDF', async (status) => {
    const job = addJob(status, STRANDED_AFTER_MS + 1000);
    await sweep();
    expect(job).toMatchObject({ status: 'failed', error: expect.stringContaining('upload') });
    expect(job.file_deleted_at).toEqual(expect.any(String));
    expect(supabase.files.size).toBe(0);
  });

  it('leaves jobs alone that may still finish', async () => {
    const jobs = [addJob('pending', STRANDED_AFTER_MS - 60_000), addJob('processing')];
    await sweep();
    expect(jobs.map((job) => job.status)).toEqual(['pending', 'processing']);
    expect(supabase.files.size).toBe(2);
  });

  it('deletes the leftover PDFs of finished jobs without changing their result', async () => {
    const done = addJob('completed');
    done.result_json = { summary: 'kept' };
    addJob('failed');
    await sweep();
    expect(supabase.files.size).toBe(0);
    expect(done).toMatchObject({ status: 'completed', result_json: { summary: 'kept' } });

    supabase.writes = [];
    await sweep(); // everything is marked, so there is nothing left to delete
    expect(supabase.writes.some((write) => 'file_deleted_at' in write)).toBe(false);
  });

  it('works through more jobs than fit in one batch', async () => {
    for (let i = 0; i < 250; i++) addJob('completed');
    await sweep();
    expect(supabase.files.size).toBe(0);
  });

  it('never throws, and tries again after a failure', async () => {
    const job = addJob('completed');
    for (const operation of ['select', 'remove', 'update'] as const) {
      supabase.fail = (current) => current === operation;
      await sweep();
      expect(job.file_deleted_at).toBeNull();
    }
    expect(printed()).toContain('could not delete leftover PDFs');
    supabase.fail = () => false;
    await sweep();
    expect(job.file_deleted_at).not.toBeNull();
    expect(supabase.files.size).toBe(0);
  });
});

it('recovers a job that failed during a full Supabase outage', async () => {
  vi.useFakeTimers();
  const row = addJob('processing');
  const job = {
    id: `ingestio-${row.id}`,
    data: {
      jobId: row.id,
      userId: row.user_id,
      bucket: 'documents',
      storagePath: row.payload_url,
    },
    opts: { attempts: 3 },
    attemptsMade: 3,
  } as unknown as Job<ExtractJobData>;
  supabase.fail = () => true;
  const handled = handleFailedJob(job, new Error('down'), {
    supabase: supabase.client,
    redis: new FakeRedis() as unknown as IORedis,
    provider: { extract: vi.fn() },
  });
  await vi.runAllTimersAsync();
  await handled;
  expect(row.status).toBe('processing');
  expect(supabase.files.size).toBe(1);

  supabase.fail = () => false;
  vi.advanceTimersByTime(STRANDED_AFTER_MS + 1000);
  await sweep();
  expect(row.status).toBe('failed');
  expect(supabase.files.size).toBe(0);
});

it('sweeps at the start and then on a timer, until it is stopped', async () => {
  vi.useFakeTimers();
  const stop = startSweeper(supabase.client);
  addJob('completed');
  await vi.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS);
  expect(supabase.files.size).toBe(0);

  stop();
  addJob('completed');
  await vi.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS * 2);
  expect(supabase.files.size).toBe(1);
});
