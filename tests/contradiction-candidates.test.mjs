import assert from "node:assert/strict"
import test from "node:test"
import { candidatePairKey, planContradictionCandidates, retainScheduledContradictions } from "../lib/contradiction-candidates.ts"

const entry = (id, tags) => ({ id, distilled: { tags } })
const pairs = (plan) => plan.batches.flatMap((batch) => batch.pairs.map(([a, b]) => candidatePairKey(a, b)))

test("overlapping topics retain bridge pairs omitted by greedy entry grouping", () => {
  const plan = planContradictionCandidates([entry("a", ["x"]), entry("b", ["x", "y"]), entry("c", ["y"])])
  assert.deepEqual(pairs(plan), [candidatePairKey("a", "b"), candidatePairKey("b", "c")])
  assert.equal(plan.skippedPairs, 0)
})

test("21 entries include every related pair, including pairs across the old 20-entry cutoff", () => {
  const entries = Array.from({ length: 21 }, (_, i) => entry(String(i).padStart(2, "0"), ["shared"]))
  const plan = planContradictionCandidates(entries)
  assert.equal(plan.candidatePairs, 210)
  assert.equal(plan.scheduledPairs, 210)
  assert.equal(new Set(pairs(plan)).size, 210)
  assert(pairs(plan).includes(candidatePairKey("19", "20")))
  assert(plan.batches.every((batch) => batch.entries.length <= 20))
})

test("tags are trimmed and case normalized, with no empty-tag or substring matches", () => {
  const plan = planContradictionCandidates([
    entry("a", [" AI ", ""]), entry("b", ["ai"]), entry("c", ["retail"]), entry("d", ["  "]),
  ])
  assert.deepEqual(pairs(plan), [candidatePairKey("a", "b")])
})

test("batch and candidate limits expose exact incomplete coverage", () => {
  const entries = Array.from({ length: 6 }, (_, i) => entry(String(i), ["shared"]))
  const plan = planContradictionCandidates(entries, { maxEntriesPerBatch: 2, maxBatches: 2, maxCandidatePairs: 4 })
  assert.equal(plan.candidatePairs, 15)
  assert.equal(plan.scheduledPairs, 2)
  assert.equal(plan.skippedPairs, 13)
  assert.equal(plan.batches.length, 2)
  const candidateLimited = planContradictionCandidates(entries, { maxCandidatePairs: 4 })
  assert.equal(candidateLimited.scheduledPairs, 4)
  assert.equal(candidateLimited.skippedPairs, 11)
})

test("plans are stable across input order and assign each candidate once", () => {
  const entries = Array.from({ length: 30 }, (_, i) => entry(String(i), ["shared", "another"]))
  const forward = planContradictionCandidates(entries)
  assert.deepEqual(forward, planContradictionCandidates([...entries].reverse()))
  assert.equal(new Set(pairs(forward)).size, forward.scheduledPairs)
  assert.equal(forward.scheduledPairs + forward.skippedPairs, forward.candidatePairs)
})

test("duplicate entry IDs and repeated tags do not produce self-pairs or repeated pairs", () => {
  const plan = planContradictionCandidates([entry("a", ["x", "x"]), entry("a", ["x"]), entry("b", ["x"])])
  assert.equal(plan.totalEntries, 2)
  assert.equal(plan.totalPossiblePairs, 1)
  assert.deepEqual(pairs(plan), [candidatePairKey("a", "b")])
})

test("empty or unrelated selections schedule no calls", () => {
  assert.equal(planContradictionCandidates([]).batches.length, 0)
  assert.equal(planContradictionCandidates([entry("a", ["x"]), entry("b", ["y"])]).batches.length, 0)
})

test("invalid limits cannot silently drop or explode the schedule", () => {
  for (const options of [{ maxBatches: 0 }, { maxEntriesPerBatch: 1 }, { maxCandidatePairs: 0 }, { maxBatches: Infinity }, { maxBatches: 1.2 }]) {
    assert.throws(() => planContradictionCandidates([], options), /Invalid/)
  }
})

test("model output is restricted to scheduled pairs and reverse duplicates are discarded", () => {
  const results = [
    { item1_id: "a", item2_id: "b", description: "first" },
    { item1_id: "b", item2_id: "a", description: "duplicate" },
    { item1_id: "a", item2_id: "a", description: "self" },
    { item1_id: "b", item2_id: "c", description: "outside this batch schedule" },
    { item1_id: "a", item2_id: "unknown", description: "invented ID" },
  ]
  assert.deepEqual(retainScheduledContradictions(results, [["a", "b"]]), [results[0]])
})

test("a dense topic fills the pair budget instead of spending batches on one entry", () => {
  const plan = planContradictionCandidates(Array.from({ length: 100 }, (_, i) => entry(String(i).padStart(3, "0"), ["shared"])))
  assert.equal(plan.batches[0].pairs.length, 190) // every pair among 20 entries
  assert.equal(plan.scheduledPairs, 1000)
  assert.equal(new Set(pairs(plan)).size, 1000)
})

test("random libraries: limits hold, pairs are real and unique, and small plans are complete", () => {
  let seed = 7
  const random = (n) => (seed = seed * 48271 % 2147483647) % n
  for (let run = 0; run < 200; run++) {
    const entries = Array.from({ length: 2 + random(60) }, (_, i) => entry(`e${i}`, Array.from({ length: 1 + random(3) }, () => `t${random(12)}`)))
    const plan = planContradictionCandidates(entries)
    const keys = pairs(plan)
    const tags = new Map(entries.map((item) => [item.id, new Set(item.distilled.tags)]))
    assert.equal(new Set(keys).size, keys.length)
    assert(plan.batches.length <= 8 && keys.length <= 1000)
    for (const batch of plan.batches) {
      const members = new Set(batch.entries.map((item) => item.id))
      assert(batch.pairs.length > 0 && members.size <= 20)
      for (const [a, b] of batch.pairs) assert(a !== b && members.has(a) && members.has(b) && [...tags.get(a)].some((tag) => tags.get(b).has(tag)))
    }
    if (plan.batches.length < 8 && keys.length < 1000) assert.equal(plan.skippedPairs, 0)
  }
})
