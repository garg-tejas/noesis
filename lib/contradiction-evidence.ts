/** Source matching only. A matching quote does not establish logical conflict. */
export const SOURCE_EXCERPT_LIMIT = 6000
export const MIN_EVIDENCE_LENGTH = 16

export interface SourceEntry {
  id: string
  rawText?: string
}

export function sourceExcerpt(entry: SourceEntry): string {
  return (entry.rawText || "").slice(0, SOURCE_EXCERPT_LIMIT)
}

export function hasSourceEvidence(entry: SourceEntry): boolean {
  return sourceExcerpt(entry).trim().length >= MIN_EVIDENCE_LENGTH
}

export function matchSourceQuote(entry: SourceEntry, proposedQuote: unknown) {
  if (typeof proposedQuote !== "string") return null
  const quote = proposedQuote.trim()
  if (quote.length < MIN_EVIDENCE_LENGTH || quote.length > 1200) return null
  const excerpt = sourceExcerpt(entry)
  const start = excerpt.indexOf(quote)
  if (start < 0) return null
  return {
    entryId: entry.id,
    quote,
    start,
    end: start + quote.length,
    excerptLength: excerpt.length,
    sourceLength: (entry.rawText || "").length,
  }
}

export interface EvidenceProposal {
  item1_id: string
  item2_id: string
  description: string
  source_1_quote?: unknown
  source_2_quote?: unknown
}

export function groundContradiction(proposal: EvidenceProposal, entries: Map<string, SourceEntry>) {
  const first = entries.get(proposal.item1_id)
  const second = entries.get(proposal.item2_id)
  if (!first || !second || first.id === second.id || !hasSourceEvidence(first) || !hasSourceEvidence(second)) return null
  const source1 = matchSourceQuote(first, proposal.source_1_quote)
  const source2 = matchSourceQuote(second, proposal.source_2_quote)
  // One passage found in both sources (a repost, a shared quotation) shows agreement, not conflict.
  if (!source1 || !source2 || source1.quote === source2.quote) return null
  return {
    item1_id: proposal.item1_id,
    item2_id: proposal.item2_id,
    description: proposal.description,
    evidence: { source1, source2, kind: "stored_source_excerpt" as const },
  }
}

interface ReviewEntry extends SourceEntry {
  originalUrl?: string
  author?: string
  distilled?: { tags: string[] }
}

interface ReviewFinding {
  item1_id: string
  item2_id: string
  description: string
  evidence?: {
    source1: { quote: string }
    source2: { quote: string }
  }
}

async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

/** A local export artifact, independent of mutable database descriptions. No model calls. */
export async function createContradictionReview<C>(
  entries: ReviewEntry[],
  findings: ReviewFinding[],
  coverage: C,
  options: { configuredModel: string | null; generatedAt?: string }
) {
  const entryMap = new Map(entries.map((entry) => [entry.id, entry]))
  if (entryMap.size !== entries.length) throw new Error("Review source IDs must be unique")
  const generatedAt = options.generatedAt ?? new Date().toISOString()
  if (!Number.isFinite(Date.parse(generatedAt))) throw new Error("Invalid review timestamp")

  // Re-ground from the captured server inputs; never trust supplied offsets or source lengths.
  const grounded = findings.map((finding) => groundContradiction({
    ...finding,
    source_1_quote: finding.evidence?.source1.quote,
    source_2_quote: finding.evidence?.source2.quote,
  }, entryMap))
  if (grounded.some((finding) => finding === null)) {
    throw new Error("Cannot export a finding without matching source evidence")
  }

  const sources = await Promise.all([...entries].sort((a, b) => a.id.localeCompare(b.id)).map(async (entry) => {
    const rawText = entry.rawText ?? ""
    const excerpt = sourceExcerpt(entry)
    const [sourceSha256, excerptSha256] = await Promise.all([sha256(rawText), sha256(excerpt)])
    return {
      entryId: entry.id,
      originalUrl: entry.originalUrl ?? null,
      author: entry.author ?? null,
      tags: [...(entry.distilled?.tags ?? [])],
      sourceAvailable: hasSourceEvidence(entry),
      sourceLength: rawText.length,
      sourceSha256,
      excerpt,
      excerptSha256,
      excerptLength: excerpt.length,
      truncated: rawText.length > excerpt.length,
    }
  }))

  return {
    protocol: "noesis-source-review-v1" as const,
    generatedAt,
    configuredModel: options.configuredModel,
    resolvedModelRevision: null,
    sourceBasis: "stored_entry_text" as const,
    offsetUnit: "UTF-16 code units" as const,
    hashEncoding: "SHA-256 of UTF-8 text" as const,
    excerptLimit: SOURCE_EXCERPT_LIMIT,
    coverage: structuredClone(coverage),
    sources,
    findings: grounded as NonNullable<typeof grounded[number]>[],
    limitations: [
      "Quote occurrence does not establish contradiction, truth, or answer entailment.",
      "Only shared-tag candidates are considered; scan coverage and source caps still apply.",
      "Excerpts preserve stored entry text, not live webpages or the full source beyond the cap.",
      "Hashes detect changes but are not a signature or independent proof of provenance.",
      "The configured model name does not identify an immutable provider revision.",
    ],
  }
}

export type ContradictionReview = Awaited<ReturnType<typeof createContradictionReview>>
