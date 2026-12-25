/**
 * Job failures carry two messages: `message` is the detail for the worker log,
 * `userMessage` is what gets saved to `jobs.error` and shown in the browser.
 */

import { UnrecoverableError } from 'bullmq';

const DEFAULT_USER_MESSAGE = 'Extraction failed. Please try uploading the document again.';

/**
 * A failure worth retrying. `maxAttempts` lowers the queue's limit for failures that
 * will probably repeat, since every attempt spends the user's quota.
 */
export class JobError extends Error {
  constructor(
    message: string,
    readonly userMessage: string = DEFAULT_USER_MESSAGE,
    readonly maxAttempts: number = Infinity,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** A failure that would repeat on every attempt. BullMQ fails the job at once. */
export class PermanentJobError extends UnrecoverableError {
  constructor(
    message: string,
    readonly userMessage: string = DEFAULT_USER_MESSAGE,
  ) {
    super(message);
  }
}

/** The text that is safe to show to the user, whatever was thrown. */
export function getUserMessage(err: unknown): string {
  return err instanceof JobError || err instanceof PermanentJobError
    ? err.userMessage
    : DEFAULT_USER_MESSAGE;
}
