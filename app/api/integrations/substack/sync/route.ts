import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { publicSyncMessage, syncSubstackIntegration } from "@/services/substack-sync-service"
import { errorResponse } from "@/lib/api/errors"
import { enforceRateLimit } from "@/lib/api/enforce-rate-limit"
import { positiveIntEnv } from "@/lib/env"
import { createRouteLogger } from "@/lib/api/server-log"

export async function POST(request: NextRequest) {
  const log = createRouteLogger("/api/integrations/substack/sync")
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return errorResponse(401, "UNAUTHORIZED", "Authentication required")

  const limited = await enforceRateLimit({
    namespace: "api:substack-sync", userId: user.id, request, log,
    limit: positiveIntEnv("SUBSTACK_SYNC_RATE_LIMIT_MAX_REQUESTS", 10),
    windowMs: positiveIntEnv("SUBSTACK_SYNC_RATE_LIMIT_WINDOW_MS", 300_000),
    message: "Too many sync requests. Please wait before retrying.",
  })
  if (limited) return limited

  try {
    const admin = createAdminClient()
    const { data: integration, error } = await admin
      .from("substack_integrations")
      .select("id, user_id, encrypted_session, remote_user_id, sync_likes, sync_saves")
      .eq("user_id", user.id)
      .maybeSingle()
    if (error) throw error
    if (!integration) return errorResponse(404, "BAD_REQUEST", "No Substack integration is connected")

    const result = await syncSubstackIntegration(admin, integration)
    log.info("sync.completed", { userId: user.id, ...result })
    return NextResponse.json(result)
  } catch (error) {
    log.error("sync.failed", error, { userId: user.id })
    return errorResponse(502, "UPSTREAM_ERROR", publicSyncMessage(error))
  }
}
