import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { errorResponse } from "@/lib/api/errors"
import { enforceRateLimit } from "@/lib/api/enforce-rate-limit"
import { positiveIntEnv } from "@/lib/env"
import { createRouteLogger } from "@/lib/api/server-log"
import { scrapeSubstackSchema } from "@/lib/validations"
import { fetchSubstackPost, SubstackError } from "@/lib/substack-post"

export async function POST(request: NextRequest) {
  const log = createRouteLogger("/api/scrape/substack")
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return errorResponse(401, "UNAUTHORIZED", "Authentication required")

  const limited = await enforceRateLimit({
    namespace: "api:scrape", userId: user.id, request, log,
    limit: positiveIntEnv("SCRAPE_RATE_LIMIT_MAX_REQUESTS", 20),
    windowMs: positiveIntEnv("SCRAPE_RATE_LIMIT_WINDOW_MS", 60_000),
    message: "Too many fetch requests. Please wait before retrying.",
  })
  if (limited) return limited

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return errorResponse(400, "BAD_REQUEST", "Malformed JSON body")
  }
  const parsed = scrapeSubstackSchema.safeParse(body)
  if (!parsed.success) return errorResponse(400, "VALIDATION_FAILED", "url is required", parsed.error.flatten())

  try {
    const post = await fetchSubstackPost(parsed.data.url)
    const header = [
      post.title && `# ${post.title}`,
      post.subtitle,
      post.author && `By ${post.author}`,
      post.publishedAt && `Published: ${post.publishedAt}`,
    ].filter(Boolean).join("\n")
    return NextResponse.json({
      rawText: `${header}\n\n${post.text}`,
      author: post.author,
      title: post.title,
      canonicalUrl: post.canonicalUrl,
    })
  } catch (error) {
    if (!(error instanceof SubstackError)) {
      log.error("request.failed", error, { userId: user.id })
      return errorResponse(500, "INTERNAL_ERROR", "Failed to fetch from Substack")
    }
    log.warn("scrape.rejected", { userId: user.id, kind: error.kind })
    switch (error.kind) {
      case "invalid_url": return errorResponse(400, "VALIDATION_FAILED", error.message)
      case "not_found": return errorResponse(404, "UPSTREAM_ERROR", error.message)
      case "no_text": return errorResponse(422, "UPSTREAM_ERROR", error.message)
      case "timeout": return errorResponse(504, "UPSTREAM_TIMEOUT", error.message)
      default: return errorResponse(502, "UPSTREAM_ERROR", error.message)
    }
  }
}
