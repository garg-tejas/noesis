import type { SupabaseClient } from "@supabase/supabase-js"
import { AIServiceError, distillContent } from "@/services/geminiService"
import { indexMissingEntries } from "@/services/embeddingService"
import { decryptSubstackSession } from "@/lib/substack-session"
import { fetchSubstackPost, SubstackError } from "@/lib/substack-post"

const SUBSTACK_API = "https://substack.com/api/v1"
const MAX_EVENTS_PER_SYNC = 100
const MAX_SAVED_EVENTS_PER_SYNC = 20
const configuredBatchSize = Number.parseInt(process.env.SUBSTACK_SYNC_BATCH_SIZE || "5", 10)
const MAX_ENTRIES_PROCESSED_PER_SYNC = Number.isFinite(configuredBatchSize)
  ? Math.min(Math.max(configuredBatchSize, 1), 25)
  : 5
const GEMINI_REQUESTS_PER_MINUTE = 5
const GEMINI_REQUESTS_PER_DAY = 20
const MAX_DISTILL_CHARACTERS = 200_000
/** How long a sync may hold an event. If the function dies, the event becomes available again by itself. */
const EVENT_LEASE_MS = 5 * 60_000

const quotaExhausted = () => new SubstackError("quota_exhausted", "Gemini quota reached. Try again later.")

/** The stored error and the API response are shown to the user, so only messages written for them get through. */
export function publicSyncMessage(error: unknown): string {
  if (error instanceof SubstackError) return error.message
  if (error instanceof AIServiceError) return "The AI service could not distill this article. Please try again."
  return "Sync failed. Please try again."
}

type IntegrationRow = {
  id: string
  user_id: string
  encrypted_session: string
  remote_user_id: string
  sync_likes: boolean
  sync_saves: boolean
}

type FeedItem = Record<string, unknown>

type Candidate = {
  interactionType: "like" | "save"
  remoteEventId: string
  postUrl: string
}

