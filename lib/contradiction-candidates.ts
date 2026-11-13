/** Deterministic planning only: this module never imports an AI client. */
export interface CandidateEntry {
  id: string
  distilled: { tags: string[] }
}

export type CandidatePair = readonly [string, string]

export function candidatePairKey(first: string, second: string): string {
  return JSON.stringify([first, second].sort())
}

export function retainScheduledContradictions<T extends { item1_id: string; item2_id: string }>(
  results: T[],
  scheduledPairs: CandidatePair[]
): T[] {
  const allowed = new Set(scheduledPairs.map(([first, second]) => candidatePairKey(first, second)))
  const seen = new Set<string>()
  return results.filter((result) => {
    const key = candidatePairKey(result.item1_id, result.item2_id)
    if (!allowed.has(key) || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function planContradictionCandidates<T extends CandidateEntry>(
  entries: T[],
  options: { maxEntriesPerBatch?: number; maxBatches?: number; maxCandidatePairs?: number } = {}
) {
  const { maxEntriesPerBatch = 20, maxBatches = 8, maxCandidatePairs = 1000 } = options
  for (const [name, value, minimum] of [
    ["maxEntriesPerBatch", maxEntriesPerBatch, 2],
    ["maxBatches", maxBatches, 1],
    ["maxCandidatePairs", maxCandidatePairs, 1],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`Invalid ${name}`)
  }
  const uniqueEntries = [...new Map(entries.map((entry) => [entry.id, entry])).values()]
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const tags = uniqueEntries.map((entry) => new Set(entry.distilled.tags
    .map((tag) => tag.trim().toLowerCase()).filter(Boolean)))
  const candidates: CandidatePair[] = []
  let candidatePairs = 0
  for (let i = 0; i < uniqueEntries.length; i++) {
    for (let j = i + 1; j < uniqueEntries.length; j++) {
      if (![...tags[i]].some((tag) => tags[j].has(tag))) continue
      candidatePairs++
      if (candidates.length < maxCandidatePairs) candidates.push([uniqueEntries[i].id, uniqueEntries[j].id])
    }
  }

  const batches: { entries: T[]; pairs: CandidatePair[] }[] = []
  const entryById = new Map(uniqueEntries.map((entry) => [entry.id, entry]))
  let currentIds = new Set<string>()
  let currentPairs: CandidatePair[] = []
  function flush() {
    if (!currentPairs.length) return
    batches.push({ entries: [...currentIds].map((id) => entryById.get(id)!), pairs: currentPairs })
    currentIds = new Set()
    currentPairs = []
  }
  for (const pair of candidates) {
    const needed = pair.filter((id) => !currentIds.has(id)).length
    if (currentIds.size + needed > maxEntriesPerBatch) flush()
    if (batches.length >= maxBatches) break
    pair.forEach((id) => currentIds.add(id))
    currentPairs.push(pair)
  }
  flush()
  const scheduledPairs = batches.reduce((sum, batch) => sum + batch.pairs.length, 0)
  return {
    batches,
    candidatePairs,
    scheduledPairs,
    skippedPairs: candidatePairs - scheduledPairs,
    totalEntries: uniqueEntries.length,
    totalPossiblePairs: uniqueEntries.length * (uniqueEntries.length - 1) / 2,
    limits: { maxEntriesPerBatch, maxBatches, maxCandidatePairs },
  }
}
