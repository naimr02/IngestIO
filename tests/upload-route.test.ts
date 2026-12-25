import { randomUUID } from 'node:crypto';
import { AuthRetryableFetchError } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BYOK_TTL_SECONDS, byokRedisKey, decryptApiKey } from '@ingestio/lib/byok';
import { memoryStore } from '@ingestio/lib/rate-limit';
import { WAKE_COOLDOWN_KEY } from '@ingestio/lib/worker-wake';
import { GEMINI_KEY_HEADER, MAX_UPLOAD_BYTES } from '@ingestio/shared';
import { POST } from '../apps/web/app/api/jobs/upload/route';
import { FakeRedis, FakeSupabase, GEMINI_KEY, PDF, captureConsole, newByokSecret } from './helpers';

const enqueue = vi.hoisted(() => vi.fn());
const isQueueFull = vi.hoisted(() => vi.fn());
const afterTasks = vi.hoisted(() => [] as Array<() => Promise<void>>);
let supabase: FakeSupabase;
let redis: FakeRedis;

vi.mock('@ingestio/lib/supabase/admin', () => ({ getSupabaseAdmin: () => supabase }));
vi.mock('@ingestio/lib/queue/docQueue', () => ({
  enqueueExtraction: enqueue,
  isQueueFull,
  getWebRedis: () => redis,
}));
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => Promise<void>) => afterTasks.push(task),
}));

const userId = randomUUID();
let printed: () => string;

function upload(
  content: Buffer<ArrayBuffer> | null = PDF,
  { headers = {}, name = 'invoice.pdf' }: { headers?: Record<string, string>; name?: string } = {},
): Promise<Response> {
  const form = new FormData();
  if (content !== null) form.append('file', new File([content], name));
  return POST(
    new Request('https://app.test/api/jobs/upload', {
      method: 'POST',
      headers: {
        authorization: `Bearer token-${userId}`,
        [GEMINI_KEY_HEADER]: GEMINI_KEY,
        ...headers,
      },
      body: form,
    }),
  );
}

function expectNothingStored() {
  expect(supabase.files.size).toBe(0);
  expect(supabase.writes).toEqual([]);
  expect(redis.entries.size).toBe(0);
  expect(enqueue).not.toHaveBeenCalled();
}

beforeEach(() => {
  supabase = new FakeSupabase();
  redis = new FakeRedis();
  enqueue.mockReset();
  isQueueFull.mockReset().mockResolvedValue(false);
  afterTasks.length = 0;
  memoryStore.clear();
  vi.stubEnv('BYOK_ENCRYPTION_KEY', newByokSecret());
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('WORKER_WAKE_URL', '');
  printed = captureConsole();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a valid upload', () => {
  it('stores the PDF, the row and the encrypted key, then enqueues', async () => {
    const response = await upload();
    const text = await response.text();
    expect(response.status).toBe(202);
    const { job_id: jobId, status } = JSON.parse(text);
    expect(status).toBe('pending');

    const storagePath = `${userId}/${jobId}.pdf`;
    expect(supabase.files.get(storagePath)).toEqual(PDF);
    expect(supabase.rows).toMatchObject([
      { id: jobId, user_id: userId, status: 'pending', payload_url: storagePath },
    ]);

    const entry = redis.entries.get(byokRedisKey(jobId))!;
    expect(entry.ttl).toBe(BYOK_TTL_SECONDS);
    expect(decryptApiKey(jobId, entry.value)).toBe(GEMINI_KEY);

    expect(enqueue).toHaveBeenCalledExactlyOnceWith({
      jobId,
      userId,
      bucket: 'documents',
      storagePath,
      mimeType: 'application/pdf',
    });

    // The key is nowhere but in that entry.
    for (const place of [
      text,
      entry.value,
      printed(),
      JSON.stringify(supabase.writes),
      JSON.stringify(enqueue.mock.calls),
    ]) {
      expect(place).not.toContain(GEMINI_KEY);
    }
  });

  it('never uses the file name in the storage path', async () => {
    expect((await upload(PDF, { name: '../../etc/passwd' })).status).toBe(202);
    expect([...supabase.files.keys()][0]).toMatch(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/);
  });
});

