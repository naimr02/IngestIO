import { randomUUID } from 'node:crypto';
import { AuthApiError, AuthRetryableFetchError, AuthUnknownError } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wakeWorkerForStaleJob } from '@ingestio/lib/worker-wake';
import { GET as getJob } from '../apps/web/app/api/jobs/[id]/route';
import { GET as listJobs } from '../apps/web/app/api/jobs/route';
import type { JobListResponse } from '@ingestio/shared';
import { FakeSupabase, captureConsole } from './helpers';

let supabase: FakeSupabase;
const after = vi.hoisted(() => vi.fn());
vi.mock('@ingestio/lib/supabase/admin', () => ({ getSupabaseAdmin: () => supabase }));
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after,
}));

const userId = randomUUID();
const request = (token?: string) =>
  new Request('https://app.test/api/jobs', {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
const get = (id: string, token: string | undefined = `token-${userId}`) =>
  getJob(request(token), { params: Promise.resolve({ id }) });

beforeEach(() => {
  supabase = new FakeSupabase();
  after.mockReset();
  captureConsole();
});
afterEach(() => vi.restoreAllMocks());

describe('GET /api/jobs/[id]', () => {
  it('returns the caller’s job without internal columns', async () => {
    const job = supabase.addJob({ user_id: userId, status: 'processing', progress: 25 });
    const response = await get(String(job.id));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      job_id: job.id,
      status: 'processing',
      progress: 25,
      result: null,
      error: null,
      created_at: job.created_at,
      updated_at: job.updated_at,
    });
  });

  it('answers 404 for another user’s job', async () => {
    expect((await get(String(supabase.addJob().id))).status).toBe(404);
  });

  it('rejects a malformed ID, a bad token, and a database error', async () => {
    expect((await get('not-a-uuid')).status).toBe(400);
    expect((await get(randomUUID(), 'forged')).status).toBe(401);
    supabase.fail = () => true;
    const response = await get(randomUUID());
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('exploded');
  });
});

describe('waking the worker from a poll', () => {
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

  it.each([
    ['pending', 61, true],
    ['processing', 61, true],
    ['processing', 50, false],
    ['completed', 3600, false],
    ['failed', 3600, false],
  ])('%s, unchanged for %i s: %s', async (status, seconds, wakes) => {
    const job = supabase.addJob({ user_id: userId, status, updated_at: ago(seconds) });
    expect((await get(String(job.id))).status).toBe(200);
    if (wakes) expect(after).toHaveBeenCalledExactlyOnceWith(wakeWorkerForStaleJob);
    else expect(after).not.toHaveBeenCalled();
  });

  it('does not wake it for another user’s job', async () => {
    const job = supabase.addJob({ status: 'pending', updated_at: ago(3600) });
    expect((await get(String(job.id))).status).toBe(404);
    expect(after).not.toHaveBeenCalled();
  });
});

describe('when the Auth server has a problem', () => {
  it.each([
    ['a network error', new AuthRetryableFetchError('fetch failed', 0), 503],
    ['a 503', new AuthRetryableFetchError('unavailable', 503), 503],
    ['a 429', new AuthApiError('slow down', 429, 'over_request_rate_limit'), 503],
    ['a reply that is not JSON', new AuthUnknownError('<html>', null), 503],
    ['a rejected token', new AuthApiError('bad jwt', 403, 'bad_jwt'), 401],
  ])('%s gives %s', async (_label, error, status) => {
    supabase.authError = error;
    expect((await get(randomUUID())).status).toBe(status);
    expect((await listJobs(request(`token-${userId}`))).status).toBe(status);
  });
});

describe('GET /api/jobs', () => {
  it('returns the caller’s 10 latest jobs, newest first', async () => {
    supabase.addJob();
    for (let day = 10; day < 22; day++) {
      supabase.addJob({ user_id: userId, created_at: `2026-12-${day}T00:00:00Z` });
    }
    const response = await listJobs(request(`token-${userId}`));
    const { jobs } = (await response.json()) as JobListResponse;
    expect(jobs).toHaveLength(10);
    expect(jobs[0]?.created_at).toBe('2026-12-21T00:00:00Z');
    expect(jobs[0]).not.toHaveProperty('payload_url');
  });

  it('requires a token', async () => {
    expect((await listJobs(request())).status).toBe(401);
  });
});
