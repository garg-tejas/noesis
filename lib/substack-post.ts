import { safeFetch, UnsafeUrlError } from "./safe-fetch"
import type { Transport } from "./safe-fetch"

/** Messages on this error are written for the user and safe to return or store. */
export class SubstackError extends Error {
  kind: "session_expired" | "quota_exhausted" | "not_found" | "invalid_url" | "timeout" | "upstream" | "no_text"

  constructor(kind: SubstackError["kind"], message: string) {
    super(message)
    this.name = "SubstackError"
    this.kind = kind
  }
}

export interface SubstackPost {
  title: string
  subtitle: string
  author: string
  publishedAt: string
  canonicalUrl: string
  text: string
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
}

/** Decodes in a single pass, so "&amp;lt;" stays the literal text "&lt;". */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<br\s*\/?>|<\/li>/gi, "\n")
    .replace(/<\/(?:p|h[1-6]|blockquote)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (match, decimal, hex, name) => {
      if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? match
      const code = decimal ? Number(decimal) : Number.parseInt(hex, 16)
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : match
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

/** Accepts publication pages, custom domains and open.substack.com share links. */
export function parseSubstackUrl(input: string): { origin: string; slug: string | null } {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new SubstackError("invalid_url", "Enter a valid Substack URL.")
  }
  let host = url.hostname
  let path = url.pathname
  const shared = host === "open.substack.com" ? path.match(/^\/pub\/([A-Za-z0-9-]+)(\/.*)?$/) : null
  if (shared) {
    host = `${shared[1]}.substack.com`
    path = shared[2] ?? "/"
  }
  if (!/^https?:$/.test(url.protocol) || !host || url.port) {
    throw new SubstackError("invalid_url", "Enter a valid Substack URL.")
  }
  return { origin: `https://${host}`, slug: path.match(/^\/p\/([A-Za-z0-9_-]+)\/?$/)?.[1] ?? null }
}

const text = (value: unknown): string => typeof value === "string" ? value.trim() : ""
const httpsUrl = (value: unknown): string | null => {
  try {
    const url = new URL(text(value))
    return url.protocol === "https:" ? url.href : null
  } catch {
    return null
  }
}

export async function fetchSubstackPost(
  input: string,
  { requireSlug = false, transport }: { requireSlug?: boolean; transport?: Transport } = {}
): Promise<SubstackPost> {
  const { origin, slug } = parseSubstackUrl(input)
  if (requireSlug && !slug) throw new SubstackError("invalid_url", "Substack post URL does not include a post slug")

  let payload: unknown
  try {
    const response = await safeFetch(`${origin}/api/v1/posts${slug ? `/${slug}` : "?limit=1"}`, { transport })
    if (response.status !== 200) {
      throw new SubstackError("upstream", `Substack returned ${response.status}. Check that the URL is a public Substack post.`)
    }
    payload = JSON.parse(response.body)
  } catch (error) {
    if (error instanceof SubstackError) throw error
    if (error instanceof UnsafeUrlError) throw new SubstackError("invalid_url", "That URL cannot be fetched.")
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new SubstackError("timeout", "Substack request timed out. Please try again.")
    }
    throw new SubstackError("upstream", "Could not read a Substack post from that URL.")
  }

  const post = (Array.isArray(payload) ? payload[0] : payload) as Record<string, unknown> | null | undefined
  if (!post || typeof post !== "object") throw new SubstackError("not_found", "No posts found on this Substack publication.")
  const body = text(post.body_text) || htmlToText(text(post.body_html))
  if (!body) throw new SubstackError("no_text", "Post has no public text (it may be paywalled)")
  const bylines = Array.isArray(post.publishedBylines) ? post.publishedBylines[0] as { name?: unknown } | undefined : undefined
  return {
    title: text(post.title),
    subtitle: text(post.subtitle),
    author: text((post.author as { name?: unknown } | null | undefined)?.name) || text(bylines?.name),
    publishedAt: text(post.post_date),
    canonicalUrl: httpsUrl(post.canonical_url) ?? (slug ? `${origin}/p/${slug}` : origin),
    text: body,
  }
}
