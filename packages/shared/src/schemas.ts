/** Zod schemas for data that crosses a trust boundary: HTTP, Redis and Gemini. */

import * as z from 'zod';
import { GEMINI_KEY_PATTERN } from './limits';

/** PK of a `jobs` row. */
export const jobIdSchema = z.uuid();

const nonBlank = z.string().refine((value) => value.trim().length > 0, 'must not be blank');

/**
 * Payload of a `doc.extract` job. BullMQ stores it in Redis as plain text, so it
 * must never carry the user's Gemini key. Unknown properties are stripped.
 */
export const extractJobDataSchema = z.object({
  /** Also used to derive the BullMQ jobId, for idempotency. */
  jobId: jobIdSchema,
  /** `guid`, not `uuid`: Supabase user IDs need not be RFC 9562 compliant. */
  userId: z.guid(),
  bucket: nonBlank,
  /** Object path within the bucket (mirrored in `jobs.payload_url`). */
  storagePath: nonBlank,
  mimeType: nonBlank.optional(),
});
export type ExtractJobData = z.infer<typeof extractJobDataSchema>;

/** A Gemini API key. */
export const geminiApiKeySchema = z.string().trim().regex(GEMINI_KEY_PATTERN);

/**
 * Text from Gemini, without the characters that Postgres rejects in `jsonb`: NUL and
 * unpaired surrogates. `overwrite` leaves the JSON Schema below unchanged.
 */
const extractedText = z.string().overwrite((value) => value.replace(/[\0\p{Surrogate}]/gu, ''));

/** Shape Gemini must return. Values stay strings so amounts keep their format. */
export const extractionResultSchema = z.object({
  document_type: extractedText.describe('Kind of document, e.g. "invoice", "contract", "resume".'),
  summary: extractedText.describe('One or two sentences describing the document.'),
  fields: z
    .array(
      z.object({
        name: extractedText.describe('snake_case field name, e.g. "invoice_number".'),
        value: extractedText.describe('Value as printed; dates in ISO 8601.'),
      }),
    )
    .describe('Key facts in the document. Empty if there are none.'),
  line_items: z
    .array(
      z.object({
        description: extractedText,
        quantity: extractedText.nullable(),
        unit_price: extractedText.nullable(),
        amount: extractedText.nullable(),
      }),
    )
    .describe('Rows of an itemised table. Empty if there are none.'),
});
export type ExtractionResult = z.infer<typeof extractionResultSchema>;

/** `extractionResultSchema` as JSON Schema, for Gemini's structured output. */
export function extractionResultJsonSchema(): Record<string, unknown> {
  const schema: Record<string, unknown> = z.toJSONSchema(extractionResultSchema);
  delete schema.$schema; // not in the subset of JSON Schema that Gemini documents
  return schema;
}