describe('authentication and key', () => {
  it('answers 401 without a valid token', async () => {
    expect((await upload(PDF, { headers: { authorization: '' } })).status).toBe(401);
    expect((await upload(PDF, { headers: { authorization: 'Bearer forged' } })).status).toBe(401);
    expectNothingStored();
  });

  it('answers 503, not 401, when the Auth server can’t be reached', async () => {
    supabase.authError = new AuthRetryableFetchError('fetch failed', 0);
    expect((await upload()).status).toBe(503);
    expectNothingStored();
  });

  it.each([
    ['missing', ''],
    ['too short', 'abc'],
    ['with spaces', 'not a key but a long sentence'],
  ])('answers 400 when the key is %s, without echoing it', async (_label, key) => {
    const response = await upload(PDF, { headers: { [GEMINI_KEY_HEADER]: key } });
    expect(response.status).toBe(400);
    if (key) expect(await response.text()).not.toContain(key);
    expectNothingStored();
  });

  it('answers 500 before storing anything when the encryption secret is missing', async () => {
    vi.stubEnv('BYOK_ENCRYPTION_KEY', '');
    const response = await upload();
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('BYOK');
    expectNothingStored();
  });
});

describe('upload limit', () => {
  const pdfOfSize = (size: number) => Buffer.concat([PDF, Buffer.alloc(size - PDF.length)]);

  it('accepts exactly 4 MB', async () => {
    expect((await upload(pdfOfSize(MAX_UPLOAD_BYTES))).status).toBe(202);
  });

  it('rejects one byte more', async () => {
    const response = await upload(pdfOfSize(MAX_UPLOAD_BYTES + 1));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: 'File exceeds the 4 MB limit.' });
    expectNothingStored();
  });

  const streamingRequest = (headers: Record<string, string>) => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1024 * 1024;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    const request = new Request('https://app.test/api/jobs/upload', {
      method: 'POST',
      headers: {
        authorization: `Bearer token-${userId}`,
        [GEMINI_KEY_HEADER]: GEMINI_KEY,
        'content-type': 'multipart/form-data; boundary=x',
        ...headers,
      },
      body,
      duplex: 'half',
    } as RequestInit);
    return { request, sentBytes: () => sent };
  };

  it('rejects by Content-Length without reading the body', async () => {
    const { request, sentBytes } = streamingRequest({ 'content-length': String(20 * 1024 * 1024) });
    expect((await POST(request)).status).toBe(413);
    expect(sentBytes()).toBeLessThanOrEqual(1024 * 1024); // at most the stream's own buffer
  });

  it('stops reading an endless body that has no Content-Length', async () => {
    const { request, sentBytes } = streamingRequest({});
    expect((await POST(request)).status).toBe(413);
    expect(sentBytes()).toBeLessThan(MAX_UPLOAD_BYTES * 2);
  });
});

describe('file validation', () => {
  it.each([
    ['a renamed PNG', Buffer.from('89504e470d0a1a0a', 'hex')],
    ['a file shorter than the signature', Buffer.from('%PD')],
    ['a signature that is not at the start', Buffer.from(' %PDF-1.7')],
    ['an empty file', Buffer.alloc(0)],
    ['no file', null],
  ])('answers 400 for %s', async (_label, content) => {
    expect((await upload(content)).status).toBe(400);
    expectNothingStored();
  });

  it('answers 400 for a body that is not multipart', async () => {
    expect((await upload(PDF, { headers: { 'content-type': 'text/plain' } })).status).toBe(400);
  });
});

it('answers 429 for the sixth upload in a minute', async () => {
  for (let i = 0; i < 5; i++) {
    expect((await upload()).status).toBe(202);
    for (const row of supabase.rows) row.status = 'completed'; // stay under the job limit
  }
  const response = await upload();
  expect(response.status).toBe(429);
  expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
});

