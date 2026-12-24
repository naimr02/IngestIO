import { randomUUID } from 'node:crypto';
import type IORedis from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BYOK_TTL_SECONDS,
  assertByokConfigured,
  byokRedisKey,
  decryptApiKey,
  deleteApiKey,
  encryptApiKey,
  loadApiKey,
  storeApiKey,
} from '@ingestio/lib/byok';
import { PermanentJobError } from '@ingestio/lib/errors';
import { redactError, sanitizeMessage } from '@ingestio/lib/sanitize';
import { FakeRedis, GEMINI_KEY, newByokSecret } from './helpers';

const jobId = randomUUID();

beforeEach(() => vi.stubEnv('BYOK_ENCRYPTION_KEY', newByokSecret()));
afterEach(() => vi.unstubAllEnvs());

describe('encryption', () => {
  it('round-trips, and uses a new IV every time', () => {
    const first = encryptApiKey(jobId, GEMINI_KEY);
    expect(decryptApiKey(jobId, first)).toBe(GEMINI_KEY);
    expect(encryptApiKey(jobId, GEMINI_KEY)).not.toBe(first);
  });

  it('does not contain the key', () => {
    const sealed = Buffer.from(encryptApiKey(jobId, GEMINI_KEY), 'base64');
    expect(sealed.includes(GEMINI_KEY)).toBe(false);
  });

  it('is bound to its job', () => {
    const sealed = encryptApiKey(jobId, GEMINI_KEY);
    expect(() => decryptApiKey(randomUUID(), sealed)).toThrow();
  });

  it('detects tampering in every part', () => {
    const sealed = Buffer.from(encryptApiKey(jobId, GEMINI_KEY), 'base64');
    for (const index of [0, 12, sealed.length - 1]) {
      const copy = Buffer.from(sealed);
      copy[index]! ^= 1;
      expect(() => decryptApiKey(jobId, copy.toString('base64'))).toThrow();
    }
  });

  it('rejects a truncated authentication tag', () => {
    const sealed = Buffer.from(encryptApiKey(jobId, GEMINI_KEY), 'base64');
    expect(() => decryptApiKey(jobId, sealed.subarray(0, 20).toString('base64'))).toThrow();
  });

  it.each([
    ['missing', ''],
    ['too short', Buffer.alloc(16).toString('base64')],
    ['not base64', 'change-me'],
  ])('refuses a secret that is %s', (_label, secret) => {
    vi.stubEnv('BYOK_ENCRYPTION_KEY', secret);
    expect(() => assertByokConfigured()).toThrow('BYOK_ENCRYPTION_KEY');
    expect(() => encryptApiKey(jobId, GEMINI_KEY)).toThrow('BYOK_ENCRYPTION_KEY');
  });
});

describe('Redis entry', () => {
  const setup = () => {
    const fake = new FakeRedis();
    return { fake, redis: fake as unknown as IORedis };
  };

  it('is encrypted, expires, and can be read back until deleted', async () => {
    const { fake, redis } = setup();
    await storeApiKey(redis, jobId, GEMINI_KEY);

    expect(fake.set).toHaveBeenCalledWith(
      byokRedisKey(jobId),
      expect.not.stringContaining(GEMINI_KEY),
      'EX',
      BYOK_TTL_SECONDS,
    );
    await expect(loadApiKey(redis, jobId)).resolves.toBe(GEMINI_KEY);

    await deleteApiKey(redis, jobId);
    expect(fake.entries.size).toBe(0);
  });

  it('fails permanently when it is gone', async () => {
    const error = await loadApiKey(setup().redis, jobId).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(PermanentJobError);
    expect(error).toMatchObject({ userMessage: expect.stringContaining('expired') });
  });

  it('fails permanently when the worker has another secret', async () => {
    const { redis } = setup();
    await storeApiKey(redis, jobId, GEMINI_KEY);
    vi.stubEnv('BYOK_ENCRYPTION_KEY', newByokSecret());
    await expect(loadApiKey(redis, jobId)).rejects.toBeInstanceOf(PermanentJobError);
  });

  it('lets a Redis error through, so the job is retried', async () => {
    const { fake, redis } = setup();
    fake.get.mockRejectedValue(new Error('Connection is closed.'));
    await expect(loadApiKey(redis, jobId)).rejects.not.toBeInstanceOf(PermanentJobError);
  });
});

describe('redaction', () => {
  it('removes exact values that match no known pattern', () => {
    expect(sanitizeMessage(`x ${GEMINI_KEY}`)).toContain(GEMINI_KEY);
    expect(sanitizeMessage(`x ${GEMINI_KEY} y ${GEMINI_KEY}`, [GEMINI_KEY])).toBe(
      'x <redacted> y <redacted>',
    );
  });

  it('cleans the message and stack but keeps the class', () => {
    const error = redactError(new PermanentJobError(`bad key ${GEMINI_KEY}`), [GEMINI_KEY]);
    expect(error).toBeInstanceOf(PermanentJobError);
    expect(`${error.message}${error.stack}`).not.toContain(GEMINI_KEY);
  });

  it('handles errors with a read-only message, and values that are not errors', () => {
    const domException = new DOMException(`timeout ${GEMINI_KEY}`, 'TimeoutError');
    expect(redactError(domException, [GEMINI_KEY]).message).toBe('timeout <redacted>');
    expect(redactError(GEMINI_KEY, [GEMINI_KEY]).message).toBe('<redacted>');
  });
});
