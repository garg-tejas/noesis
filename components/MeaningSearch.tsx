"use client"

import { useEffect, useState } from "react"
import KnowledgeCard, { type EntryChange } from "@/components/KnowledgeCard"
import { ApiClientError, toUserFacingErrorMessage } from "@/lib/api/client-errors"
import { scheduleAbortableRequest } from "@/lib/request-lifecycle"
import { searchByMeaning } from "@/services/storageService"
import type { SemanticSearchResult, SourceType } from "@/types"

interface MeaningSearchProps {
  query: string
  sourceFilter: SourceType | "all"
  minQualityScore: number
  selectedTags: string[]
  onUpdate: () => void
}

/** Mount with a key made from the query and filters: a new search is a new component. */
export function MeaningSearch({ query, sourceFilter, minQualityScore, selectedTags, onUpdate }: MeaningSearchProps) {
  const [result, setResult] = useState<SemanticSearchResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => scheduleAbortableRequest(
    (signal) => searchByMeaning(query, { sourceFilter, minQualityScore, selectedTags }, signal),
    {
      success: setResult,
      error: (failure) => setError(failure instanceof ApiClientError
        ? toUserFacingErrorMessage(failure, "Search failed.") : "Search failed. Please try again."),
      settled: () => setLoading(false),
    }
  ), [query, sourceFilter, minQualityScore, selectedTags])

  // These results are not part of the dashboard list, so a change to a card is applied here as well.
  const applyChange = (id: string, change: EntryChange) => {
    setResult((current) => current && {
      ...current,
      results: current.results.flatMap((hit) =>
        hit.entry.id !== id ? [hit] : change ? [{ ...hit, entry: { ...hit.entry, ...change } }] : []),
    })
    onUpdate()
  }

  if (loading) return <p role="status" className="desk-label text-muted-foreground py-10">Searching ideas...</p>
  if (error) return <p role="alert" className="border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error}</p>
  return (
    <section aria-label="Search results">
      <p role="status" className="text-sm text-muted-foreground mb-5">
        {result?.results.length ?? 0} results, best match first.
        {result?.mode === "lexical" ? " Meaning search is unavailable right now, so these match your keywords only." : ""}
      </p>
      {result?.results.map(({ entry, matchedBy }) => (
        <div key={entry.id} className="mb-7">
          <p className="desk-label text-primary mb-2">Matched by {matchedBy.join(" and ")}</p>
          <KnowledgeCard entry={entry} onUpdate={(change) => applyChange(entry.id, change)} searchQuery={query} />
        </div>
      ))}
    </section>
  )
}
