import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getJob } from '../apps/web/app/api/jobs/[id]/route';
import { GET as listJobs } from '../apps/web/app/api/jobs/route';
import type { JobListResponse } from '@ingestio/shared';
import { FakeSupabase, captureConsole } from './helpers';

let supabase: FakeSupabase;
vi.mock('@ingestio/lib/supabase/admin', () => ({ getSupabaseAdmin: () => supabase }));

const userId = randomUUID();
const request = (token?: string) =>
  new Request('https://app.test/api/jobs', {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
const get = (id: string, token: string | undefined = `token-${userId}`) =>
  getJob(request(token), { params: Promise.resolve({ id }) });

beforeEach(() => {
  supabase = new FakeSupabase();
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
