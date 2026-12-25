import type {
  KnowledgeEntry,
  Contradiction,
  ContradictionRecord,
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

const mapDbRowToContradictionRecord = (row: {
  id: string
  user_id: string
  item1_id: string
  item2_id: string
  description: string
  created_at: string
}): ContradictionRecord => ({
  id: row.id,
  userId: row.user_id,
  item1Id: row.item1_id,
  item2Id: row.item2_id,
  description: row.description,
  createdAt: row.created_at,
})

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

export interface PaginationOptions {
  page?: number
  limit?: number
}

export interface EntryQueryOptions extends PaginationOptions {
  searchQuery?: string
  minQualityScore?: number
  selectedTags?: string[]
  sourceFilter?: SourceType | "all"
  showLowQuality?: boolean
}

export interface PaginatedResult<T> {
  data: T[]
  pagination: {
    page: number
    limit: number
    total: number
    totalPages: number
    hasMore: boolean
  }
}

export interface EntrySearchResult extends PaginatedResult<KnowledgeEntry> {
  availableTags: string[]
}

const normalizeTag = (tag: string) => tag.trim().toLowerCase()

const matchesSearchQuery = (entry: KnowledgeEntry, searchQuery: string): boolean => {
  const q = searchQuery.toLowerCase()

  if (
    entry.distilled.context.toLowerCase().includes(q) ||
    entry.author.toLowerCase().includes(q) ||
    (entry.userNotes || "").toLowerCase().includes(q) ||
    (entry.rawText || "").toLowerCase().includes(q)
  ) {
    return true
  }

  for (const idea of entry.distilled.core_ideas) {
    if (idea.toLowerCase().includes(q)) return true
  }

  for (const actionable of entry.distilled.actionables) {
    if (actionable.toLowerCase().includes(q)) return true
  }

  for (const tag of entry.distilled.tags) {
    if (tag.toLowerCase().includes(q)) return true
  }

  return false
}

const applyEntryFilters = (
  entries: KnowledgeEntry[],
  options: EntryQueryOptions
): { filteredEntries: KnowledgeEntry[]; availableTags: string[] } => {
  const searchQuery = options.searchQuery?.trim() || ""
  const minQualityScore = options.minQualityScore ?? 0
  const showLowQuality = options.showLowQuality ?? false
  const sourceFilter = options.sourceFilter ?? "all"
  const selectedTagKeys = Array.from(
    new Set((options.selectedTags || []).map(normalizeTag).filter(Boolean))
  )

  const effectiveMinQualityScore = Math.max(
    minQualityScore,
    showLowQuality ? 0 : 40
  )

  const baseEntries = entries.filter((entry) => {
    if (entry.distilled.quality_score < effectiveMinQualityScore) return false
    if (sourceFilter !== "all" && entry.sourceType !== sourceFilter) return false
    if (searchQuery && !matchesSearchQuery(entry, searchQuery)) return false
    return true
  })

  const availableTagMap = new Map<string, string>()
  baseEntries.forEach((entry) => {
    entry.distilled.tags.forEach((tag) => {
      const key = normalizeTag(tag)
      if (key && !availableTagMap.has(key)) {
        availableTagMap.set(key, tag)
      }
    })
  })
  const availableTags = Array.from(availableTagMap.values()).sort((a, b) =>
    a.localeCompare(b)
  )

  if (selectedTagKeys.length === 0) {
    return { filteredEntries: baseEntries, availableTags }
  }

  const selectedTagSet = new Set(selectedTagKeys)
  const filteredEntries = baseEntries.filter((entry) =>
    entry.distilled.tags.some((tag) => selectedTagSet.has(normalizeTag(tag)))
  )

  return { filteredEntries, availableTags }
}

const paginateEntries = (
  entries: KnowledgeEntry[],
  page: number,
  limit: number,
  availableTags: string[]
): EntrySearchResult => {
  const total = entries.length
  const totalPages = total > 0 ? Math.ceil(total / limit) : 0
  const safePage = totalPages === 0 ? 1 : Math.min(page, totalPages)
  const offset = (safePage - 1) * limit
  const data = entries.slice(offset, offset + limit)

  return {
    data,
    availableTags,
    pagination: {
      page: safePage,
      limit,
      total,
      totalPages,
      hasMore: safePage < totalPages,
    },
  }
}

const collectAvailableTagsFromDistilledOnly = (
  rows: Array<{ distilled: KnowledgeEntry["distilled"] | null }>
): string[] => {
  const availableTagMap = new Map<string, string>()
  for (const row of rows) {
    const tags = row.distilled?.tags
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

export const searchEntriesForUser = async (
  options: EntryQueryOptions,
  userId: string,
  supabaseClient: Awaited<ReturnType<typeof createServerClient>>
): Promise<EntrySearchResult> => {
  const page = options.page ?? 1
  const limit = options.limit ?? 20
  const searchQuery = options.searchQuery?.trim() || ""
  const selectedTags = options.selectedTags ?? []
  const needsMemoryFilter = searchQuery.length > 0 || selectedTags.length > 0

  const minQualityScore = options.minQualityScore ?? 0
  const showLowQuality = options.showLowQuality ?? false
  const sourceFilter = options.sourceFilter ?? "all"
  const effectiveMinQualityScore = Math.max(
    minQualityScore,
    showLowQuality ? 0 : 40
  )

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

  if (!needsMemoryFilter) {
    const countHead = await buildFilteredSelect("id", { count: "exact", head: true })
    if (countHead.error) throw countHead.error
    const total = countHead.count ?? 0
    const totalPages = total > 0 ? Math.ceil(total / limit) : 0
    const safePage = totalPages === 0 ? 1 : Math.min(page, totalPages)
    const from = (safePage - 1) * limit
    const to = from + limit - 1

    const { data, error } = await buildFilteredSelect(ENTRY_COLUMNS).range(from, to)

    if (error) throw error

    const mapped = ((data || []) as unknown as KnowledgeEntryDbRow[]).map(mapDbRowToEntry)

    const availableTags = collectAvailableTagsFromDistilledOnly(
      await fetchAllRows((from, to) => buildFilteredSelect("distilled").range(from, to))
    )

    return {
      data: mapped,
      availableTags,
      pagination: {
        page: safePage,
        limit,
        total,
        totalPages,
        hasMore: safePage < totalPages,
      },
    }
  }

  const rows = await fetchAllRows<KnowledgeEntryDbRow>((from, to) => buildFilteredSelect(ENTRY_COLUMNS).range(from, to))
  const allEntries = rows.map(mapDbRowToEntry)
  const { filteredEntries, availableTags } = applyEntryFilters(allEntries, options)

  return paginateEntries(filteredEntries, page, limit, availableTags)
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
  if (entryIds.length === 0) return []

  const uniqueEntryIds = Array.from(new Set(entryIds))
  const entries: KnowledgeEntry[] = []
  // IDs travel in the query string, so long lists are split to stay under URL limits.
  for (let start = 0; start < uniqueEntryIds.length; start += 100) {
    const { data, error } = await supabaseClient
      .from("knowledge_entries")
      .select(ENTRY_COLUMNS)
      .eq("user_id", userId)
      .in("id", uniqueEntryIds.slice(start, start + 100))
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
  records: ContradictionRecord[]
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
    const description = contradiction.description.trim()
    if (contradiction.item1_id === contradiction.item2_id || !description) continue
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
      description,
      evidence: source1 && source2
        ? { quote1: (swapped ? source2 : source1).quote, quote2: (swapped ? source1 : source2).quote }
        : null,
      configured_model: configuredModel,
    })
  }
  if (candidates.size === 0) return { created: 0, skipped: contradictions.length, records: [] }

  // The unique index decides what is new, so two scans running at once cannot store a pair twice.
  const { data, error } = await supabaseClient
    .from("contradictions")
    .upsert([...candidates.values()], { onConflict: "user_id,item1_id,item2_id", ignoreDuplicates: true })
    .select("id, user_id, item1_id, item2_id, description, created_at")
  if (error) throw error

  const records = (data || []).map(mapDbRowToContradictionRecord)
  return { created: records.length, skipped: candidates.size - records.length, records }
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
