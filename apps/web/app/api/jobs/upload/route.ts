import { randomUUID } from 'node:crypto';
import { NextResponse, after } from 'next/server';
import { getRequestUser } from '@ingestio/lib/api/auth';
import {
  BYOK_TTL_SECONDS,
  assertByokConfigured,
  deleteApiKey,
  storeApiKey,
} from '@ingestio/lib/byok';
import { STORAGE_BUCKET, deleteJobFiles } from '@ingestio/lib/job-files';
import { enforceUploadRateLimit } from '@ingestio/lib/rate-limit';
import { enqueueExtraction, getWebRedis, isQueueFull } from '@ingestio/lib/queue/docQueue';
import { sanitizeMessage } from '@ingestio/lib/sanitize';
import { getSupabaseAdmin } from '@ingestio/lib/supabase/admin';
import { wakeWorkerForUpload } from '@ingestio/lib/worker-wake';
import {
  FILE_TOO_LARGE_MESSAGE,
  GEMINI_KEY_HEADER,
  MAX_UPLOAD_BYTES,
  UNFINISHED_STATUSES,
  geminiApiKeySchema,
} from '@ingestio/shared';
import type { UploadJobResponse } from '@ingestio/shared';
import type { SupabaseClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The file limit plus room for the multipart boundaries and part headers. */
const MAX_BODY_BYTES = MAX_UPLOAD_BYTES + 64 * 1024;
/** Jobs one user may have waiting or running at once. */
const MAX_UNFINISHED_JOBS = 3;

const errorResponse = (error: string, status: number) => NextResponse.json({ error }, { status });

/**
 * POST /api/jobs/upload
 *
 * Multipart body: { file: <PDF, up to 4 MB> }
 * Headers:
 *   Authorization: Bearer <supabase-access-token>
 *   x-gemini-api-key: <the user's own Gemini key>
 *
 * 202 { job_id, status: 'pending' } on success (job is now queued).
 */
export async function POST(request: Request): Promise<NextResponse> {
  const supabase = getSupabaseAdmin();

  const user = await getRequestUser(supabase, request.headers);
  if (user instanceof NextResponse) return user;

  // Reject what the headers already rule out, before reading the body.
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
    return errorResponse(FILE_TOO_LARGE_MESSAGE, 413);
  }
  const keyHeader = request.headers.get(GEMINI_KEY_HEADER);
  if (!keyHeader) return errorResponse(`missing "${GEMINI_KEY_HEADER}" header`, 400);
  const parsedKey = geminiApiKeySchema.safeParse(keyHeader);
  if (!parsedKey.success) return errorResponse('Gemini API key is malformed', 400);
  const apiKey = parsedKey.data;

  /** Every log line in this route goes through here, so the key can't leak. */
  const logError = (message: string, err: unknown) =>
    console.error(`[upload] ${message}: ${sanitizeMessage(err, [apiKey])}`);

  try {
    assertByokConfigured();
  } catch (err) {
    logError('configuration', err);
    return errorResponse('server is not configured for uploads', 500);
  }

  const rateLimited = await enforceUploadRateLimit(request, user.id);
  if (rateLimited) return rateLimited;

  try {
    const refusal = await checkCapacity(supabase, user.id);
    if (refusal) return refusal;
  } catch (err) {
    logError('capacity check failed', err);
    return errorResponse('Uploads are temporarily unavailable. Please try again.', 503);
  }

  let file: File | string | null;
  try {
    const body = await readBody(request, MAX_BODY_BYTES);
    if (!body) return errorResponse(FILE_TOO_LARGE_MESSAGE, 413);
    const form = await new Response(body, {
      headers: { 'content-type': request.headers.get('content-type') ?? '' },
    }).formData();
    file = form.get('file');
  } catch {
    return errorResponse('invalid multipart body', 400);
  }

  if (!(file instanceof File)) {
    return errorResponse('missing "file" field (multipart/form-data)', 400);
  }
  if (file.size === 0) return errorResponse('file is empty', 400);
  if (file.size > MAX_UPLOAD_BYTES) return errorResponse(FILE_TOO_LARGE_MESSAGE, 413);

  // The content decides, not the client's file name or MIME type.
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return errorResponse('file is not a valid PDF (missing %PDF- magic bytes)', 400);
  }

  // Storage keys never include the client's file name (prevents path
  // traversal and overwrites).
  const jobId = randomUUID();
  const storagePath = `${user.id}/${jobId}.pdf`;

  // The row comes first, so that every file has a row to find it by. Whatever goes
  // wrong from here on, the worker's sweep can finish the job and delete the file.
  const { error: insertError } = await supabase
    .from('jobs')
    .insert({ id: jobId, user_id: user.id, status: 'pending', payload_url: storagePath });
  if (insertError) {
    logError(`insert failed for job ${jobId}`, insertError);
    return errorResponse('failed to create job', 500);
  }

  const failJob = async (message: string) => {
    const { error } = await supabase
      .from('jobs')
      .update({ status: 'failed', error: message })
      .eq('id', jobId);
    if (error) logError(`could not mark job ${jobId} as failed`, error);
  };

  const { error: uploadError } = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(storagePath, bytes, { contentType: 'application/pdf', upsert: false });
  if (uploadError) {
    logError(`storage upload failed for job ${jobId}`, uploadError);
    await failJob('The file could not be stored. Please try again.');
    return errorResponse('failed to store file', 500);
  }

  try {
    // Store the key first: a fast worker could pick the job up immediately.
    await storeApiKey(getWebRedis(), jobId, apiKey);
    await enqueueExtraction({
      jobId,
      userId: user.id,
      bucket: STORAGE_BUCKET,
      storagePath,
      mimeType: 'application/pdf',
    });
  } catch (err) {
    // Fail the row rather than leave the job stuck in `pending`.
    logError(`enqueue failed for job ${jobId}`, err);
    await failJob('The job could not be queued. Please try again.');
    await deleteJobFiles(supabase, STORAGE_BUCKET, [{ jobId, storagePath }]).catch(
      (deleteError: unknown) => logError(`could not remove the file of job ${jobId}`, deleteError),
    );
    await deleteApiKey(getWebRedis(), jobId).catch((deleteError: unknown) =>
      logError(`could not delete the key of job ${jobId}, it will expire`, deleteError),
    );
    return errorResponse('failed to enqueue job', 503);
  }

  after(wakeWorkerForUpload);

  const body: UploadJobResponse = { job_id: jobId, status: 'pending' };
  return NextResponse.json(body, { status: 202 });
}

