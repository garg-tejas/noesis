# Noesis

![Noesis demo](.github/assets/demo.webp)

**A personal knowledge base that distils tweets, blog posts, Substack and YouTube into structured notes, then checks them against each other for contradictions.**

Most note apps store what you read. Noesis asks where your sources disagree, and shows the exact passages behind each conflict. A language model proposes each conflict; ordinary code checks the evidence; you give the verdict.

**[Live demo](https://use-noesis.vercel.app/)** · [Architecture](#architecture) · [Engineering highlights](#engineering-highlights) · [Evaluation](#evaluation) · [Security](#security)

[![CI](https://github.com/garg-tejas/noesis/actions/workflows/ci.yml/badge.svg)](https://github.com/garg-tejas/noesis/actions/workflows/ci.yml)

Next.js 16 (App Router) · React 19 · TypeScript · Supabase (Postgres, pgvector, Auth, RLS) · Gemini via `@google/genai` · Zod · Tailwind · Vercel

![Contradiction detection example](.github/assets/contradiction.png)

_Entry 1: [Tips on writing your first research](https://letters.lossfunk.com/p/tips-on-writing-your-first-research). Entry 2: [From an idea to an ML paper in under](https://letters.lossfunk.com/p/from-an-idea-to-an-ml-paper-in-under)._

## Engineering highlights

- **6.6x more comparisons for the same model budget.** For 100 entries on one topic, the batch planner now fits 1,000 pairs into 8 model calls where the original packing fitted 151. Across 1,000 random libraries it never scheduled fewer pairs (`pnpm eval`).
- **No quote, no finding.** Every conflict must cite both sources word for word. In the offline check, all 20 genuine quote pairs pass and all 360 tampered ones are rejected.
- **Tenant isolation is tested in Postgres, not assumed.** The test suite applies the real migrations to an in-process Postgres and attacks them as another user, as an anonymous caller and as the row's owner.
- **Hybrid search in one SQL function.** Full-text and vector rankings are merged with reciprocal rank fusion, under row level security, and search falls back to keywords when the embedding API is down.
- **100 tests, no credentials.** Route handlers run end to end against real SQL. Only the Supabase HTTP layer and the Gemini SDK are replaced.

## Features

- **Distillation:** core ideas, context, actionables, tags and a 0-100 quality score from raw text or a YouTube URL, validated against a Zod schema before it is stored.
- **Retrieval:** server-side search with pagination and filters on source type, tags and quality.
- **Search by meaning:** finds ideas that use different words from your query, and says whether each result matched by keywords, by meaning or by both.
- **Contradiction review:** conflicting claims across entries, each backed by verbatim quotes from the source text.
- **Tension ledger:** every stored conflict with its quotes. Mark it as a real conflict, compatible or not useful, and Noesis reports the detector's precision on your own library. A new scan never overwrites a verdict.
- **Substack sync:** connects a Substack session and ingests liked and saved posts on a cron schedule, with per-event retry and Gemini quota tracking.

## Architecture

```mermaid
flowchart LR
  A[Tweet, blog, Substack, YouTube] --> B[Gemini distillation]
  B --> C{Zod schema}
  C -->|valid| D[(Postgres + RLS)]
  C -->|malformed| X[Retry, then 503]
  D --> E[Hybrid search<br/>full text + pgvector + RRF]
  D --> F[Candidate planner<br/>no model]
  F --> G[Batched Gemini calls]
  G --> H{Verbatim quote check}
  H -->|both quotes match| I[(Tension ledger)]
  H -->|no match| Y[Rejected and counted]
  I --> J[Human verdict<br/>and precision]
```

## Contradiction pipeline

1. **Candidate planning** (`lib/contradiction-candidates.ts`): pure and deterministic, with no model dependency. Only pairs whose tags match after trimming and case-folding are scheduled, so there is no all-pairs comparison. An entry can sit in several topic batches, so a bridge entry does not hide pairs from its second topic. Limits are 1,000 pairs, 8 batches and 20 entries per batch, and deterministic ID ordering picks the same subset on every request. A batch of 20 entries can hold 190 pairs, so each batch is grown greedily by adding the entry that brings the most unscheduled pairs.
2. **Batched model calls:** results outside a batch's schedule, self-pairs and reversed duplicates are discarded. A malformed upstream response fails its batch instead of passing as "no conflicts". Three batches run at a time under one time budget, and results keep batch order.
3. **Evidence verification** (`lib/contradiction-evidence.ts`): the model must quote each entry's source excerpt (first 6,000 characters). Quotes are accepted only when they are an exact substring of the correct excerpt and long enough. Invented, paraphrased or out-of-excerpt quotes are rejected, as is one identical passage offered for both sides, and accepted ones carry exact offsets.
4. **Coverage reporting:** the response carries candidate, analysed, skipped and failed pair counts plus the limits in force, and `coverage.complete` is set only when every candidate pair was checked and no proposed conflict was rejected.
5. **Portable review packet:** one click downloads JSON with source excerpts, SHA-256 hashes of the source and the excerpt, revalidated quote offsets, coverage, and the configured model alias.
6. **Canonical persistence:** pairs are stored with `item1_id < item2_id`, deduplicated in the service layer and backed by a SQL uniqueness constraint. A pair is stored once even if the model words the conflict differently on the next run.

## Hybrid search

`search_entries_hybrid` (`scripts/012_hybrid_search.sql`, with the topic filter added in `013`) ranks a user's entries twice, by `ts_rank_cd` over a weighted full-text index and by cosine distance over 768-dimension embeddings, then adds `1 / (60 + rank)` from each list.

- **Exact vector scan, on purpose.** An approximate index picks neighbours across all tenants and applies the user filter afterwards, so a small library can lose its own best matches. Filtering by user first keeps recall at 100% and is cheap at personal-library size.
- **Self-healing index.** Entries without a vector are embedded in the background after a save, a sync or a search. Changing the embedding model re-indexes, because vectors from different models are never compared.

## Security

| Risk | Control |
| --- | --- |
| Reading or linking another user's data | Row level security on every table. Composite foreign keys make a cross-tenant contradiction impossible to store. |
| Stored Substack session | AES-256-GCM with the owner's ID as authenticated data, so a ciphertext copied to another account will not decrypt. The column is not readable through the public API, even by its owner. |
| SSRF through article URLs | HTTPS only, public addresses only, and every redirect checked again. The check runs inside the socket's DNS lookup, which closes DNS rebinding. |
| Prompt injection from saved text | Instructions and source text travel separately, output must match a schema, and a finding needs verbatim quotes from the right source. This limits the damage; it cannot make a model immune. |
| Runaway model cost | Rate limits shared across serverless instances through an atomic Postgres upsert, a global Gemini quota, and a lease so two syncs cannot pay for one article twice. |

## Evaluation

```bash
pnpm eval                              # planner and quote checks: offline, runs in CI
GEMINI_API_KEY=... pnpm eval:model     # precision, recall, F1 and prompt-injection results
```

| Entries on one topic | Candidate pairs | Original packing | Current planner |
| ---: | ---: | ---: | ---: |
| 50 | 1,225 | 149 | **1,000** |
| 100 | 4,950 | 151 | **1,000** |
| 200 | 19,900 | 152 | **1,000** |

`evals/dataset.mjs` holds 20 synthetic labelled pairs: clear contradictions, near misses that are compatible in context, and texts that try to instruct the model. `pnpm eval:model` runs the production pipeline on them, reports Wilson 95% intervals, and keeps API outages apart from wrong answers.

## API

| Endpoint | Purpose |
| --- | --- |
| `POST /api/distill` | Structured extraction from raw content |
| `GET /api/entries` | Search, filters, pagination |
| `POST /api/entries` | Validate and store a note, then index it |
| `GET /api/search` | Hybrid search by keywords and meaning |
| `POST /api/contradictions` | Contradiction analysis with coverage and evidence |
| `GET /api/contradictions` | Tension ledger with verdict counts and precision |
| `PATCH /api/contradictions/:id` | Record a verdict |
| `GET /api/contradictions/recent` | Recent stored contradictions |
| `GET /api/stats` | Quality, source and tag analytics |
| `GET /api/dashboard` | Entries and stats in one response |
| `/api/integrations/substack/*` | Connect, sync, and retry failed sync events |
| `GET /api/cron/substack-sync` | Scheduled sync, protected by `CRON_SECRET` |

- Every route authenticates against Supabase and validates input with Zod. The cron route uses `CRON_SECRET` instead. One test calls all 18 handlers without a session and expects `401`.
- Errors share one `{ error, code, details? }` shape. 500 responses carry fixed messages and the cause goes to structured logs.
- The AI-heavy routes have fixed-window rate limits keyed by user and client IP, with `Retry-After` headers. A second limit per user lives in Postgres, so it holds across instances and changing IPs.
- Upstream timeouts return `504` and upstream failures return `503`.

## Client behaviour

The contradiction modal uses an abortable request lifecycle (`lib/request-lifecycle.ts`). A discarded Strict Mode effect never sends a request, and closing or replacing a selection suppresses stale responses.

## Quality gates

```bash
pnpm lint && pnpm exec tsc --noEmit && pnpm test
```

100 tests run offline with Node's built-in runner and need no credentials, network or model calls. They cover candidate planning, evidence validation, review output filtering, the request lifecycle and the rate limiter, plus the route handlers, Substack sync, SSRF guard, session encryption and every SQL migration on an in-process Postgres ([PGlite](https://pglite.dev)). CI runs lint, type-check, the tests, the offline evaluation, a production build and `pnpm audit --prod`.

## Setup

```bash
pnpm install
cp .env.local.example .env.local   # Supabase and Gemini values
# run scripts/*.sql in the Supabase SQL editor, in order
pnpm dev                           # http://localhost:3000
```

## Layout

```
app/api/            route handlers
lib/                planning, evidence checks, safe fetch, rate limiting, request lifecycle, Supabase clients
services/           Gemini, embeddings, storage, Substack sync
components/         dashboard, contradiction modal, search, ingestion
scripts/            ordered SQL migrations
evals/              labelled pairs, offline and model evaluation
tests/              offline tests
```
