import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GeminiRateLimitError } from '@ingestio/lib/gemini/client';
import { backoffStrategy, enqueueExtraction } from '@ingestio/lib/queue/docQueue';
import { extractJobDataSchema } from '@ingestio/shared';
import type { ExtractJobData } from '@ingestio/shared';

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

it('backs off for longer when rate limited', () => {
  const delays = (err: Error) => [1, 2].map((attempt) => backoffStrategy(attempt, 'custom', err));
  expect(delays(new Error('boom'))).toEqual([2_000, 4_000]);
  expect(delays(new GeminiRateLimitError('429'))).toEqual([60_000, 120_000]);
});
