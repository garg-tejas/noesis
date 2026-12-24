-- Migration: Close tenant-isolation gaps left by the default grants and early policies.
-- Every statement here is covered by tests/database.test.mjs. Safe to run more than once.

-- 1) 002 let anyone, including the anon role, insert any profile row. The signup
--    trigger is SECURITY DEFINER, so it does not need a permissive policy.
drop policy if exists "Users can insert their own profile during signup" on public.profiles;
drop policy if exists "Users can insert their own profile" on public.profiles;
create policy "Users can insert their own profile"
  on public.profiles for insert
  with check (auth.uid() = id);

-- 2) A contradiction could reference another user's entries: the policy checked
--    only its own user_id. Composite keys make that unrepresentable.
delete from public.contradictions c
where not exists (select 1 from public.knowledge_entries e where e.id = c.item1_id and e.user_id = c.user_id)
   or not exists (select 1 from public.knowledge_entries e where e.id = c.item2_id and e.user_id = c.user_id);

alter table public.contradictions drop constraint if exists contradictions_item1_owner_fkey;
alter table public.contradictions drop constraint if exists contradictions_item2_owner_fkey;
alter table public.knowledge_entries drop constraint if exists knowledge_entries_id_user_id_key;
alter table public.knowledge_entries add constraint knowledge_entries_id_user_id_key unique (id, user_id);
alter table public.contradictions
  add constraint contradictions_item1_owner_fkey foreign key (item1_id, user_id)
    references public.knowledge_entries (id, user_id) on delete cascade,
  add constraint contradictions_item2_owner_fkey foreign key (item2_id, user_id)
    references public.knowledge_entries (id, user_id) on delete cascade;

-- 3) The encrypted Substack session is never readable through the public API, not
--    even by its owner. Writes go through the server with the service role.
drop policy if exists "Users can manage their own Substack integration" on public.substack_integrations;
drop policy if exists "Users can view their own Substack integration" on public.substack_integrations;
create policy "Users can view their own Substack integration"
  on public.substack_integrations for select
  using (auth.uid() = user_id);

revoke all on public.substack_integrations from anon, authenticated;
grant select (id, user_id, remote_handle, sync_likes, sync_saves, status, last_synced_at, last_error, created_at, updated_at)
  on public.substack_integrations to authenticated;
revoke all on public.substack_sync_events from anon, authenticated;
grant select on public.substack_sync_events to authenticated;
revoke all on public.substack_gemini_requests from anon, authenticated;

-- 4) Supabase default privileges grant EXECUTE to anon and authenticated directly,
--    so 008's "revoke from public" left the global Gemini quota callable by any user.
revoke all on function public.reserve_substack_gemini_request(uuid) from public, anon, authenticated;
grant execute on function public.reserve_substack_gemini_request(uuid) to service_role;

-- 5) Distilled notes keep their shape even when written straight to the table.
--    NOT VALID: existing rows are left alone, new and updated rows are checked.
alter table public.knowledge_entries drop constraint if exists knowledge_entries_distilled_shape_check;
alter table public.knowledge_entries add constraint knowledge_entries_distilled_shape_check check (
  coalesce(
    jsonb_typeof(distilled -> 'core_ideas') = 'array'
    and jsonb_typeof(distilled -> 'actionables') = 'array'
    and jsonb_typeof(distilled -> 'tags') = 'array'
    and jsonb_typeof(distilled -> 'context') = 'string'
    and case when jsonb_typeof(distilled -> 'quality_score') = 'number'
          then (distilled ->> 'quality_score')::numeric between 0 and 100
          else false end,
    false)
) not valid;
