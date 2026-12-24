-- Migration: Rate-limit state shared by every serverless instance.
-- The in-process limiter only sees the requests that reach its own instance.

create table if not exists public.rate_limit_buckets (
  namespace text not null,
  key text not null,
  count integer not null,
  reset_at timestamp with time zone not null,
  primary key (namespace, key)
);

alter table public.rate_limit_buckets enable row level security;
revoke all on public.rate_limit_buckets from anon, authenticated;

-- One upsert, so concurrent requests serialise on the row and cannot both take the last slot.
create or replace function public.consume_rate_limit(
  p_namespace text, p_key text, p_limit integer, p_window_ms integer
)
returns table (allowed boolean, remaining integer, retry_after_seconds integer)
language sql
security definer
set search_path = public
as $$
  insert into public.rate_limit_buckets as b (namespace, key, count, reset_at)
  values (p_namespace, p_key, 1, now() + make_interval(secs => p_window_ms / 1000.0))
  on conflict (namespace, key) do update set
    count = case when b.reset_at <= now() then 1 else least(b.count + 1, p_limit + 1) end,
    reset_at = case when b.reset_at <= now() then excluded.reset_at else b.reset_at end
  returning b.count <= p_limit,
            greatest(p_limit - b.count, 0),
            greatest(ceil(extract(epoch from b.reset_at - now()))::integer, 1);
$$;

-- Service role only: a caller who could pick the window could reset their own bucket.
revoke all on function public.consume_rate_limit(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, text, integer, integer) to service_role;
