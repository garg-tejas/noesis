import type { NextRequest } from "next/server"
import { errorResponse } from "@/lib/api/errors"
import { consumeRateLimit, getClientIp } from "@/lib/api/rate-limit"
import type { createRouteLogger } from "@/lib/api/server-log"
import { createAdminClient } from "@/lib/supabase/admin"

interface Input {
  namespace: string
  userId: string
  request: NextRequest
  limit: number
  windowMs: number
  message: string
  log: ReturnType<typeof createRouteLogger>
}

/**
 * Two layers. The in-process bucket (user and IP) is free and stops bursts on one
 * instance. The Postgres bucket (user) is shared by every instance, so neither
 * scaling out nor changing IP multiplies the allowance. If Postgres cannot answer,
 * the in-process limit still applies.
 */
export async function enforceRateLimit(input: Input) {
  const { namespace, userId, request, limit, windowMs, message, log } = input
  const local = consumeRateLimit({ namespace, key: `${userId}:${getClientIp(request)}`, limit, windowMs })
  let retryAfterSeconds = local.allowed ? 0 : local.retryAfterSeconds

  if (local.allowed && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const { data, error } = await createAdminClient().rpc("consume_rate_limit", {
        p_namespace: namespace, p_key: userId, p_limit: local.limit, p_window_ms: local.windowMs,
      })
      if (error) throw error
      const shared = (data as { allowed: boolean; retry_after_seconds: number }[] | null)?.[0]
      if (shared && !shared.allowed) retryAfterSeconds = shared.retry_after_seconds
    } catch (error) {
      log.error("rate_limit.shared_unavailable", error, { userId })
    }
  }

  if (!retryAfterSeconds) return null
  log.warn("rate_limit.blocked", { userId, retryAfterSeconds, durationMs: log.elapsedMs() })
  return errorResponse(429, "RATE_LIMITED", message,
    { retryAfterSeconds, limit: local.limit, windowMs: local.windowMs },
    { "Retry-After": String(retryAfterSeconds) })
}
