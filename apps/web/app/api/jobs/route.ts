import { NextResponse } from 'next/server';
import { getRequestUserId } from '@ingestio/lib/api/auth';
import { JOB_COLUMNS, toJobStatusResponse } from '@ingestio/lib/api/jobs';
import { getSupabaseAdmin } from '@ingestio/lib/supabase/admin';
import type { JobListResponse } from '@ingestio/shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_JOBS = 10;

/**
 * GET /api/jobs
 *
 * Auth: Authorization: Bearer <supabase-access-token>
 * Returns the caller's most recent jobs, newest first.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const supabase = getSupabaseAdmin();
  const userId = await getRequestUserId(supabase, request.headers);
  if (!userId) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { data, error } = await supabase
    .from('jobs')
    .select(JOB_COLUMNS)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(MAX_JOBS);

  if (error) {
    console.error(`[jobs] list failed: ${error.message}`);
    return NextResponse.json({ error: 'failed to list jobs' }, { status: 500 });
  }

  const body: JobListResponse = { jobs: data.map(toJobStatusResponse) };
  return NextResponse.json(body);
}
