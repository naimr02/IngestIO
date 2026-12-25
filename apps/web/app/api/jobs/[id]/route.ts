import { NextResponse, after } from 'next/server';
import { getRequestUserId } from '@ingestio/lib/api/auth';
import { JOB_COLUMNS, toJobStatusResponse } from '@ingestio/lib/api/jobs';
import { getSupabaseAdmin } from '@ingestio/lib/supabase/admin';
import { isStale, wakeWorkerForStaleJob } from '@ingestio/lib/worker-wake';
import { jobIdSchema } from '@ingestio/shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/jobs/[id]
 *
 * Auth: Authorization: Bearer <supabase-access-token>
 * Returns the live row (progress is written by the worker on every step), or
 * 404 when the job doesn't exist / belongs to another user.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  if (!jobIdSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'invalid job id' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  const userId = await getRequestUserId(supabase, request.headers);
  if (userId instanceof NextResponse) return userId;

  const { data: job, error } = await supabase
    .from('jobs')
    .select(JOB_COLUMNS)
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    console.error(`[jobs] fetch failed for job ${id}: ${error.message}`);
    return NextResponse.json({ error: 'failed to fetch job' }, { status: 500 });
  }
  if (!job) {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }

  if (isStale(job)) after(wakeWorkerForStaleJob);

  return NextResponse.json(toJobStatusResponse(job));
}
