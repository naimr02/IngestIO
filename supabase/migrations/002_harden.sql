-- ============================================================================
-- IngestIO — migration 002: hardening
--
--   1. jobs: signed-in users can only read their own rows. Before this they could
--      insert, update and delete them, and so forge `status` and `result_json`.
--      Every write now goes through the API routes and the worker, which use the
--      service-role key.
--   2. webhooks: dropped. The feature was removed.
--   3. storage: a private bucket that enforces the upload limits by itself.
--
-- BEFORE RUNNING IT ON A DATABASE WITH DATA, check the webhooks table:
--
--     select count(*) from public.webhooks;
--
-- The migration stops, changing nothing, if that table has rows. When you are sure
-- they are not needed, delete them and run it again:
--
--     delete from public.webhooks;
--
-- Dropping the table can't be undone.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. jobs — read-only for users
-- ---------------------------------------------------------------------------
drop policy if exists "jobs: users select own" on public.jobs;
drop policy if exists "jobs: users insert own" on public.jobs;
drop policy if exists "jobs: users update own" on public.jobs;
drop policy if exists "jobs: users delete own" on public.jobs;

-- `(select auth.uid())` is evaluated once per statement instead of once per row.
create policy "jobs: users select own" on public.jobs
    for select to authenticated using ((select auth.uid()) = user_id);

-- RLS alone would already block the writes. Revoking the grants means a policy
-- added by mistake can't reopen them, and covers TRUNCATE, which ignores RLS.
revoke all on public.jobs from anon, authenticated;
grant select on public.jobs to authenticated;
-- Explicit, because Supabase is phasing out automatic grants on public tables.
grant select, insert, update, delete on public.jobs to service_role;

-- The only list query is "my latest jobs"; status lookups use the primary key.
drop index if exists public.jobs_user_id_idx;
drop index if exists public.jobs_status_created_at_idx;
drop index if exists public.jobs_created_at_idx;
create index if not exists jobs_user_id_created_at_idx
    on public.jobs (user_id, created_at desc);

comment on column public.jobs.error is
    'Failure message shown to the user. The detail is only in the worker log.';

-- ---------------------------------------------------------------------------
-- 2. webhooks — dropped, along with its policies, index and trigger
-- ---------------------------------------------------------------------------
do $$
declare
    has_rows boolean;
begin
    if to_regclass('public.webhooks') is not null then
        execute 'select exists (select 1 from public.webhooks)' into has_rows;
        if has_rows then
            raise exception 'public.webhooks still has rows'
                using hint = 'Delete them first if they are not needed. See the top of 002_harden.sql.';
        end if;
    end if;
end;
$$;

drop table if exists public.webhooks;

-- ---------------------------------------------------------------------------
-- 3. storage — private bucket, PDFs only, 4 MB (MAX_UPLOAD_BYTES)
--
-- There are no policies on storage.objects, so users can't reach the files
-- directly. If SUPABASE_STORAGE_BUCKET is not `documents`, change the name here.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 4194304, array['application/pdf'])
on conflict (id) do update
    set public = excluded.public,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

commit;
