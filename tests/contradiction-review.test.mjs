import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { createContradictionReview, SOURCE_EXCERPT_LIMIT } from "../lib/contradiction-evidence.ts"

const entries = [
  { id: "b", rawText: "Context: preserve the original input before comparing values.", originalUrl: "https://example.com/b", distilled: { tags: ["comparison"] } },
  { id: "a", rawText: "😀 Context: always normalize the input before comparing values.", author: "Author A", distilled: { tags: ["comparison"] } },
]
const findings = [{
  item1_id: "a", item2_id: "b", description: "Review the context of the advice.",
  evidence: {
    source1: { quote: "always normalize the input before comparing values.", start: 999, end: 1000 },
    source2: { quote: "preserve the original input before comparing values." },
  },
}]
const coverage = { candidatePairs: 1, analyzedPairs: 1, skippedPairs: 0, complete: true }
const options = { configuredModel: "configured-model-alias", generatedAt: "2026-10-23T12:00:00.000Z" }
const hash = (value) => createHash("sha256").update(value, "utf8").digest("hex")

test("exports portable source snapshots with independently verifiable UTF-8 hashes", async () => {
  const report = JSON.parse(JSON.stringify(await createContradictionReview(entries, findings, coverage, options)))
  assert.equal(report.protocol, "noesis-source-review-v1")
  assert.deepEqual(report.sources.map((source) => source.entryId), ["a", "b"])
  for (const source of report.sources) {
    assert.equal(source.excerptSha256, hash(source.excerpt))
    assert.equal(source.sourceSha256, source.excerptSha256)
    assert.equal(source.truncated, false)
  }
  assert.equal(report.configuredModel, options.configuredModel)
  assert.equal(report.resolvedModelRevision, null)
  assert.equal(report.generatedAt, options.generatedAt)
})

test("recomputes evidence offsets from server text and documents Unicode offset units", async () => {
  const report = await createContradictionReview(entries, findings, coverage, options)
  assert.equal(report.offsetUnit, "UTF-16 code units")
  for (const evidence of Object.values(report.findings[0].evidence).filter((value) => typeof value === "object")) {
    const source = report.sources.find((source) => source.entryId === evidence.entryId)
    assert.equal(source.excerpt.slice(evidence.start, evidence.end), evidence.quote)
    assert.notEqual(evidence.start, 999)
  }
})

test("rejects stale or fabricated passages instead of exporting an unsupported claim", async () => {
  const changed = entries.map((entry) => entry.id === "a" ? { ...entry, rawText: "An edited source no longer contains the matched passage." } : entry)
  await assert.rejects(createContradictionReview(changed, findings, coverage, options), /matching source evidence/)
  await assert.rejects(createContradictionReview(entries, [{ ...findings[0], evidence: undefined }], coverage, options), /matching source evidence/)
})

test("records capped source identity without claiming to preserve the omitted suffix", async () => {
  const rawText = entries[0].rawText + "z".repeat(SOURCE_EXCERPT_LIMIT)
  const report = await createContradictionReview([{ ...entries[0], rawText }], [], coverage, options)
  const source = report.sources[0]
  assert.equal(source.excerpt.length, SOURCE_EXCERPT_LIMIT)
  assert.equal(source.sourceLength, rawText.length)
  assert.equal(source.truncated, true)
  assert.equal(source.sourceSha256, hash(rawText))
  assert.notEqual(source.sourceSha256, source.excerptSha256)
})

test("snapshots coverage, tags, and findings independently from later mutable inputs", async () => {
  const localEntries = structuredClone(entries)
  const localFindings = structuredClone(findings)
  const localCoverage = structuredClone(coverage)
  const report = await createContradictionReview(localEntries, localFindings, localCoverage, options)
  localEntries[0].distilled.tags.push("edited")
  localFindings[0].description = "Edited later"
  localCoverage.complete = false
  assert.deepEqual(report.sources.find((source) => source.entryId === "b").tags, ["comparison"])
  assert.equal(report.findings[0].description, findings[0].description)
  assert.equal(report.coverage.complete, true)
})

test("an empty partial review preserves missing-source and scan coverage", async () => {
  const partial = { ...coverage, complete: false, analyzedPairs: 0, skippedPairs: 1, sourceUnavailablePairs: 1 }
  const report = await createContradictionReview([{ id: "missing" }], [], partial, options)
  assert.equal(report.sources[0].sourceAvailable, false)
  assert.equal(report.sources[0].excerpt, "")
  assert.equal(report.sources[0].sourceSha256, hash(""))
  assert.deepEqual(report.coverage, partial)
  assert.deepEqual(report.findings, [])
})

test("rejects duplicate source identity and invalid report dates", async () => {
  await assert.rejects(createContradictionReview([entries[0], entries[0]], [], coverage, options), /unique/)
  await assert.rejects(createContradictionReview(entries, [], coverage, { ...options, generatedAt: "not a date" }), /timestamp/)
})
