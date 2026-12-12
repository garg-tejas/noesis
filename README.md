# Noesis

![Noesis demo](.github/assets/demo.webp)

**A personal knowledge base that distils tweets, blog posts, Substack and YouTube into structured notes, then checks them against each other for contradictions.**

Next.js 16 (App Router) · React 19 · TypeScript · Supabase (Postgres, Auth, RLS) · Gemini via `@google/genai` · Zod · Tailwind · Vercel

![Contradiction detection example](.github/assets/contradiction.png)

_Entry 1: [Tips on writing your first research](https://letters.lossfunk.com/p/tips-on-writing-your-first-research). Entry 2: [From an idea to an ML paper in under](https://letters.lossfunk.com/p/from-an-idea-to-an-ml-paper-in-under)._

## Features

- **Distillation:** core ideas, context, actionables, tags and a 0-100 quality score from raw text or a YouTube URL, validated against a Zod schema before it is stored.
- **Retrieval:** server-side search with pagination and filters on source type, tags and quality.
- **Contradiction review:** conflicting claims across entries, each backed by verbatim quotes from the source text.
- **Substack sync:** connects a Substack session and ingests liked and saved posts on a cron schedule, with per-event retry and Gemini quota tracking.

## Contradiction pipeline

1. **Candidate planning** (`lib/contradiction-candidates.ts`): pure and deterministic, with no model dependency. Only pairs whose tags match after trimming and case-folding are scheduled, so there is no all-pairs comparison. An entry can sit in several topic batches, so a bridge entry does not hide pairs from its second topic. Limits are 1,000 pairs, 8 batches and 20 entries per batch, and deterministic ID ordering picks the same subset on every request.
2. **Batched model calls:** results outside a batch's schedule, self-pairs and reversed duplicates are discarded. A malformed upstream response fails its batch instead of passing as "no conflicts".
3. **Evidence verification** (`lib/contradiction-evidence.ts`): the model must quote each entry's source excerpt (first 6,000 characters). Quotes are accepted only when they are an exact substring of the correct excerpt and long enough. Invented, paraphrased or out-of-excerpt quotes are rejected, and accepted ones carry exact offsets.
4. **Coverage reporting:** the response carries candidate, analysed, skipped and failed pair counts plus the limits in force, and `coverage.complete` is set only when every scheduled batch succeeded.
5. **Portable review packet:** one click downloads JSON with source excerpts, SHA-256 hashes of the source and the excerpt, revalidated quote offsets, coverage, and the configured model alias.
6. **Canonical persistence:** pairs are stored with `item1_id < item2_id`, deduplicated in the service layer and backed by a SQL uniqueness constraint.

## API

| Endpoint | Purpose |
| --- | --- |
| `POST /api/distill` | Structured extraction from raw content |
| `GET /api/entries` | Search, filters, pagination |
| `POST /api/contradictions` | Contradiction analysis with coverage and evidence |
| `GET /api/contradictions/recent` | Recent stored contradictions |
| `GET /api/stats` | Quality, source and tag analytics |
| `GET /api/dashboard` | Entries and stats in one response |
| `/api/integrations/substack/*` | Connect, sync, and retry failed sync events |
| `GET /api/cron/substack-sync` | Scheduled sync, protected by `CRON_SECRET` |

- Every route authenticates against Supabase and validates input with Zod.
- Errors share one `{ error, code, details? }` shape. 500 responses carry fixed messages and the cause goes to structured logs.
- The AI-heavy routes have fixed-window rate limits keyed by user and client IP, with `Retry-After` headers.
- Upstream timeouts return `504` and upstream failures return `503`.

## Client behaviour

The contradiction modal uses an abortable request lifecycle (`lib/request-lifecycle.ts`). A discarded Strict Mode effect never sends a request, and closing or replacing a selection suppresses stale responses.

## Quality gates

```bash
pnpm lint && pnpm exec tsc --noEmit && pnpm test
```

35 tests run offline with Node's built-in runner and need no credentials, network or model calls. They cover candidate planning, evidence validation, review output filtering, the request lifecycle and the rate limiter. CI runs lint, type-check, the tests and `pnpm audit --prod`.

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
lib/                planning, evidence checks, rate limiting, request lifecycle, Supabase clients
services/           Gemini, storage, Substack sync
components/         dashboard, contradiction modal, ingestion
scripts/            ordered SQL migrations
tests/              offline tests
```
