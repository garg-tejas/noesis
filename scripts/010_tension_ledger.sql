-- Migration: Turn stored contradictions into a reviewable ledger.
-- One row per entry pair, with the quotes that justified it and a human verdict.

alter table public.contradictions
  add column if not exists evidence jsonb,
  add column if not exists configured_model text,
  add column if not exists verdict text not null default 'open',
  add column if not exists reviewed_at timestamp with time zone;

alter table public.contradictions drop constraint if exists contradictions_verdict_check;
alter table public.contradictions add constraint contradictions_verdict_check
  check (verdict in ('open', 'confirmed', 'compatible', 'dismissed'));

-- 004 was unique per (pair, description). A model rewords its description on every
-- run, so repeat scans still stacked up rows. Fold them into the earliest row
-- (keeping each distinct wording) before enforcing one row per pair.
with folded as (
  select user_id, item1_id, item2_id,
         (array_agg(id order by created_at, id))[1] as keep_id,
         string_agg(description, E'\n' order by created_at, id) as description
  from public.contradictions
  group by user_id, item1_id, item2_id
  having count(*) > 1
), updated as (
  update public.contradictions c set description = f.description
  from folded f where c.id = f.keep_id
  returning c.id
)
delete from public.contradictions c using folded f
where c.user_id = f.user_id and c.item1_id = f.item1_id and c.item2_id = f.item2_id and c.id <> f.keep_id;

drop index if exists public.contradictions_user_pair_description_uniq;
drop index if exists public.contradictions_user_pair_idx;
create unique index if not exists contradictions_user_pair_uniq
  on public.contradictions (user_id, item1_id, item2_id);
create index if not exists contradictions_user_verdict_idx
  on public.contradictions (user_id, verdict, created_at desc);

-- Reviewers can change the verdict and nothing else.
drop policy if exists "Users can review their own contradictions" on public.contradictions;
create policy "Users can review their own contradictions"
  on public.contradictions for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
revoke update on public.contradictions from anon, authenticated;
grant update (verdict, reviewed_at) on public.contradictions to authenticated;
