# Noesis

![Noesis demo](.github/assets/demo.webp)

**A personal AI knowledge curation platform with contradiction intelligence.**

Noesis turns scattered tweets, blogs, and videos into structured knowledge you can retrieve quickly and challenge for contradictions.

### Example: Contradiction

![Contradiction detection example](.github/assets/contradiction.png)

_Entry 1: [Tips on writing your first research](https://letters.lossfunk.com/p/tips-on-writing-your-first-research). Entry 2: [From an idea to an ML paper in under](https://letters.lossfunk.com/p/from-an-idea-to-an-ml-paper-in-under)._

## Quick Start

```bash
git clone https://github.com/garg-tejas/noesis.git
cd noesis
pnpm install

cp .env.local.example .env.local
# add Supabase + Gemini values

# run SQL files in scripts/ using Supabase SQL editor (in order)

pnpm dev
```

Open `http://localhost:3000`.

## Problem

Saving content is easy. Building reliable understanding is hard.

Read-later workflows usually fail because:

- high-value signal is buried in low-value content
- stored knowledge is hard to retrieve when needed
- contradictory claims accumulate silently

## What Noesis Does

- **AI Distillation:** Extracts core ideas, context, actionables, and quality scores (0-100) from Twitter threads, blog posts, and YouTube videos
- **Smart Retrieval:** Server-side search across all entries with filters for source type, tags, and quality threshold
- **Contradiction Intelligence:** Analyzes semantically related entries (grouped by tags) and surfaces conflicting claims with explanations
- **Personal Layer:** Favorite entries, add notes, and track contradiction timeline in your knowledge base

## Core API

| Endpoint                   | Purpose                                                |
| -------------------------- | ------------------------------------------------------ |
| `POST /api/distill`        | Extract structured knowledge from raw content          |
| `GET /api/entries`         | Server-side search, filters, and pagination            |
| `POST /api/contradictions` | Analyze entries for conflicting claims                 |
| `GET /api/stats`           | Dashboard analytics (quality, sources, tags)           |
| `GET /api/dashboard`       | Single response: entries + stats (dashboard bootstrap) |

All endpoints enforce auth + input validation.

## Technical Highlights

- Contradiction detection algorithm: avoids expensive all-pairs comparison by pre-grouping entries with shared tags, then filters out self-references and invalid pairs before sending to Gemini.
- Server-side search with pagination: query params are validated in `GET /api/entries`, then filtered by search text, tags, source, and quality.
- Rate limiting on AI-heavy routes: fixed-window limits on `/api/distill` and `/api/contradictions` keyed by user + client IP.
- Canonicalized persistence: contradiction pairs are normalized (`item1_id < item2_id`), deduped in service logic, and reinforced with SQL uniqueness constraints.

## Tech Stack

- **Framework:** Next.js 16 (App Router), React 19, TypeScript
- **Data + Security:** Supabase Postgres, Supabase Auth, RLS-enabled core tables
- **AI:** Google GenAI (Gemini)
- **UI + Deploy:** Tailwind CSS, Radix UI, Vercel

## Limitations

- Contradiction detection still requires human judgment to validate claims
- Quality scores depend on model prompt quality and can drift
- Optimized for personal use (single-user); not designed for team collaboration yet
- No PDF or academic paper ingestion (text/YouTube only)

## What I Learned

- The hard part is not just generating summaries; it is preserving retrieval quality as the dataset grows.
- Contradiction detection becomes noisy and expensive without strong pre-filtering before model calls — naive all-pairs comparison on 100 entries would cost 4,950 API calls; tag-based grouping reduces this to ~50.
- AI-backed write paths need idempotency primitives (canonical ordering + dedupe) to keep persistence clean.
- Reliability comes from boundaries: schema validation, timeout/retry handling, and route-level throttling.

### Contradiction comparison coverage

Contradiction analysis now schedules explicit pairs whose tags match after trimming and case normalization. Empty tags and substring matches do not qualify. An entry can appear in several batches, so a bridge entry with two topics no longer hides candidate pairs from the second topic. Every scheduled pair is assigned once; response pairs outside that batch's schedule, including self-pairs, are discarded, and reversed duplicates are collapsed.

Each analysis schedules at most 1,000 candidate pairs across 8 batches with at most 20 entries per batch. Existing Gemini retries still apply to each batch; the eight-batch cap is not an eight-HTTP-attempt cap. When a limit is reached, deterministic ID ordering chooses the same subset on repeated requests. The API returns `coverage` alongside `contradictions`, including candidate/analyzed/skipped/failed pair counts, analyzed entries, and limits. `coverage.complete` means all shared-tag candidates were checked successfully, not that every possible pair in the knowledge base was checked or that the model cannot miss conflicts. A malformed or empty upstream response is a failed batch; successful empty lists are accepted as no potential conflicts returned. If all scheduled batches fail, the API returns an error rather than an empty success.

The comparison modal displays coverage and partial failures. API clients can submit smaller entry sets to check omitted candidates. The dashboard currently submits all loaded entries and has no subset selector; rerunning that scan does not automatically resume. There is no measured recall guarantee.

### Source-grounded review

New analysis includes at most the first 6,000 characters of each stored `rawText`. Both entries in a candidate pair must have source text; sources without it (including URL-only video entries) are counted as unavailable instead of silently using their summaries as evidence. The model must return verbatim passages from each corresponding excerpt. Server-side exact substring checks reject missing, invented, paraphrased, too-short, or out-of-excerpt quotes. Responses include source entry IDs, exact offsets, quote text, and excerpt/source lengths. The modal shows matched passages and identifies incomplete source coverage and rejected evidence.

Quote matching proves only that text occurs in a stored source snapshot; it does not establish logical contradiction, author reliability, truth, or current webpage content. Original source context, dates, assumptions and scope still need review. A genuine conflict may be rejected when its evidence lies beyond the excerpt or the model changes whitespace. No model accuracy was measured as part of this implementation.

Evidence spans are currently returned for the active analysis only. Existing contradiction persistence stores descriptions and pair IDs, not immutable source snapshots or evidence. Historical records are not relabeled as source-verified; durable provenance needs a separate schema migration and review workflow. No database migration was applied.

The active review now offers **Download review JSON**, including zero-finding and partial scans. This saves a local packet with the server-captured source excerpts, source and excerpt SHA-256 hashes, entry URLs/tags, revalidated quote offsets, scan coverage, generation time, and configured model alias. Sources are sorted by entry ID and capped at the same 6,000-character limit used for analysis. Offsets count JavaScript UTF-16 code units; hashes cover UTF-8 text. The full-source hash identifies omitted content but does not preserve it. The provider's resolved model revision is unknown, and the packet is not a signed or independently attested record. Downloaded excerpts may contain your private saved text. This adds portable evidence without changing database persistence or reconstructing evidence for historical records.

The modal uses one stable selection effect and an abortable request lifecycle. Strict-mode discarded effects do not send duplicate requests; closing or replacing a selection suppresses stale responses.

Run deterministic planner and output-filter checks without credentials, network, or model calls (Node 24+):

```sh
node --test tests/contradiction-candidates.test.mjs tests/request-lifecycle.test.mjs tests/contradiction-evidence.test.mjs tests/contradiction-review.test.mjs
```
