import { NextRequest, NextResponse } from "next/server"
import { AIServiceError, findContradictions } from "@/services/geminiService"
import {
  getEntriesByIdsForUser,
  saveContradictionsForUser,
} from "@/services/storageService"
import { createClient } from "@/lib/supabase/server"
import { contradictionsRequestSchema } from "@/lib/validations"
import type { KnowledgeEntry } from "@/types"
import { errorResponse } from "@/lib/api/errors"
import { enforceRateLimit } from "@/lib/api/enforce-rate-limit"
import { positiveIntEnv } from "@/lib/env"
import { createRouteLogger } from "@/lib/api/server-log"
import { createContradictionReview } from "@/lib/contradiction-evidence"
import { fetchTensionLedger } from "@/lib/server/tension-ledger"

const CONTRADICTION_RATE_LIMIT_MAX_REQUESTS = positiveIntEnv("CONTRADICTION_RATE_LIMIT_MAX_REQUESTS", 5)
const CONTRADICTION_RATE_LIMIT_WINDOW_MS = positiveIntEnv("CONTRADICTION_RATE_LIMIT_WINDOW_MS", 300_000)

/** The tension ledger: stored contradictions, their quotes and the reader's verdicts. */
export async function GET() {
  const log = createRouteLogger("/api/contradictions")
  const supabaseClient = await createClient()
  const { data: { user }, error: authError } = await supabaseClient.auth.getUser()
  if (authError || !user) return errorResponse(401, "UNAUTHORIZED", "Authentication required")
  try {
    return NextResponse.json(await fetchTensionLedger(supabaseClient, user.id))
  } catch (error) {
    log.error("ledger.failed", error, { userId: user.id })
    return errorResponse(500, "INTERNAL_ERROR", "Failed to load tracked tensions")
  }
}

export async function POST(request: NextRequest) {
  const log = createRouteLogger("/api/contradictions")
  log.info("request.received")

  const supabaseClient = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabaseClient.auth.getUser()

  if (authError || !user) {
    log.warn("auth.failed", { durationMs: log.elapsedMs() })
    return errorResponse(401, "UNAUTHORIZED", "Authentication required")
  }

  const limited = await enforceRateLimit({
    namespace: "api:contradictions",
    userId: user.id,
    request,
    limit: CONTRADICTION_RATE_LIMIT_MAX_REQUESTS,
    windowMs: CONTRADICTION_RATE_LIMIT_WINDOW_MS,
    message: "Too many contradiction analysis requests. Please wait before retrying.",
    log,
  })
  if (limited) return limited

  try {
    const apiKey = process.env.GEMINI_API_KEY

    if (!apiKey) {
      log.error("config.missing_gemini_api_key", "GEMINI_API_KEY is not configured", {
        userId: user.id,
        durationMs: log.elapsedMs(),
      })
      return errorResponse(500, "CONFIG_ERROR", "GEMINI_API_KEY is not configured")
    }

    let body: unknown
    try {
      body = await request.json()
    } catch {
      log.warn("request.bad_json", {
        userId: user.id,
        durationMs: log.elapsedMs(),
      })
      return errorResponse(400, "BAD_REQUEST", "Malformed JSON body")
    }

    const parseResult = contradictionsRequestSchema.safeParse(body)
    if (!parseResult.success) {
      const flattenedErrors = parseResult.error.flatten()
      const receivedEntriesCount = Array.isArray((body as { entryIds?: unknown[] })?.entryIds)
        ? (body as { entryIds?: unknown[] }).entryIds!.length
        : 0
      log.warn("request.validation_failed", {
        userId: user.id,
        receivedEntriesCount,
        durationMs: log.elapsedMs(),
      })
      
      return errorResponse(
        400,
        "VALIDATION_FAILED",
        "Validation failed",
        flattenedErrors
      )
    }

    const { entryIds } = parseResult.data
    const uniqueEntryIds = Array.from(new Set(entryIds))
    const entries = await getEntriesByIdsForUser(
      uniqueEntryIds,
      user.id,
      supabaseClient
    )

    if (entries.length !== uniqueEntryIds.length) {
      log.warn("ownership.failed", {
        userId: user.id,
        requestedEntries: uniqueEntryIds.length,
        accessibleEntries: entries.length,
        durationMs: log.elapsedMs(),
      })
      return errorResponse(
        403,
        "FORBIDDEN",
        "One or more entries are inaccessible for this user"
      )
    }

    const entriesMap = new Map<string, KnowledgeEntry>()
    entries.forEach((entry) => {
      entriesMap.set(entry.id, entry)
    })

    const { contradictions, coverage, scheduledEntryIds } = await findContradictions(
      entries,
      apiKey
    )

    const validContradictions = contradictions.filter(
      (contradiction) =>
        contradiction.item1_id !== contradiction.item2_id &&
        entriesMap.has(contradiction.item1_id) &&
        entriesMap.has(contradiction.item2_id)
    )
    const droppedContradictions = contradictions.length - validContradictions.length

    // Only the entries that reached the model, which keeps the packet bounded for large libraries.
    const configuredModel = process.env.NEXT_PUBLIC_GEMINI_MODEL || "gemini-3-flash-preview"
    const review = await createContradictionReview(
      scheduledEntryIds.map((id) => entriesMap.get(id)!), validContradictions, coverage, { configuredModel }
    )

    const persistence = await saveContradictionsForUser(
      validContradictions,
      user.id,
      supabaseClient,
      configuredModel
    )

    log.info("request.succeeded", {
      userId: user.id,
      requestedEntries: uniqueEntryIds.length,
      modelContradictions: contradictions.length,
      returnedContradictions: validContradictions.length,
      persistedCreated: persistence.created,
      persistedSkipped: persistence.skipped,
      droppedContradictions,
      analyzedPairs: coverage.analyzedPairs,
      skippedPairs: coverage.skippedPairs,
      failedPairs: coverage.failedPairs,
      durationMs: log.elapsedMs(),
    })

    return NextResponse.json({
      contradictions: validContradictions,
      coverage,
      review,
      persistence: {
        created: persistence.created,
        skipped: persistence.skipped,
        dropped: droppedContradictions,
      },
    })
  } catch (error) {
    log.error("request.failed", error, {
      userId: user.id,
      durationMs: log.elapsedMs(),
    })
    if (error instanceof AIServiceError) {
      if (error.code === "UPSTREAM_TIMEOUT") {
        return errorResponse(504, "UPSTREAM_TIMEOUT", "AI processing timed out. Please try again.")
      }
      return errorResponse(503, "UPSTREAM_ERROR", "AI service is temporarily unavailable. Please try again.")
    }
    return errorResponse(
      500,
      "INTERNAL_ERROR",
      "Failed to analyze contradictions"
    )
  }
}
