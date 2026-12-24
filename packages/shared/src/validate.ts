/**
 * Runtime validation for data crossing the queue boundary.
 *
 * BullMQ payloads are plain JSON — nothing stops a corrupt or hand-crafted
 * payload from being processed. Validators here fail fast (before enqueue,
 * before extraction) and pair with `UnrecoverableJobError`
 * so a bad payload fails the job immediately instead of burning retries.
 */

import type { ExtractJobData } from './types';

/** Thrown by every validator when the payload is malformed. */
export class PayloadValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayloadValidationError';
  }
}

/**
 * Error whose `name` matches BullMQ's unrecoverable sentinel: when a processor
 * throws it, BullMQ moves the job straight to `failed` without retries — the
 * right behaviour for a payload that can never succeed.
 */
export class UnrecoverableJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnrecoverableError';
  }
}

function assertObject(input: unknown, label: string): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new PayloadValidationError(`${label} must be an object`);
  }
  return input as Record<string, unknown>;
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new PayloadValidationError(`${field} must be a non-empty string`);
  }
  return value;
}

function assertOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return assertNonEmptyString(value, field);
}

/** Validate a `doc.extract` payload; returns the normalized value or throws. */
export function validateExtractJobData(input: unknown): ExtractJobData {
  const data = assertObject(input, 'extract job payload');
  return {
    jobId: assertNonEmptyString(data.jobId, 'jobId'),
    userId: assertNonEmptyString(data.userId, 'userId'),
    bucket: assertNonEmptyString(data.bucket, 'bucket'),
    storagePath: assertNonEmptyString(data.storagePath, 'storagePath'),
    mimeType: assertOptionalString(data.mimeType, 'mimeType'),
    fileName: assertOptionalString(data.fileName, 'fileName'),
  };
}
