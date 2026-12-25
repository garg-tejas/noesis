import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { parseEntriesQuery } from "@/lib/validations"
import { searchEntriesForUser } from "@/services/storageService"
import { computeDashboardStats } from "@/lib/server/dashboard-queries"
import { errorResponse } from "@/lib/api/errors"
import { createRouteLogger } from "@/lib/api/server-log"

export async function GET(request: NextRequest) {
  const log = createRouteLogger("/api/dashboard")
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

  const parseResult = parseEntriesQuery(request.nextUrl.searchParams)

  if (!parseResult.success) {
    log.warn("request.validation_failed", {
      userId: user.id,
      durationMs: log.elapsedMs(),
    })
    return errorResponse(400, "VALIDATION_FAILED", "Invalid query parameters", parseResult.error.flatten())
  }

  const entryQuery = parseResult.data

  try {
    const [entries, stats] = await Promise.all([
      searchEntriesForUser(entryQuery, user.id, supabaseClient),
      computeDashboardStats(supabaseClient, user.id),
    ])

    log.info("request.succeeded", {
      userId: user.id,
      page: entryQuery.page,
      limit: entryQuery.limit,
      durationMs: log.elapsedMs(),
    })

    return NextResponse.json({
      entries,
      stats,
    })
  } catch (error) {
    log.error("request.failed", error, {
      userId: user.id,
      durationMs: log.elapsedMs(),
    })
    return errorResponse(
      500,
      "INTERNAL_ERROR",
      "Failed to load dashboard"
    )
  }
}