function substackHeaders(cookie: string): HeadersInit {
  return {
    Accept: "application/json",
    Cookie: cookie,
    "User-Agent": "Mozilla/5.0 (compatible; Noesis personal sync/1.0)",
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function stringValue(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key]
  return typeof value === "string" && value.trim() ? value : null
}

function postUrlFromRecord(item: FeedItem): string | null {
  const roots = [item, asRecord(item.context), asRecord(item.post), asRecord(asRecord(item.context)?.post)]
  for (const post of roots) {
    const canonicalUrl = stringValue(post, "canonical_url") || stringValue(post, "canonicalUrl")
    if (canonicalUrl) return canonicalUrl

    const slug = stringValue(post, "slug")
    const publication = asRecord(post?.publication) || asRecord(asRecord(item.context)?.publication)
    const hostname = stringValue(publication, "custom_domain") ||
      (stringValue(publication, "subdomain") ? `${stringValue(publication, "subdomain")}.substack.com` : null)
    if (slug && hostname) return `https://${hostname}/p/${slug}`
  }
  return null
}

function remoteEventId(item: FeedItem, fallback: string): string {
  const entityKey = stringValue(item, "entity_key")
  const id = stringValue(item, "id") ?? (typeof item.id === "number" ? String(item.id) : null)
  const timestamp = stringValue(asRecord(item.context), "created_at") || stringValue(item, "created_at")
  return entityKey || [id, timestamp, fallback].filter(Boolean).join(":")
}

async function fetchJson(url: string, cookie: string): Promise<unknown> {
  const response = await fetch(url, { headers: substackHeaders(cookie), signal: AbortSignal.timeout(15_000) })
  if (response.status === 401 || response.status === 403) {
    throw new SubstackError("session_expired", "Your Substack session expired.")
  }
  if (!response.ok) throw new SubstackError("upstream", `Substack returned ${response.status}`)
  return response.json()
}

async function collectLikes(integration: IntegrationRow, cookie: string): Promise<Candidate[]> {
  const params = new URLSearchParams({ limit: String(MAX_EVENTS_PER_SYNC) })
  params.append("types[]", "like")
  const payload = asRecord(await fetchJson(`${SUBSTACK_API}/reader/feed/profile/${encodeURIComponent(integration.remote_user_id)}?${params}`, cookie))
  const items = Array.isArray(payload?.items) ? payload.items.map(asRecord).filter((item): item is FeedItem => Boolean(item)) : []
  return items.flatMap((item) => {
    const postUrl = postUrlFromRecord(item)
    return postUrl ? [{ interactionType: "like" as const, remoteEventId: remoteEventId(item, postUrl), postUrl }] : []
  })
}

async function collectSaves(cookie: string): Promise<Candidate[]> {
  const params = new URLSearchParams({ inboxType: "saved", limit: String(MAX_SAVED_EVENTS_PER_SYNC) })
  const payload = asRecord(await fetchJson(`${SUBSTACK_API}/reader/posts?${params}`, cookie))
  const posts = Array.isArray(payload?.posts) ? payload.posts.map(asRecord).filter((post): post is FeedItem => Boolean(post)) : []
  return posts.flatMap((post) => {
    const postUrl = postUrlFromRecord(post)
    return postUrl ? [{ interactionType: "save" as const, remoteEventId: remoteEventId(post, postUrl), postUrl }] : []
  })
}

async function queueCandidates(admin: SupabaseClient, integration: IntegrationRow, candidates: Candidate[]) {
  if (!candidates.length) return
  const { error } = await admin.from("substack_sync_events").upsert(
    candidates.map((candidate) => ({
      user_id: integration.user_id,
      integration_id: integration.id,
      interaction_type: candidate.interactionType,
      remote_event_id: candidate.remoteEventId,
      post_url: candidate.postUrl,
    })),
    { onConflict: "integration_id,interaction_type,remote_event_id", ignoreDuplicates: true }
  )
  if (error) throw error
}

async function getRemainingGeminiQuota(admin: SupabaseClient): Promise<number> {
  const now = new Date()
  const oneMinuteAgo = new Date(now.getTime() - 60_000).toISOString()
  const startOfUtcDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString()
  const [minuteResult, dayResult] = await Promise.all([
    admin.from("substack_gemini_requests").select("id", { count: "exact", head: true }).gte("attempted_at", oneMinuteAgo),
    admin.from("substack_gemini_requests").select("id", { count: "exact", head: true }).gte("attempted_at", startOfUtcDay),
  ])
  if (minuteResult.error) throw minuteResult.error
  if (dayResult.error) throw dayResult.error
  return Math.max(0, Math.min(
    GEMINI_REQUESTS_PER_MINUTE - (minuteResult.count ?? 0),
    GEMINI_REQUESTS_PER_DAY - (dayResult.count ?? 0)
  ))
}

async function processQueuedEntries(admin: SupabaseClient, integration: IntegrationRow, onlyEventId?: string): Promise<number> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new Error("GEMINI_API_KEY is not configured")

  const remainingQuota = await getRemainingGeminiQuota(admin)
  if (remainingQuota === 0) return 0

  let query = admin
    .from("substack_sync_events")
    .select("id, post_url, attempt_count")
    .eq("integration_id", integration.id)
    .eq("status", "queued")
    .lte("available_at", new Date().toISOString())
    .order("available_at", { ascending: true })
  if (onlyEventId) query = query.eq("id", onlyEventId)
  const { data: events, error } = await query.limit(onlyEventId ? 1 : Math.min(MAX_ENTRIES_PROCESSED_PER_SYNC, remainingQuota))
  if (error) throw error

  let processed = 0
  for (const event of events || []) {
    // Claim the event before the slow work. The filter makes the claim atomic, so a manual
    // sync and the cron job cannot both spend a model call on the same article.
    const now = Date.now()
    const { data: claimed, error: claimError } = await admin
      .from("substack_sync_events")
      .update({ available_at: new Date(now + EVENT_LEASE_MS).toISOString() })
      .eq("id", event.id)
      .eq("status", "queued")
      .lte("available_at", new Date(now).toISOString())
      .select("id")
    if (claimError) throw claimError
    if (!claimed?.length) continue

    try {
      const fetched = await fetchSubstackPost(event.post_url, { requireSlug: true })
      const post = {
        canonicalUrl: fetched.canonicalUrl,
        author: fetched.author || "Unknown",
        rawText: `${fetched.title ? `# ${fetched.title}\n\n` : ""}${fetched.text}`.slice(0, MAX_DISTILL_CHARACTERS),
      }
      const { data: matches, error: lookupError } = await admin
        .from("knowledge_entries")
        .select("id")
        .eq("user_id", integration.user_id)
        .eq("original_url", post.canonicalUrl)
        .limit(1)
      if (lookupError) throw lookupError
      const existing = matches?.[0]

      if (existing) {
        await admin.from("substack_sync_events").update({ status: "skipped", knowledge_entry_id: existing.id, processed_at: new Date().toISOString(), error: null }).eq("id", event.id)
        processed += 1
        continue
      }

      const { data: reserved, error: quotaError } = await admin.rpc("reserve_substack_gemini_request", {
        p_event_id: event.id,
      })
      if (quotaError) throw quotaError
      if (!reserved) {
        await admin.from("substack_sync_events").update({ available_at: new Date().toISOString() }).eq("id", event.id)
        break
      }

      // One reservation covers one request, so the client's own retries are off here.
      const distilled = await distillContent(post.rawText, "substack", apiKey, undefined, { maxRetries: 0 })
      const { data: entry, error: insertError } = await admin.from("knowledge_entries").insert({
        user_id: integration.user_id,
        source_type: "substack",
        original_url: post.canonicalUrl,
        author: post.author,
        raw_text: post.rawText,
        distilled,
        is_favorite: false,
      }).select("id").single()
      if (insertError) throw insertError

      await admin.from("substack_sync_events").update({ status: "processed", knowledge_entry_id: entry.id, processed_at: new Date().toISOString(), error: null }).eq("id", event.id)
      processed += 1
    } catch (error) {
      console.error(`[substack-sync] event ${event.id} failed:`, error instanceof Error ? error.message : error)
      const attemptCount = event.attempt_count + 1
      await admin.from("substack_sync_events").update({
        status: "failed",
        attempt_count: attemptCount,
        available_at: new Date().toISOString(),
        error: publicSyncMessage(error),
        processed_at: new Date().toISOString(),
      }).eq("id", event.id)
    }
  }

  if (processed > 0) {
    // Search indexing is best effort: a failure here is picked up by the next save, sync or search.
    await indexMissingEntries(admin, integration.user_id, apiKey)
      .catch((error) => console.error("[substack-sync] indexing failed:", error instanceof Error ? error.message : error))
  }
  return processed
}

