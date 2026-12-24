import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { uuidParamSchema } from "@/lib/validations"
import { publicSyncMessage, retrySubstackEvent } from "@/services/substack-sync-service"
import { errorResponse } from "@/lib/api/errors"
import { enforceRateLimit } from "@/lib/api/enforce-rate-limit"
import { positiveIntEnv } from "@/lib/env"
import { createRouteLogger } from "@/lib/api/server-log"
import { SubstackError } from "@/lib/substack-post"

export async function POST(request: NextRequest, context: { params: Promise<{ eventId: string }> }) {
  const log = createRouteLogger("/api/integrations/substack/events/[eventId]/retry")
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return errorResponse(401, "UNAUTHORIZED", "Authentication required")
  const eventId = uuidParamSchema.safeParse((await context.params).eventId)
  if (!eventId.success) return errorResponse(400, "VALIDATION_FAILED", "Invalid sync event")

  const limited = await enforceRateLimit({
    namespace: "api:substack-sync", userId: user.id, request, log,
    limit: positiveIntEnv("SUBSTACK_SYNC_RATE_LIMIT_MAX_REQUESTS", 10),
    windowMs: positiveIntEnv("SUBSTACK_SYNC_RATE_LIMIT_WINDOW_MS", 300_000),
    message: "Too many sync requests. Please wait before retrying.",
  })
  if (limited) return limited

  try {
    const processed = await retrySubstackEvent(createAdminClient(), user.id, eventId.data)
    return NextResponse.json({ processed })
  } catch (error) {
    log.error("retry.failed", error, { userId: user.id })
    if (error instanceof SubstackError && error.kind === "quota_exhausted") {
      return errorResponse(429, "RATE_LIMITED", error.message)
    }
    if (error instanceof SubstackError && error.kind === "not_found") {
      return errorResponse(404, "BAD_REQUEST", error.message)
    }
    return errorResponse(502, "UPSTREAM_ERROR", publicSyncMessage(error))
  }
}
