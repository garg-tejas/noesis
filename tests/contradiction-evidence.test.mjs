import assert from "node:assert/strict"
import test from "node:test"
import { groundContradiction, hasSourceEvidence, matchSourceQuote, sourceExcerpt, SOURCE_EXCERPT_LIMIT } from "../lib/contradiction-evidence.ts"

const first = { id: "a", rawText: "Context: always normalize the input before comparing values. End." }
const second = { id: "b", rawText: "Context: preserve the original input before comparing values. End." }
const proposal = {
  item1_id: "a", item2_id: "b", description: "Different advice that still requires contextual review.",
  source_1_quote: "always normalize the input before comparing values.",
  source_2_quote: "preserve the original input before comparing values.",
}

test("returns exact source spans with original text and entry identity", () => {
  const result = groundContradiction(proposal, new Map([["a", first], ["b", second]]))
  assert.equal(result.evidence.kind, "stored_source_excerpt")
  for (const [source, entry] of [[result.evidence.source1, first], [result.evidence.source2, second]]) {
    assert.equal(source.entryId, entry.id)
    assert.equal(entry.rawText.slice(source.start, source.end), source.quote)
    assert.equal(source.sourceLength, entry.rawText.length)
  }
})

test("rejects a plausible paraphrase instead of presenting it as a quote", () => {
  assert.equal(groundContradiction({ ...proposal, source_1_quote: "Always normalise the input before comparing values." }, new Map([["a", first], ["b", second]])), null)
})

test("both passages must match their assigned sources, not the other source", () => {
  assert.equal(groundContradiction({ ...proposal, source_2_quote: proposal.source_1_quote }, new Map([["a", first], ["b", second]])), null)
})

test("missing source text is never replaced by a distilled summary", () => {
  const unavailable = { id: "b", distilled: { core_ideas: [proposal.source_2_quote] } }
  assert.equal(hasSourceEvidence(unavailable), false)
  assert.equal(groundContradiction(proposal, new Map([["a", first], ["b", unavailable]])), null)
})

test("unknown and self-referential sources are rejected", () => {
  const entries = new Map([["a", first], ["b", second]])
  assert.equal(groundContradiction({ ...proposal, item2_id: "missing" }, entries), null)
  assert.equal(groundContradiction({ ...proposal, item2_id: "a" }, entries), null)
})

test("empty, tiny, oversized or non-string proposed passages are rejected", () => {
  for (const value of [undefined, null, 16, "", "always", " ", "a".repeat(1201)]) {
    assert.equal(matchSourceQuote(first, value), null)
  }
})

test("passages outside the disclosed excerpt are not accepted", () => {
  const entry = { id: "long", rawText: "a".repeat(SOURCE_EXCERPT_LIMIT) + "A distinctive passage after the allowed excerpt." }
  assert.equal(sourceExcerpt(entry).length, SOURCE_EXCERPT_LIMIT)
  assert.equal(matchSourceQuote(entry, "A distinctive passage after the allowed excerpt."), null)
})

test("matching is case-sensitive and preserves internal whitespace", () => {
  const entry = { id: "spacing", rawText: "An original sentence\nwith exact line breaks." }
  assert(matchSourceQuote(entry, "An original sentence\nwith exact line breaks."))
  assert.equal(matchSourceQuote(entry, "An original sentence with exact line breaks."), null)
})

test("surrounding whitespace is removed without shifting source offsets", () => {
  const result = matchSourceQuote(first, "  " + proposal.source_1_quote + "  ")
  assert.equal(first.rawText.slice(result.start, result.end), proposal.source_1_quote)
})