/**
 * Turn an upload away when too much work is already waiting, before storing any of
 * it. Uploads sent at the same moment can get past the user limit together, but the
 * rate limit bounds how many. Throws when either count can't be read.
 */
async function checkCapacity(
  supabase: SupabaseClient,
  userId: string,
): Promise<NextResponse | null> {
  // An older job can't finish, because its key has expired. Don't count it, or a
  // stranded one would lock the user out until the worker's sweep.
  const since = new Date(Date.now() - BYOK_TTL_SECONDS * 1000).toISOString();
  const { data, error } = await supabase
    .from('jobs')
    .select('id')
    .eq('user_id', userId)
    .in('status', UNFINISHED_STATUSES)
    .gt('created_at', since)
    .limit(MAX_UNFINISHED_JOBS);
  if (error) throw new Error(error.message);
  if (data.length >= MAX_UNFINISHED_JOBS) {
    return errorResponse(
      `You already have ${MAX_UNFINISHED_JOBS} jobs in progress. Wait for one to finish, then try again.`,
      429,
    );
  }
  if (await isQueueFull()) {
    return errorResponse('Too many documents are waiting. Please try again in a few minutes.', 503);
  }
  return null;
}

/**
 * Read the body, or return null once it exceeds `maxBytes`. A chunked request has
 * no Content-Length, so the header check alone can't bound memory use.
 */
async function readBody(
  request: Request,
  maxBytes: number,
): Promise<Buffer<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Returning early cancels the stream.
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