describe('limits on unfinished work', () => {
  const addUnfinished = (values = {}) => {
    supabase.addJob({ user_id: userId, status: 'pending', ...values });
    supabase.addJob({ user_id: userId, status: 'processing', ...values });
    supabase.addJob({ user_id: userId, status: 'pending', ...values });
  };

  it('answers 429 for a fourth unfinished job, and stores nothing', async () => {
    addUnfinished();
    const response = await upload();
    expect(response.status).toBe(429);
    expect(((await response.json()) as { error: string }).error).toContain('3 jobs in progress');
    expectNothingStored();

    supabase.rows[0]!.status = 'completed';
    expect((await upload()).status).toBe(202);
  });

  it('does not count other users’ jobs, or stranded ones', async () => {
    addUnfinished({ user_id: randomUUID() });
    addUnfinished({ created_at: new Date(Date.now() - 61 * 60_000).toISOString() });
    expect((await upload()).status).toBe(202);
  });

  it('answers 503 while the queue is full, and stores nothing', async () => {
    isQueueFull.mockResolvedValue(true);
    expect((await upload()).status).toBe(503);
    expectNothingStored();
  });

  it.each([
    ['the database', () => (supabase.fail = (operation) => operation === 'select')],
    ['Redis', () => isQueueFull.mockRejectedValue(new Error('redis://u:pw@host timed out'))],
  ])('answers 503 when %s can’t say, and stores nothing', async (_label, arrange) => {
    arrange();
    expect((await upload()).status).toBe(503);
    expectNothingStored();
    expect(printed()).toContain('capacity check failed');
    expect(printed()).not.toContain('pw@');
  });
});

describe('failures', () => {
  it('answers 500 when storage fails, and leaves the row for the sweep', async () => {
    supabase.fail = (operation) => operation === 'upload';
    expect((await upload()).status).toBe(500);
    expect(supabase.rows).toMatchObject([
      {
        status: 'failed',
        error: 'The file could not be stored. Please try again.',
        file_deleted_at: null, // the file may have arrived after all
      },
    ]);
    expect(redis.entries.size).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('stores no PDF when the insert fails', async () => {
    supabase.fail = (operation) => operation === 'insert';
    expect((await upload()).status).toBe(500);
    expect(supabase.files.size).toBe(0);
    expect(redis.entries.size).toBe(0);
  });

  it.each([
    ['enqueueing', () => enqueue.mockRejectedValue(new Error(`redis://u:pw@host ${GEMINI_KEY}`))],
    ['storing the key', () => redis.set.mockRejectedValue(new Error('Command timed out'))],
  ])('fails the job and deletes the PDF and the key when %s fails', async (_label, arrange) => {
    arrange();
    const response = await upload();
    expect(response.status).toBe(503);
    expect(supabase.rows).toMatchObject([
      { status: 'failed', error: 'The job could not be queued. Please try again.' },
    ]);
    expect(supabase.files.size).toBe(0);
    expect(redis.entries.size).toBe(0);
    expect(printed()).toContain('enqueue failed');
    expect(printed()).not.toContain(GEMINI_KEY);
    expect(printed()).not.toContain('pw@');
  });
});

describe('worker wake-up', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const runAfterTasks = () => Promise.all(afterTasks.map((task) => task()));

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  it('calls WORKER_WAKE_URL after a successful upload', async () => {
    vi.stubEnv('WORKER_WAKE_URL', 'https://worker.test/');
    fetchMock.mockResolvedValue(new Response('ok'));
    await upload();
    expect(fetchMock).not.toHaveBeenCalled(); // only once the response is sent
    await runAfterTasks();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('https://worker.test/', expect.anything());
    expect(redis.entries.has(WAKE_COOLDOWN_KEY)).toBe(true); // so polls don't ping as well
  });

  it('does nothing without the variable', async () => {
    await upload();
    await runAfterTasks();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores a cold start that outlasts the timeout, and logs other errors', async () => {
    vi.stubEnv('WORKER_WAKE_URL', 'https://worker.test/');
    fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    expect((await upload()).status).toBe(202);
    await runAfterTasks();
    expect(printed()).not.toContain('wake-up failed');

    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await runAfterTasks();
    expect(printed()).toContain('wake-up failed');
  });
});
