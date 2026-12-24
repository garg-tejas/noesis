import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { recentLimitSchema } from "@/lib/validations"
import { errorResponse } from "@/lib/api/errors"
import { createRouteLogger } from "@/lib/api/server-log"
import { fetchRecentContradictionsInsights } from "@/lib/server/dashboard-queries"

export async function GET(request: NextRequest) {
  const log = createRouteLogger("/api/contradictions/recent")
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

  try {
    const limit = recentLimitSchema.parse(request.nextUrl.searchParams.get("limit") ?? undefined)

    const contradictions = await fetchRecentContradictionsInsights(supabaseClient, user.id, limit)

    log.info("request.succeeded", {
      userId: user.id,
      limit,
      contradictions: contradictions.length,
      durationMs: log.elapsedMs(),
    })
    return NextResponse.json({ contradictions })
  } catch (error) {
    log.error("request.failed", error, {
      userId: user.id,
      durationMs: log.elapsedMs(),
    })
    return errorResponse(
      500,
      "INTERNAL_ERROR",
      "Failed to fetch recent contradictions"
    )
  }
}
