// pnpm eval: the parts of the pipeline that do not depend on a model. No key, no network.
import { pathToFileURL } from "node:url"
import "../tests/support/resolve.mjs"
import { dataset } from "./dataset.mjs"

const { planContradictionCandidates } = await import("../lib/contradiction-candidates.ts")
const { groundContradiction } = await import("../lib/contradiction-evidence.ts")

/** The packing this project started with: walk the pairs in ID order, flush when a batch is full. */
function sequentialScheduledPairs(entries, maxEntries = 20, maxBatches = 8, maxPairs = 1000) {
  const candidates = []
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      if (entries[i].distilled.tags.some((tag) => entries[j].distilled.tags.includes(tag))) candidates.push([i, j])
    }
  }
  let batches = 0, scheduled = 0, open = 0, members = new Set()
  for (const pair of candidates.slice(0, maxPairs)) {
    if (members.size + pair.filter((index) => !members.has(index)).length > maxEntries) {
      batches++; scheduled += open; open = 0; members = new Set()
    }
    if (batches >= maxBatches) return scheduled
    pair.forEach((index) => members.add(index))
    open++
  }
  return scheduled + open
}

function randomLibraries(count) {
  let seed = 1
  const random = (n) => (seed = seed * 48271 % 2147483647) % n
  return Array.from({ length: count }, () => {
    const topics = 1 + random(30)
    return Array.from({ length: 5 + random(120) }, (_, i) => ({
      id: String(i).padStart(4, "0"),
      distilled: { tags: Array.from({ length: 1 + random(4) }, () => `t${random(topics)}`) },
    }))
  })
}

export function plannerReport() {
  const single = [50, 100, 200].map((size) => {
    const entries = Array.from({ length: size }, (_, i) => ({ id: String(i).padStart(4, "0"), distilled: { tags: ["shared"] } }))
    const plan = planContradictionCandidates(entries)
    return { entries: size, candidatePairs: plan.candidatePairs, before: sequentialScheduledPairs(entries), after: plan.scheduledPairs }
  })
  const random = { libraries: 0, better: 0, equal: 0, worse: 0 }
  for (const entries of randomLibraries(1000)) {
    const difference = planContradictionCandidates(entries).scheduledPairs - sequentialScheduledPairs(entries)
    random.libraries++
    random[difference > 0 ? "better" : difference < 0 ? "worse" : "equal"]++
  }
  return { single, random }
}

const MUTATIONS = {
  paraphrase: (quote) => quote.replace(/(\w+)( \w+)$|(\w+)(\W*)$/, "something else"),
  "case change": (quote) => quote === quote.toUpperCase() ? quote.toLowerCase() : quote.toUpperCase(),
  "dropped word": (quote) => quote.split(" ").filter((_, index, words) => index !== Math.floor(words.length / 2)).join(" "),
  "added word": (quote) => quote.replace(" ", " really "),
  "doubled space": (quote) => quote.replace(" ", "  "),
  "smart quotes": (quote) => `“${quote}”`,
  "spliced ending": (quote, other) => `${quote.slice(0, -8)}${other.slice(-12)}`,
  "wrong source": (_quote, other) => other,
  "too short": (quote) => quote.slice(0, 10),
}

/** Every labelled quote must pass as written and fail after each kind of tampering. */
export function groundingReport() {
  const report = { genuine: { accepted: 0, total: 0 }, tampered: Object.fromEntries(Object.keys(MUTATIONS).map((name) => [name, { accepted: 0, total: 0 }])) }
  for (const item of dataset) {
    const entries = new Map([["a", { id: "a", rawText: item.a }], ["b", { id: "b", rawText: item.b }]])
    const check = (quoteA, quoteB) => groundContradiction({ item1_id: "a", item2_id: "b", description: "x", source_1_quote: quoteA, source_2_quote: quoteB }, entries) !== null
    report.genuine.total++
    report.genuine.accepted += Number(check(item.quoteA, item.quoteB))
    for (const [name, mutate] of Object.entries(MUTATIONS)) {
      const row = report.tampered[name]
      row.total += 2
      row.accepted += Number(check(mutate(item.quoteA, item.quoteB), item.quoteB)) + Number(check(item.quoteA, mutate(item.quoteB, item.quoteA)))
    }
  }
  return report
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const planner = plannerReport()
  console.log("Pairs compared in 8 batches of 20, one shared topic")
  console.table(planner.single)
  console.log("Random libraries, scheduled pairs against the original packing", planner.random)
  const grounding = groundingReport()
  console.log("Genuine quotes", grounding.genuine)
  console.table(grounding.tampered)
}
