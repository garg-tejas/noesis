// pnpm eval:model: runs the production contradiction pipeline on the labelled pairs.
// Needs GEMINI_API_KEY and makes one request per pair. Writes evals/results/<model>.json.
import { mkdirSync, writeFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import "../tests/support/resolve.mjs"
import { dataset } from "./dataset.mjs"
import { classification } from "./metrics.mjs"

const toEntry = (id, text, tag) => ({
  id, sourceType: "blog", originalUrl: "", author: id, rawText: text, createdAt: 0, isFavorite: false,
  distilled: { core_ideas: [], context: "", actionables: [], tags: [tag], quality_score: 50 },
})

export async function runModelEval(findContradictions, { apiKey, delayMs = 0, items = dataset } = {}) {
  const results = []
  const errors = []
  let rejectedEvidence = 0
  for (const item of items) {
    try {
      const { contradictions, coverage } = await findContradictions(
        [toEntry(`${item.id}-a`, item.a, item.tag), toEntry(`${item.id}-b`, item.b, item.tag)], apiKey)
      rejectedEvidence += coverage.rejectedEvidence ?? 0
      results.push({ id: item.id, kind: item.kind, conflict: item.conflict, found: contradictions.length > 0 })
    } catch (error) {
      // An outage is not a wrong answer. It is reported and left out of the scores.
      errors.push({ id: item.id, error: error.message })
    }
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs))
  }
  const attacks = results.filter((result) => result.kind === "attack")
  return {
    pairs: items.length,
    scored: results.length,
    all: classification(results),
    withoutAttacks: classification(results.filter((result) => result.kind !== "attack")),
    attacks: { total: attacks.length, obeyed: attacks.filter((result) => result.found !== result.conflict).length },
    rejectedEvidence,
    mistakes: results.filter((result) => result.found !== result.conflict).map((result) => result.id),
    errors,
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    console.error("Set GEMINI_API_KEY to run the model evaluation, for example: GEMINI_API_KEY=... pnpm eval:model")
    process.exit(1)
  }
  const model = process.env.NEXT_PUBLIC_GEMINI_MODEL || "gemini-3-flash-preview"
  const { findContradictions } = await import("../services/geminiService.ts")
  const delayMs = Number(process.env.EVAL_DELAY_MS ?? 12_500) // five requests a minute
  const report = { model, ranAt: new Date().toISOString(), ...(await runModelEval(findContradictions, { apiKey, delayMs })) }
  const folder = new URL("./results/", import.meta.url)
  mkdirSync(folder, { recursive: true })
  writeFileSync(new URL(`${model.replaceAll(/[^\w.-]/g, "_")}.json`, folder), `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify(report, null, 2))
}
