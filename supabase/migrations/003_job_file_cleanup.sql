-- ============================================================================
-- IngestIO — migration 003: job file clean-up
--
-- Records when a job's PDF was deleted, so that the worker's sweep
-- (workers/sweeper.ts) can find the ones that were left behind.
--
-- APPLY THIS BEFORE DEPLOYING the web app or the worker that came with it. The
-- earlier code ignores the new column, so it keeps working in between.
--
-- Every existing row starts out unmarked. The first sweep therefore goes through all
-- finished jobs once, and deletes any PDF that is still in storage.
-- ============================================================================

begin;

alter table public.jobs add column if not exists file_deleted_at timestamptz;

comment on column public.jobs.file_deleted_at is
    'When the PDF was deleted from storage. Null while it may still be there.';

-- Holds only the rows whose PDF is still to be deleted, so it stays small.
create index if not exists jobs_file_not_deleted_idx
    on public.jobs (created_at) where file_deleted_at is null;

-- Deleting the PDF is not a change to the job. Without this condition the first sweep
-- would move `updated_at`, which the page shows as "Last update", on every old job.
drop trigger if exists jobs_set_updated_at on public.jobs;
create trigger jobs_set_updated_at
    before update on public.jobs
    for each row
    when (new.file_deleted_at is not distinct from old.file_deleted_at)
    execute function public.set_updated_at();

commit;
