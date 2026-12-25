import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiRateLimitError, GeminiUnavailableError } from '@ingestio/lib/gemini/client';
import {
  MAX_WAITING_JOBS,
  RATE_LIMIT_MAX_DELAY_MS,
  backoffStrategy,
  enqueueExtraction,
  isQueueFull,
} from '@ingestio/lib/queue/docQueue';
import { extractJobDataSchema } from '@ingestio/shared';
import type { ExtractJobData } from '@ingestio/shared';

const queue = vi.hoisted(() => ({ add: vi.fn(), getWaitingCount: vi.fn(), on: vi.fn() }));
vi.mock('bullmq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('bullmq')>()),
  Queue: vi.fn(function Queue() {
    return queue;
  }),
}));
vi.mock('ioredis', () => ({
  default: vi.fn(function IORedis() {
    return { on: vi.fn() };
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const validExtract: ExtractJobData = {
  jobId: randomUUID(),
  userId: randomUUID(),
  bucket: 'documents',
  storagePath: 'u1/invoice.pdf',
  mimeType: 'application/pdf',
};

describe('extractJobDataSchema', () => {
  it('accepts a valid payload, with or without the MIME type', () => {
    expect(extractJobDataSchema.parse(validExtract)).toEqual(validExtract);
    const { jobId, userId, bucket, storagePath } = validExtract;
    const minimal = { jobId, userId, bucket, storagePath };
    expect(extractJobDataSchema.parse(minimal)).toEqual(minimal);
  });

  it('strips unknown properties, so a key can’t slip into the queue', () => {
    expect(extractJobDataSchema.parse({ ...validExtract, apiKey: 'secret' })).toEqual(validExtract);
  });

  it.each([
    ['null', null],
    ['a string', 'nope'],
    ['an array', [validExtract]],
    ['an empty jobId', { ...validExtract, jobId: '' }],
    ['a jobId that is not a UUID', { ...validExtract, jobId: 'job-1' }],
    ['a missing userId', { ...validExtract, userId: undefined }],
    ['a non-string bucket', { ...validExtract, bucket: 42 }],
    ['a blank storagePath', { ...validExtract, storagePath: '   ' }],
  ])('rejects %s', (_label, payload) => {
    expect(extractJobDataSchema.safeParse(payload).success).toBe(false);
  });
});

it('enqueueExtraction rejects an invalid payload before touching Redis', async () => {
  // UPSTASH_REDIS_URL is not set here, so reaching Redis would fail differently.
  await expect(enqueueExtraction({ userId: 'u1' } as ExtractJobData)).rejects.toThrow('jobId');
});

describe('backoffStrategy', () => {
  const delays = (err: Error) => [1, 2].map((attempt) => backoffStrategy(attempt, 'custom', err));

  it.each([
    ['other failures', new Error('boom'), [2_000, 4_000], [2_000, 4_000]],
    ['an unavailable Gemini', new GeminiUnavailableError('503'), [15_000, 60_000], [18_000, 72_000]],
    ['a 429', new GeminiRateLimitError('429'), [60_000, 120_000], [72_000, 144_000]],
    ['a 429 with a wait', new GeminiRateLimitError('429', 34_500), [34_500, 34_500], [41_400, 41_400]],
    ['a 429 with no wait at all', new GeminiRateLimitError('429', 0), [2_000, 2_000], [2_400, 2_400]],
  ])('waits after %s, with up to 20% jitter', (_label, err, shortest, longest) => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    expect(delays(err)).toEqual(shortest);
    random.mockReturnValue(1);
    expect(delays(err)).toEqual(longest);
  });

  it('never waits longer than 5 minutes, so the key can’t expire', () => {
    const daily = new GeminiRateLimitError('429', 12 * 60 * 60_000);
    expect(delays(daily)).toEqual([RATE_LIMIT_MAX_DELAY_MS, RATE_LIMIT_MAX_DELAY_MS]);
  });
});

describe('the queue as web requests use it', () => {
  it('is full once enough jobs are waiting', async () => {
    vi.stubEnv('UPSTASH_REDIS_URL', 'redis://redis.test');
    queue.getWaitingCount.mockResolvedValueOnce(MAX_WAITING_JOBS - 1);
    expect(await isQueueFull()).toBe(false);
    queue.getWaitingCount.mockResolvedValueOnce(MAX_WAITING_JOBS);
    expect(await isQueueFull()).toBe(true);
  });

  it('gives up after 5 seconds when Redis hangs', async () => {
    vi.stubEnv('UPSTASH_REDIS_URL', 'redis://redis.test');
    vi.useFakeTimers();
    const never = new Promise(() => undefined);
    queue.add.mockReturnValue(never);
    queue.getWaitingCount.mockReturnValue(never);
    const checks = Promise.all([
      expect(enqueueExtraction(validExtract)).rejects.toThrow('timed out'),
      expect(isQueueFull()).rejects.toThrow('timed out'),
    ]);
    await vi.advanceTimersByTimeAsync(5_000);
    await checks;
  });
});
