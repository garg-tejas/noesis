import { NextRequest, NextResponse } from "next/server"
import { AIServiceError, findContradictions } from "@/services/geminiService"
import {
  getEntriesByIdsForUser,
  saveContradictionsForUser,
} from "@/services/storageService"
import { createClient } from "@/lib/supabase/server"
import { contradictionsRequestSchema } from "@/lib/validations"
import { aiErrorResponse, errorResponse } from "@/lib/api/errors"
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
  const { data: { user }, error: authError } = await supabaseClient.auth.getUser()
  if (authError || !user) return errorResponse(401, "UNAUTHORIZED", "Authentication required")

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

    const body: unknown = await request.json().catch(() => null)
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
    const entries = await getEntriesByIdsForUser(entryIds, user.id, supabaseClient)

    if (entries.length !== entryIds.length) {
      log.warn("ownership.failed", {
        userId: user.id,
        requestedEntries: entryIds.length,
        accessibleEntries: entries.length,
        durationMs: log.elapsedMs(),
      })
      return errorResponse(
        403,
        "FORBIDDEN",
        "One or more entries are inaccessible for this user"
      )
    }

    const entriesMap = new Map(entries.map((entry) => [entry.id, entry]))
    const { contradictions, coverage, scheduledEntryIds } = await findContradictions(
      entries,
      apiKey
    )

    // Only the entries that reached the model, which keeps the packet bounded for large libraries.
    const configuredModel = process.env.NEXT_PUBLIC_GEMINI_MODEL || "gemini-3-flash-preview"
    const review = await createContradictionReview(
      scheduledEntryIds.map((id) => entriesMap.get(id)!), contradictions, coverage, { configuredModel }
    )

    const persistence = await saveContradictionsForUser(
      contradictions,
      user.id,
      supabaseClient,
      configuredModel
    )

    log.info("request.succeeded", {
      userId: user.id,
      requestedEntries: entryIds.length,
      returnedContradictions: contradictions.length,
      persistedCreated: persistence.created,
      persistedSkipped: persistence.skipped,
      analyzedPairs: coverage.analyzedPairs,
      skippedPairs: coverage.skippedPairs,
      failedPairs: coverage.failedPairs,
      durationMs: log.elapsedMs(),
    })

    return NextResponse.json({
      contradictions,
      coverage,
      review,
      persistence,
    })
  } catch (error) {
    log.error("request.failed", error, {
      userId: user.id,
      durationMs: log.elapsedMs(),
    })
    if (error instanceof AIServiceError) return aiErrorResponse(error)
    return errorResponse(
      500,
      "INTERNAL_ERROR",
      "Failed to analyze contradictions"
    )
  }
}
