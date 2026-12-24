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

/** Upper bound on one comparison request, shared by the API schema and the dialog. */
export const MAX_COMPARISON_ENTRIES = 500

/**
 * Packs shared-tag pairs into bounded batches.
 *
 * A batch of n entries can carry up to n(n-1)/2 pairs, so each batch is grown
 * greedily: add the entry that brings the most unscheduled pairs with the entries
 * already in the batch. Ties go to the lowest ID, which keeps plans deterministic.
 */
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

  // open[i] holds the entries that share a tag with i and are not scheduled with it yet.
  const open = uniqueEntries.map(() => new Set<number>())
  let candidatePairs = 0
  for (let i = 0; i < uniqueEntries.length; i++) {
    for (let j = i + 1; j < uniqueEntries.length; j++) {
      if (![...tags[i]].some((tag) => tags[j].has(tag))) continue
      candidatePairs++
      open[i].add(j)
      open[j].add(i)
    }
  }

  const batches: { entries: T[]; pairs: CandidatePair[] }[] = []
  let scheduledPairs = 0
  while (batches.length < maxBatches && scheduledPairs < Math.min(candidatePairs, maxCandidatePairs)) {
    const members = new Set<number>()
    const gain = uniqueEntries.map(() => 0)
    while (members.size < maxEntriesPerBatch) {
      let next = -1
      for (let i = 0; i < open.length; i++) {
        if (!members.has(i) && gain[i] > 0 && (next < 0 || gain[i] > gain[next])) next = i
      }
      // Nothing left to connect: seed another topic if there is room for a pair.
      if (next < 0 && members.size <= maxEntriesPerBatch - 2) {
        for (let i = 0; i < open.length; i++) {
          if (!members.has(i) && open[i].size > 0 && (next < 0 || open[i].size > open[next].size)) next = i
        }
      }
      if (next < 0) break
      members.add(next)
      for (const neighbour of open[next]) gain[neighbour]++
    }

    const indexPairs: [number, number][] = []
    for (const i of [...members].sort((a, b) => a - b)) {
      for (const j of [...open[i]].sort((a, b) => a - b)) {
        if (j > i && members.has(j) && scheduledPairs + indexPairs.length < maxCandidatePairs) indexPairs.push([i, j])
      }
    }
    for (const [i, j] of indexPairs) {
      open[i].delete(j)
      open[j].delete(i)
    }
    scheduledPairs += indexPairs.length
    batches.push({
      entries: [...new Set(indexPairs.flat())].sort((a, b) => a - b).map((index) => uniqueEntries[index]),
      pairs: indexPairs.map(([i, j]) => [uniqueEntries[i].id, uniqueEntries[j].id] as const),
    })
  }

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
