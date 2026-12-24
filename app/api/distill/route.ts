import { NextRequest, NextResponse } from "next/server"
import { AIServiceError, distillContent } from "@/services/geminiService"
import { distillRequestSchema } from "@/lib/validations"
import { createClient } from "@/lib/supabase/server"
import { errorResponse } from "@/lib/api/errors"
import { enforceRateLimit } from "@/lib/api/enforce-rate-limit"
import { positiveIntEnv } from "@/lib/env"
import { createRouteLogger } from "@/lib/api/server-log"

const DISTILL_RATE_LIMIT_MAX_REQUESTS = positiveIntEnv("DISTILL_RATE_LIMIT_MAX_REQUESTS", 12)
const DISTILL_RATE_LIMIT_WINDOW_MS = positiveIntEnv("DISTILL_RATE_LIMIT_WINDOW_MS", 60_000)

export async function POST(request: NextRequest) {
  const log = createRouteLogger("/api/distill")
  log.info("request.received")

  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()

  if (authError || !user) {
    log.warn("auth.failed", { durationMs: log.elapsedMs() })
    return errorResponse(401, "UNAUTHORIZED", "Authentication required")
  }

  const limited = await enforceRateLimit({
    namespace: "api:distill",
    userId: user.id,
    request,
    limit: DISTILL_RATE_LIMIT_MAX_REQUESTS,
    windowMs: DISTILL_RATE_LIMIT_WINDOW_MS,
    message: "Too many distillation requests. Please wait before retrying.",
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

    const parseResult = distillRequestSchema.safeParse(body)
    if (!parseResult.success) {
      log.warn("request.validation_failed", {
        userId: user.id,
        durationMs: log.elapsedMs(),
      })
      return errorResponse(400, "VALIDATION_FAILED", "Validation failed", parseResult.error.flatten())
    }

    const { rawText, sourceType, youtubeUrl } = parseResult.data

    const distilledData = await distillContent(
      rawText,
      sourceType,
      apiKey,
      youtubeUrl
    )

    log.info("request.succeeded", {
      userId: user.id,
      sourceType,
      durationMs: log.elapsedMs(),
    })
    return NextResponse.json(distilledData)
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
      "Failed to distill content"
    )
  }
}

