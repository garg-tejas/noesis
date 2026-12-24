-- Migration: Hybrid retrieval. Postgres full-text search and pgvector similarity,
-- merged with reciprocal rank fusion. Works lexically until embeddings are filled in.

create schema if not exists extensions;
create extension if not exists vector with schema extensions;

alter table public.knowledge_entries
  add column if not exists embedding extensions.vector(768),
  add column if not exists embedding_model text,
  add column if not exists search_vector tsvector generated always as (
    setweight(to_tsvector('english'::regconfig, distilled), 'A')
    || setweight(to_tsvector('english'::regconfig, coalesce(author, '') || ' ' || coalesce(user_notes, '')), 'B')
    || setweight(to_tsvector('english'::regconfig, left(coalesce(raw_text, ''), 100000)), 'D')
  ) stored;

create index if not exists knowledge_entries_search_vector_idx
  on public.knowledge_entries using gin (search_vector);

-- There is deliberately no HNSW/IVFFlat index. An approximate index picks its
-- neighbours across all tenants and only then applies the user filter, so a small
-- library can lose its own best matches. Filtering by user first and scanning that
-- user's vectors exactly has perfect recall and is cheap at personal-library size.

-- SECURITY INVOKER: row level security applies to the caller as usual.
create or replace function public.search_entries_hybrid(
  p_query text,
  p_embedding extensions.vector(768) default null,
  p_embedding_model text default null,
  p_source text default null,
  p_min_quality numeric default 0,
  p_limit integer default 20
)
returns table (id uuid, score double precision, lexical_rank integer, semantic_rank integer, similarity double precision)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with scoped as (
    select e.id, e.search_vector, e.embedding, e.embedding_model
    from public.knowledge_entries e
    where e.user_id = auth.uid()
      and (p_source is null or e.source_type = p_source)
      and e.distilled -> 'quality_score' >= to_jsonb(p_min_quality)
  ), lexical as (
    select s.id, row_number() over (order by ts_rank_cd(s.search_vector, q) desc, s.id)::integer as rank
    from scoped s, websearch_to_tsquery('english'::regconfig, p_query) q
    where s.search_vector @@ q
    order by rank limit 50
  ), semantic as (
    select s.id, 1 - (s.embedding <=> p_embedding) as similarity,
           row_number() over (order by s.embedding <=> p_embedding, s.id)::integer as rank
    from scoped s
    where p_embedding is not null and s.embedding is not null and s.embedding_model = p_embedding_model
    order by rank limit 50
  )
  select coalesce(l.id, s.id),
         (coalesce(1.0 / (60 + l.rank), 0) + coalesce(1.0 / (60 + s.rank), 0))::double precision as score,
         l.rank, s.rank, s.similarity
  from lexical l full outer join semantic s on s.id = l.id
  order by score desc, 1
  limit least(greatest(p_limit, 1), 50);
$$;

revoke all on function public.search_entries_hybrid(text, extensions.vector, text, text, numeric, integer) from public, anon;
grant execute on function public.search_entries_hybrid(text, extensions.vector, text, text, numeric, integer) to authenticated, service_role;
