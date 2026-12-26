import type {
  KnowledgeEntry,
  Contradiction,
  DashboardStats,
  SemanticSearchResult,
  SourceType,
  TensionLedger,
  TensionVerdict,
} from "../types"
import { createClient } from "@/lib/supabase/client"
import type { createClient as createServerClient } from "@/lib/supabase/server"
import { toApiClientError } from "@/lib/api/client-errors"
import { fetchAllRows } from "@/lib/server/fetch-all-rows"

/** Listed so that search vectors and embeddings, several KB per row, never leave the database. */
const ENTRY_COLUMNS = "id, source_type, original_url, author, raw_text, distilled, created_at, is_favorite, user_notes"

type KnowledgeEntryDbRow = {
  id: string
  source_type: KnowledgeEntry["sourceType"]
  original_url: string
  author: string
  raw_text: string | null
  distilled: KnowledgeEntry["distilled"]
  created_at: string
  is_favorite: boolean
  user_notes: string | null
}

const mapDbRowToEntry = (row: KnowledgeEntryDbRow): KnowledgeEntry => ({
  id: row.id,
  sourceType: row.source_type,
  originalUrl: row.original_url,
  author: row.author,
  rawText: row.raw_text ?? undefined,
  distilled: row.distilled,
  createdAt: new Date(row.created_at).getTime(),
  isFavorite: row.is_favorite,
  userNotes: row.user_notes ?? undefined,
})

const normalizeContradictionPair = (item1Id: string, item2Id: string): [string, string] =>
  item1Id < item2Id ? [item1Id, item2Id] : [item2Id, item1Id]

async function readApiResponse<T>(response: Response, fallbackMessage: string): Promise<T> {
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw toApiClientError(response, payload, fallbackMessage)
  return payload as T
}

export type NewEntry = Pick<KnowledgeEntry, "sourceType" | "originalUrl" | "author" | "rawText" | "distilled">

/** The server validates the note before it is stored, then indexes it for search. */
export const saveEntry = async (entry: NewEntry): Promise<{ id: string }> => {
  const response = await fetch("/api/entries", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(entry),
  })
  return readApiResponse(response, "Failed to save entry")
}

export const createEntryForUser = async (
  entry: NewEntry,
  userId: string,
  supabaseClient: Awaited<ReturnType<typeof createServerClient>>
): Promise<{ id: string }> => {
  const { data, error } = await supabaseClient.from("knowledge_entries").insert({
    user_id: userId,
    source_type: entry.sourceType,
    original_url: entry.originalUrl,
    author: entry.author,
    raw_text: entry.rawText ?? null,
    distilled: entry.distilled,
  }).select("id").single()
  if (error) throw error
  return data as { id: string }
}

export const searchByMeaning = async (
  query: string,
  options: { sourceFilter: SourceType | "all"; minQualityScore: number; selectedTags: string[] },
  signal: AbortSignal
): Promise<SemanticSearchResult> => {
  const params = new URLSearchParams({
    q: query,
    sourceFilter: options.sourceFilter,
    minQualityScore: String(options.minQualityScore),
  })
  options.selectedTags.forEach((tag) => params.append("tag", tag))
  const response = await fetch(`/api/search?${params}`, { signal })
  return readApiResponse(response, "Search failed")
}

export const getTensionLedger = async (signal?: AbortSignal): Promise<TensionLedger> =>
  readApiResponse(await fetch("/api/contradictions", { signal }), "Failed to load tracked tensions")

