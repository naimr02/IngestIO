/**
 * The upload route, a real BullMQ queue and the real worker, against a real Redis.
 * Only Supabase, the PDF download and Gemini are faked. Skipped unless
 * TEST_REDIS_URL is set:
 *
 *   docker compose up -d
 *   TEST_REDIS_URL=redis://localhost:6379 npm test
 */
import { randomUUID } from 'node:crypto';
import IORedis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BYOK_TTL_SECONDS, byokRedisKey } from '@ingestio/lib/byok';
import { JobError, PermanentJobError } from '@ingestio/lib/errors';
import type { ExtractionProvider } from '@ingestio/lib/extraction/provider';
import { QUEUES, getDocQueue, getWebRedis } from '@ingestio/lib/queue/docQueue';
import { memoryStore } from '@ingestio/lib/rate-limit';
import { GEMINI_KEY_HEADER } from '@ingestio/shared';
import type { UploadJobResponse } from '@ingestio/shared';
import { createDocWorker, type DocWorker } from '@ingestio/workers/docWorker';
import { POST } from '../apps/web/app/api/jobs/upload/route';
import { EXTRACTION, FakeSupabase, GEMINI_KEY, PDF, captureConsole, newByokSecret } from './helpers';

const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

let supabase: FakeSupabase;
vi.mock('@ingestio/lib/supabase/admin', () => ({ getSupabaseAdmin: () => supabase }));
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: () => undefined,
}));

describe.skipIf(!TEST_REDIS_URL)('upload to result, with real BullMQ', () => {
  const extract = vi.fn<ExtractionProvider['extract']>();
  let redis: IORedis;
  let docWorker: DocWorker | undefined;
  let printed: () => string;

  beforeAll(() => {
    vi.stubEnv('UPSTASH_REDIS_URL', TEST_REDIS_URL);
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    vi.stubEnv('BYOK_ENCRYPTION_KEY', newByokSecret());
    // A queue of our own, so this can't touch real jobs if Redis is shared.
    Object.assign(QUEUES, { docs: `ingestio.test.${randomUUID()}` });
    redis = new IORedis(TEST_REDIS_URL!);
  });

  beforeEach(() => {
    supabase = new FakeSupabase();
    memoryStore.clear();
    extract.mockReset().mockResolvedValue(EXTRACTION);
    vi.stubGlobal('fetch', async () => new Response(PDF));
    printed = captureConsole();
  });

  afterEach(async () => {
    await docWorker?.close();
    docWorker = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    const queue = getDocQueue();
    await queue.obliterate({ force: true });
    await queue.close();
    await getWebRedis().quit();
    await redis.quit();
    vi.unstubAllEnvs();
  });

  const startWorker = () => {
    docWorker = createDocWorker({ supabase: supabase.client, provider: { extract } });
  };

  async function upload(): Promise<string> {
    const form = new FormData();
    form.append('file', new File([PDF], 'invoice.pdf'));
    const response = await POST(
      new Request('https://app.test/api/jobs/upload', {
        method: 'POST',
        headers: { authorization: `Bearer token-${randomUUID()}`, [GEMINI_KEY_HEADER]: GEMINI_KEY },
        body: form,
      }),
    );
    expect(response.status).toBe(202);
    return ((await response.json()) as UploadJobResponse).job_id;
  }

  /** Wait until the job has ended and its clean-up has run. */
  const waitForEnd = async (jobId: string, status: string) => {
    await vi.waitFor(
      async () => {
        expect(supabase.rows[0]?.status).toBe(status);
        expect(await redis.exists(byokRedisKey(jobId))).toBe(0);
        expect(supabase.files.size).toBe(0);
      },
      { timeout: 10_000, interval: 50 },
    );
  };

  /** Everything BullMQ has stored about a job, including errors and stacks. */
  const storedJob = async (jobId: string) =>
    JSON.stringify(await redis.hgetall(`bull:${QUEUES.docs}:ingestio-${jobId}`));

  it('keeps the key encrypted with a TTL while queued, and deletes it on completion', async () => {
    const jobId = await upload();
    const sealed = await redis.get(byokRedisKey(jobId));
    expect(sealed).toBeTruthy();
    expect(sealed).not.toContain(GEMINI_KEY);
    const ttl = await redis.ttl(byokRedisKey(jobId));
    expect(ttl).toBeGreaterThan(BYOK_TTL_SECONDS - 60);
    expect(ttl).toBeLessThanOrEqual(BYOK_TTL_SECONDS);
    expect(await storedJob(jobId)).toContain(jobId);
    expect(await storedJob(jobId)).not.toContain(GEMINI_KEY);

    startWorker();
    await waitForEnd(jobId, 'completed');
    expect(extract).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ apiKey: GEMINI_KEY, pdf: PDF }),
    );
    expect(supabase.rows[0]?.result_json).toEqual(EXTRACTION);
    expect(await storedJob(jobId)).not.toContain(GEMINI_KEY);
    expect(printed() + JSON.stringify(supabase.writes)).not.toContain(GEMINI_KEY);
  });

  it('keeps the key across a retry', async () => {
    extract.mockRejectedValueOnce(new JobError('try later'));
    startWorker();
    const jobId = await upload();
    await vi.waitFor(() => expect(printed()).toContain('attempt 1/3'), { timeout: 5_000 });
    expect(await redis.exists(byokRedisKey(jobId))).toBe(1);
    await waitForEnd(jobId, 'completed');
    expect(extract).toHaveBeenCalledTimes(2);
  }, 15_000);

  it('retries when the completed write fails', async () => {
    let failures = 1;
    supabase.fail = (operation, values) =>
      operation === 'update' && values?.status === 'completed' && failures-- > 0;
    startWorker();
    const jobId = await upload();
    await waitForEnd(jobId, 'completed');
    expect(printed()).toContain('failed to save the result');
    expect(supabase.rows[0]?.result_json).toEqual(EXTRACTION);
  }, 15_000);

  it('does not retry a rejected key, and stores no trace of it', async () => {
    extract.mockRejectedValue(
      new PermanentJobError(`400 for ${GEMINI_KEY}`, 'Your Gemini API key was rejected.'),
    );
    startWorker();
    const jobId = await upload();
    await waitForEnd(jobId, 'failed');
    expect(extract).toHaveBeenCalledOnce();
    expect(supabase.rows[0]?.error).toBe('Your Gemini API key was rejected.');
    const stored = await storedJob(jobId);
    expect(stored).toContain('400 for <redacted>');
    expect(stored).not.toContain(GEMINI_KEY);
    expect(printed()).not.toContain(GEMINI_KEY);
  });

  it('finishes the active job before closing', async () => {
    let finish: (result: typeof EXTRACTION) => void = () => undefined;
    extract.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    startWorker();
    await upload();
    await vi.waitFor(() => expect(extract).toHaveBeenCalled(), { timeout: 5_000 });
    const closed = docWorker!.close();
    docWorker = undefined;
    finish(EXTRACTION);
    await closed;
    expect(supabase.rows[0]?.status).toBe('completed');
    expect(extract).toHaveBeenCalledOnce();
  });
});
