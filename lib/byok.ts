/**
 * IngestIO — bring-your-own Gemini key.
 *
 * The user's key travels from the upload route to the worker in its own Redis
 * entry, never in the BullMQ payload (stored in plain text and kept for days) and
 * never in Postgres. It is encrypted with AES-256-GCM using the job ID as
 * additional authenticated data, so an entry copied to another job won't decrypt.
 *
 * The worker deletes the entry when the job completes or finally fails. The TTL
 * covers a worker that dies first.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type IORedis from 'ioredis';
import { PermanentJobError } from '@ingestio/lib/errors';

/** Must outlast the rate-limit retries (~3 min), a cold start and queue time. */
export const BYOK_TTL_SECONDS = 60 * 60;

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

type ByokRedis = Pick<IORedis, 'set' | 'get' | 'del'>;

export const byokRedisKey = (jobId: string): string => `ingestio:byok:${jobId}`;

function getSecret(): Buffer {
  const secret = Buffer.from(process.env.BYOK_ENCRYPTION_KEY ?? '', 'base64');
  if (secret.byteLength !== 32) {
    throw new Error('BYOK_ENCRYPTION_KEY must be 32 bytes in base64 — see .env.example');
  }
  return secret;
}

/** Throws when the encryption secret is missing or malformed. */
export function assertByokConfigured(): void {
  getSecret();
}

/** Returns base64 of `iv || tag || ciphertext`. */
export function encryptApiKey(jobId: string, apiKey: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, getSecret(), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(jobId));
  const ciphertext = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

/** Throws when the entry was tampered with, or sealed for another job or secret. */
export function decryptApiKey(jobId: string, sealed: string): string {
  const data = Buffer.from(sealed, 'base64');
  const decipher = createDecipheriv(ALGORITHM, getSecret(), data.subarray(0, IV_BYTES), {
    authTagLength: TAG_BYTES,
  });
  decipher.setAAD(Buffer.from(jobId));
  decipher.setAuthTag(data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([
    decipher.update(data.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString('utf8');
}

export async function storeApiKey(redis: ByokRedis, jobId: string, apiKey: string): Promise<void> {
  await redis.set(byokRedisKey(jobId), encryptApiKey(jobId, apiKey), 'EX', BYOK_TTL_SECONDS);
}

/** Throws `PermanentJobError` when the entry is gone or unreadable: a retry can't fix either. */
export async function loadApiKey(redis: ByokRedis, jobId: string): Promise<string> {
  const sealed = await redis.get(byokRedisKey(jobId));
  if (sealed === null) {
    throw new PermanentJobError(
      `the key of job ${jobId} is missing or expired`,
      'Your Gemini API key expired before the job ran. Please upload the document again.',
    );
  }
  try {
    return decryptApiKey(jobId, sealed);
  } catch {
    throw new PermanentJobError(
      `could not decrypt the key of job ${jobId}; is BYOK_ENCRYPTION_KEY the same on web and worker?`,
      'Your Gemini API key could not be read. Please upload the document again.',
    );
  }
}

export async function deleteApiKey(redis: ByokRedis, jobId: string): Promise<void> {
  await redis.del(byokRedisKey(jobId));
}
