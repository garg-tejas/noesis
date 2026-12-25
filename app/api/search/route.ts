import { after, NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { readTagParams, semanticSearchQuerySchema } from "@/lib/validations"
import { hybridSearchForUser } from "@/services/storageService"
import { EMBEDDING_MODEL, embedTexts, indexMissingEntries } from "@/services/embeddingService"
import { errorResponse } from "@/lib/api/errors"
import { enforceRateLimit } from "@/lib/api/enforce-rate-limit"
import { positiveIntEnv } from "@/lib/env"
import { createRouteLogger } from "@/lib/api/server-log"
import type { SemanticSearchResult } from "@/types"

export async function GET(request: NextRequest) {
  const log = createRouteLogger("/api/search")
  const supabaseClient = await createClient()
  const { data: { user }, error: authError } = await supabaseClient.auth.getUser()
  if (authError || !user) return errorResponse(401, "UNAUTHORIZED", "Authentication required")

  const params = request.nextUrl.searchParams
  const parsed = semanticSearchQuerySchema.safeParse({
    q: params.get("q") ?? "",
    limit: params.get("limit") ?? undefined,
    sourceFilter: params.get("sourceFilter") ?? undefined,
    minQualityScore: params.get("minQualityScore") ?? undefined,
    selectedTags: readTagParams(params),
  })
  if (!parsed.success) return errorResponse(400, "VALIDATION_FAILED", "Invalid search", parsed.error.flatten())

  const limited = await enforceRateLimit({
    namespace: "api:search", userId: user.id, request, log,
    limit: positiveIntEnv("SEARCH_RATE_LIMIT_MAX_REQUESTS", 30),
    windowMs: positiveIntEnv("SEARCH_RATE_LIMIT_WINDOW_MS", 60_000),
    message: "Too many searches. Please wait before retrying.",
  })
  if (limited) return limited

  try {
    const { q, limit, sourceFilter, minQualityScore, selectedTags } = parsed.data
    const apiKey = process.env.GEMINI_API_KEY
    let embedding: number[] | null = null
    if (apiKey) {
      try {
        embedding = (await embedTexts([q], "RETRIEVAL_QUERY", apiKey, 0))[0]
      } catch (error) {
        // Search still works without the model, on keywords alone.
        log.error("search.embedding_failed", error, { userId: user.id })
      }
    }

    const results = await hybridSearchForUser(
      { query: q, embedding, embeddingModel: EMBEDDING_MODEL, sourceFilter, minQualityScore, selectedTags, limit },
      user.id, supabaseClient
    )
    if (apiKey && embedding) {
      after(async () => {
        try {
          const indexed = await indexMissingEntries(supabaseClient, user.id, apiKey)
          if (indexed) log.info("search.indexed", { userId: user.id, indexed })
        } catch (error) {
          log.error("search.index_failed", error, { userId: user.id })
        }
      })
    }

    log.info("request.succeeded", { userId: user.id, resultCount: results.length, durationMs: log.elapsedMs() })
    return NextResponse.json({ mode: embedding ? "hybrid" : "lexical", results } satisfies SemanticSearchResult)
  } catch (error) {
    log.error("request.failed", error, { userId: user.id, durationMs: log.elapsedMs() })
    return errorResponse(500, "INTERNAL_ERROR", "Search failed")
  }
}