export async function retrySubstackEvent(admin: SupabaseClient, userId: string, eventId: string): Promise<number> {
  const { data: event, error: eventError } = await admin
    .from("substack_sync_events")
    .select("id, integration_id, status")
    .eq("id", eventId)
    .eq("user_id", userId)
    .maybeSingle()
  if (eventError) throw eventError
  if (!event || event.status !== "failed") throw new SubstackError("not_found", "Failed sync event not found")

  const { data: integration, error: integrationError } = await admin
    .from("substack_integrations")
    .select("id, user_id, encrypted_session, remote_user_id, sync_likes, sync_saves")
    .eq("id", event.integration_id)
    .eq("user_id", userId)
    .maybeSingle()
  if (integrationError) throw integrationError
  if (!integration) throw new SubstackError("not_found", "Substack integration not found")
  if (await getRemainingGeminiQuota(admin) === 0) throw quotaExhausted()

  // Only one of several simultaneous retries can move the event out of "failed".
  const { data: reset, error: resetError } = await admin
    .from("substack_sync_events")
    .update({ status: "queued", error: null, processed_at: null, available_at: new Date().toISOString() })
    .eq("id", event.id)
    .eq("status", "failed")
    .select("id")
  if (resetError) throw resetError
  if (!reset?.length) throw new SubstackError("not_found", "This article is already being retried")

  const processed = await processQueuedEntries(admin, integration, event.id)
  const { data: result, error: resultError } = await admin
    .from("substack_sync_events")
    .select("status")
    .eq("id", event.id)
    .single()
  if (resultError) throw resultError

  if (result.status === "queued") {
    const { error: restoreError } = await admin
      .from("substack_sync_events")
      .update({ status: "failed", error: quotaExhausted().message, processed_at: new Date().toISOString() })
      .eq("id", event.id)
    if (restoreError) throw restoreError
    throw quotaExhausted()
  }

  return processed
}

export async function syncSubstackIntegration(admin: SupabaseClient, integration: IntegrationRow) {
  try {
    const cookie = decryptSubstackSession(integration.encrypted_session, integration.user_id)
    const sources = [
      ...(integration.sync_likes ? [{ name: "likes", collect: () => collectLikes(integration, cookie) }] : []),
      ...(integration.sync_saves ? [{ name: "saved posts", collect: () => collectSaves(cookie) }] : []),
    ]
    const sourceResults = await Promise.allSettled(sources.map((source) => source.collect()))
    const sourceErrors = sourceResults.flatMap((result, index) =>
      result.status === "rejected"
        ? [`${sources[index].name}: ${publicSyncMessage(result.reason)}`]
        : []
    )
    const candidates = sourceResults.flatMap((result) => result.status === "fulfilled" ? result.value : [])

    if (sources.length > 0 && sourceErrors.length === sources.length) {
      // Keep the kind: an expired session has to reach the user as "reconnect", not as a passing error.
      const expired = sourceResults.some((result) => result.status === "rejected" &&
        result.reason instanceof SubstackError && result.reason.kind === "session_expired")
      throw new SubstackError(expired ? "session_expired" : "upstream", sourceErrors.join("; "))
    }

    await queueCandidates(admin, integration, candidates)
    const processed = await processQueuedEntries(admin, integration)
    await admin.from("substack_integrations").update({
      status: "active",
      last_synced_at: new Date().toISOString(),
      last_error: sourceErrors.join("; ") || null,
      updated_at: new Date().toISOString(),
    }).eq("id", integration.id)
    return { discovered: candidates.length, processed }
  } catch (error) {
    const expired = error instanceof SubstackError && error.kind === "session_expired"
    await admin.from("substack_integrations").update({
      status: expired ? "reauth_required" : "active",
      last_error: publicSyncMessage(error).slice(0, 500),
      updated_at: new Date().toISOString(),
    }).eq("id", integration.id)
    throw error
  }
}
