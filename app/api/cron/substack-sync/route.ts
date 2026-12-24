import { createHash, timingSafeEqual } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { publicSyncMessage, syncSubstackIntegration } from "@/services/substack-sync-service"
import { errorResponse } from "@/lib/api/errors"
import { createRouteLogger } from "@/lib/api/server-log"

// Hashing first gives timingSafeEqual inputs of equal length.
const digest = (value: string) => createHash("sha256").update(value).digest()

function isCronRequest(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET
  return Boolean(secret) &&
    timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))
}

export async function GET(request: NextRequest) {
  const log = createRouteLogger("/api/cron/substack-sync")
  if (!isCronRequest(request)) {
    return errorResponse(401, "UNAUTHORIZED", "Invalid cron authorization")
  }

  try {
    const admin = createAdminClient()
    const { data: integrations, error } = await admin
      .from("substack_integrations")
      .select("id, user_id, encrypted_session, remote_user_id, sync_likes, sync_saves")
      .eq("status", "active")
    if (error) throw error

    const results = []
    for (const integration of integrations || []) {
      try {
        results.push({ integrationId: integration.id, ...(await syncSubstackIntegration(admin, integration)) })
      } catch (error) {
        log.error("cron.integration_failed", error, { integrationId: integration.id })
        results.push({ integrationId: integration.id, error: publicSyncMessage(error) })
      }
    }
    log.info("cron.completed", { integrationCount: results.length })
    return NextResponse.json({ results })
  } catch (error) {
    log.error("cron.failed", error)
    return errorResponse(500, "INTERNAL_ERROR", "Scheduled sync failed")
  }
}