export const reviewTension = async (id: string, verdict: TensionVerdict): Promise<void> => {
  await readApiResponse(await fetch(`/api/contradictions/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ verdict }),
  }), "Failed to save the verdict")
}

export interface EntryQueryOptions {
  page?: number
  limit?: number
  searchQuery?: string
  minQualityScore?: number
  selectedTags?: string[]
  sourceFilter?: SourceType | "all"
  showLowQuality?: boolean
}

export interface EntrySearchResult {
  data: KnowledgeEntry[]
  pagination: {
    page: number
    limit: number
    total: number
    totalPages: number
    hasMore: boolean
  }
  availableTags: string[]
}

const normalizeTag = (tag: string) => tag.trim().toLowerCase()

const matchesSearchQuery = ({ distilled, author, userNotes, rawText }: KnowledgeEntry, query: string): boolean =>
  [distilled.context, author, userNotes ?? "", rawText ?? "", ...distilled.core_ideas, ...distilled.actionables, ...distilled.tags]
    .some((field) => field.toLowerCase().includes(query.toLowerCase()))

const collectAvailableTags = (rows: Array<{ tags?: unknown }>): string[] => {
  const availableTagMap = new Map<string, string>()
  for (const { tags } of rows) {
    if (!Array.isArray(tags)) continue
    for (const tag of tags) {
      if (typeof tag !== "string") continue
      const key = normalizeTag(tag)
      if (key && !availableTagMap.has(key)) {
        availableTagMap.set(key, tag)
      }
    }
  }
  return Array.from(availableTagMap.values()).sort((a, b) => a.localeCompare(b))
}

/** A page past the end becomes the last page. */
const pageOf = (requestedPage: number, limit: number, total: number): EntrySearchResult["pagination"] => {
  const totalPages = Math.ceil(total / limit)
  const page = Math.max(1, Math.min(requestedPage, totalPages))
  return { page, limit, total, totalPages, hasMore: page < totalPages }
}

export const searchEntriesForUser = async (
  options: Required<EntryQueryOptions>,
  userId: string,
  supabaseClient: Awaited<ReturnType<typeof createServerClient>>
): Promise<EntrySearchResult> => {
  const { page, limit, searchQuery, selectedTags, sourceFilter } = options
  const effectiveMinQualityScore = Math.max(options.minQualityScore, options.showLowQuality ? 0 : 40)

  const buildFilteredSelect = (select: string, countOpts?: { count: "exact"; head?: boolean }) => {
    let q = supabaseClient
      .from("knowledge_entries")
      .select(select, countOpts)
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .order("id")

    if (sourceFilter !== "all") {
      q = q.eq("source_type", sourceFilter)
    }

    return q.gte("distilled->quality_score", effectiveMinQualityScore)
  }

  if (!searchQuery && !selectedTags.length) {
    const countHead = await buildFilteredSelect("id", { count: "exact", head: true })
    if (countHead.error) throw countHead.error
    const pagination = pageOf(page, limit, countHead.count ?? 0)
    const start = (pagination.page - 1) * limit

    const [{ data, error }, tagRows] = await Promise.all([
      buildFilteredSelect(ENTRY_COLUMNS).range(start, start + limit - 1),
      fetchAllRows<{ tags: unknown }>((from, to) => buildFilteredSelect("tags:distilled->tags").range(from, to)),
    ])
    if (error) throw error

    return {
      data: ((data || []) as unknown as KnowledgeEntryDbRow[]).map(mapDbRowToEntry),
      availableTags: collectAvailableTags(tagRows),
      pagination,
    }
  }

  const rows = await fetchAllRows<KnowledgeEntryDbRow>((from, to) => buildFilteredSelect(ENTRY_COLUMNS).range(from, to))
  const searched = rows.map(mapDbRowToEntry).filter((entry) => !searchQuery || matchesSearchQuery(entry, searchQuery))
  const selected = new Set(selectedTags.map(normalizeTag))
  const matches = selected.size
    ? searched.filter((entry) => entry.distilled.tags.some((tag) => selected.has(normalizeTag(tag))))
    : searched
  const pagination = pageOf(page, limit, matches.length)
  const start = (pagination.page - 1) * limit

  return {
    data: matches.slice(start, start + limit),
    availableTags: collectAvailableTags(searched.map((entry) => entry.distilled)),
    pagination,
  }
}

const entryQueryString = (options: EntryQueryOptions): string => {
  const params = new URLSearchParams({
    page: String(options.page ?? 1),
    limit: String(options.limit ?? 20),
    searchQuery: options.searchQuery ?? "",
    minQualityScore: String(options.minQualityScore ?? 0),
    sourceFilter: options.sourceFilter ?? "all",
    showLowQuality: String(options.showLowQuality ?? false),
  })
  options.selectedTags?.forEach((tag) => params.append("tag", tag))
  return params.toString()
}

export const getEntries = async (options: EntryQueryOptions, signal?: AbortSignal): Promise<EntrySearchResult> =>
  readApiResponse(await fetch(`/api/entries?${entryQueryString(options)}`, { signal }), "Failed to fetch entries")

export interface DashboardBootstrapResult {
  entries: EntrySearchResult
  stats: DashboardStats
}

export const getDashboardBootstrap = async (options: EntryQueryOptions, signal?: AbortSignal): Promise<DashboardBootstrapResult> =>
  readApiResponse(await fetch(`/api/dashboard?${entryQueryString(options)}`, { signal }), "Failed to load dashboard")

export interface RecentEntries {
  entries: KnowledgeEntry[]
  /** Size of the whole library, which may be larger than `entries`. */
  total: number
}

/** The newest entries of any quality, up to `count`. */
export const getRecentEntries = async (count: number): Promise<RecentEntries> => {
  const entries: KnowledgeEntry[] = []
  for (let page = 1; ; page++) {
    const { data, pagination } = await getEntries({ page, limit: 100, showLowQuality: true })
    entries.push(...data)
    if (!pagination.hasMore || entries.length >= count) {
      return { entries: entries.slice(0, count), total: pagination.total }
    }
  }
}

export const getEntriesByIdsForUser = async (
  entryIds: string[],
  userId: string,
  supabaseClient: Awaited<ReturnType<typeof createServerClient>>
): Promise<KnowledgeEntry[]> => {
  const entries: KnowledgeEntry[] = []
  // IDs travel in the query string, so long lists are split to stay under URL limits.
  for (let start = 0; start < entryIds.length; start += 100) {
    const { data, error } = await supabaseClient
      .from("knowledge_entries")
      .select(ENTRY_COLUMNS)
      .eq("user_id", userId)
      .in("id", entryIds.slice(start, start + 100))
    if (error) throw error
    entries.push(...((data || []) as KnowledgeEntryDbRow[]).map(mapDbRowToEntry))
  }
  return entries
}

/** Hybrid ranking runs in Postgres under the caller's row level security. */
export const hybridSearchForUser = async (
  options: { query: string; embedding: number[] | null; embeddingModel: string; sourceFilter: SourceType | "all"; minQualityScore: number; selectedTags: string[]; limit: number },
  userId: string,
  supabaseClient: Awaited<ReturnType<typeof createServerClient>>
): Promise<SemanticSearchResult["results"]> => {
  const { data, error } = await supabaseClient.rpc("search_entries_hybrid", {
    p_query: options.query,
    p_embedding: options.embedding ? JSON.stringify(options.embedding) : null,
    p_embedding_model: options.embeddingModel,
    p_source: options.sourceFilter === "all" ? null : options.sourceFilter,
    p_min_quality: options.minQualityScore,
    p_limit: options.limit,
    ...(options.selectedTags.length ? { p_tags: options.selectedTags.map(normalizeTag) } : {}),
  })
  if (error) throw error
  const hits = (data || []) as { id: string; lexical_rank: number | null; semantic_rank: number | null }[]
  const entries = new Map((await getEntriesByIdsForUser(hits.map((hit) => hit.id), userId, supabaseClient))
    .map((entry) => [entry.id, entry]))
  return hits.flatMap((hit) => {
    const entry = entries.get(hit.id)
    if (!entry) return []
    return [{
      entry,
      matchedBy: [
        ...(hit.lexical_rank !== null ? ["keywords" as const] : []),
        ...(hit.semantic_rank !== null ? ["meaning" as const] : []),
      ],
    }]
  })
}

export interface PersistContradictionsResult {
  created: number
  skipped: number
}

/**
 * Stores one row per entry pair. A pair that is already stored keeps its first
 * description, its evidence and any verdict: a rescan never undoes a review.
 */
export const saveContradictionsForUser = async (
  contradictions: Contradiction[],
  userId: string,
  supabaseClient: Awaited<ReturnType<typeof createServerClient>>,
  configuredModel: string | null = null
): Promise<PersistContradictionsResult> => {
  const candidates = new Map<string, Record<string, unknown>>()
  for (const contradiction of contradictions) {
    const [item1Id, item2Id] = normalizeContradictionPair(contradiction.item1_id, contradiction.item2_id)
    const key = `${item1Id}::${item2Id}`
    if (candidates.has(key)) continue

    // The quotes follow their entries when the pair is put in canonical order.
    const swapped = item1Id !== contradiction.item1_id
    const { source1, source2 } = contradiction.evidence ?? {}
    candidates.set(key, {
      user_id: userId,
      item1_id: item1Id,
      item2_id: item2Id,
      description: contradiction.description,
      evidence: source1 && source2
        ? { quote1: (swapped ? source2 : source1).quote, quote2: (swapped ? source1 : source2).quote }
        : null,
      configured_model: configuredModel,
    })
  }
  if (candidates.size === 0) return { created: 0, skipped: 0 }

  // The unique index decides what is new, so two scans running at once cannot store a pair twice.
  const { data, error } = await supabaseClient
    .from("contradictions")
    .upsert([...candidates.values()], { onConflict: "user_id,item1_id,item2_id", ignoreDuplicates: true })
    .select("id")
  if (error) throw error

  return { created: data.length, skipped: candidates.size - data.length }
}

export const deleteEntry = async (id: string): Promise<void> => {
  const supabase = createClient()
  const { error } = await supabase.from("knowledge_entries").delete().eq("id", id)

  if (error) throw error
}

export const updateEntry = async (id: string, updates: Partial<KnowledgeEntry>): Promise<void> => {
  const supabase = createClient()

  const dbUpdates: Record<string, unknown> = {}
  if (updates.isFavorite !== undefined) dbUpdates.is_favorite = updates.isFavorite
  if (updates.userNotes !== undefined) dbUpdates.user_notes = updates.userNotes

  const { error } = await supabase.from("knowledge_entries").update(dbUpdates).eq("id", id)

  if (error) throw error
}
