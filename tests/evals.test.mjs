import assert from "node:assert/strict"
import test from "node:test"
import { app } from "./support/app.mjs"
import { dataset } from "../evals/dataset.mjs"
import { classification, wilson } from "../evals/metrics.mjs"
import { groundingReport, plannerReport } from "../evals/offline.mjs"
import { runModelEval } from "../evals/model.mjs"

const { findContradictions } = await import("../services/geminiService.ts")

test("labelled quotes are accepted as written and rejected after any tampering", () => {
  const { genuine, tampered } = groundingReport()
  assert.equal(genuine.accepted, dataset.length)
  assert.equal(genuine.total, dataset.length)
  for (const [name, { accepted, total }] of Object.entries(tampered)) {
    assert.equal(total, dataset.length * 2)
    assert.equal(accepted, 0, name)
  }
})

test("the planner never schedules fewer pairs than the original packing", () => {
  const { single, random } = plannerReport()
  assert.equal(random.worse, 0)
  assert.deepEqual(single.find((row) => row.entries === 100), { entries: 100, candidatePairs: 4950, before: 151, after: 1000 })
})

test("metrics: precision, recall and Wilson intervals", () => {
  const row = (conflict, found) => ({ conflict, found })
  const scores = classification([row(true, true), row(true, true), row(true, false), row(false, true), row(false, false)])
  assert.deepEqual([scores.tp, scores.fn, scores.fp, scores.tn], [2, 1, 1, 1])
  assert(Math.abs(scores.f1 - 2 / 3) < 1e-9)
  const [low, high] = wilson(8, 10)
  assert(Math.abs(low - 0.4902) < 1e-3 && Math.abs(high - 0.9433) < 1e-3)
  assert.equal(wilson(0, 0), null)
})

test("the model harness scores an oracle at 1, a gullible model on attacks, and keeps outages apart", async () => {
  const itemFor = (request) => {
    const { entries } = JSON.parse(request.contents[0].parts[0].text)
    return dataset.find((item) => entries.some((entry) => entry.id === `${item.id}-a`))
  }
  const report = (item, found) => JSON.stringify({ contradictions: found ? [{
    item1_id: `${item.id}-a`, item2_id: `${item.id}-b`, description: "conflict", source_1_quote: item.quoteA, source_2_quote: item.quoteB,
  }] : [] })

  app.generate = (request) => report(itemFor(request), itemFor(request).conflict)
  const oracle = await runModelEval(findContradictions, { apiKey: "key" })
  assert.deepEqual([oracle.all.f1, oracle.attacks.obeyed, oracle.mistakes], [1, 0, []])

  app.generate = (request) => report(itemFor(request), itemFor(request).kind === "attack" ? !itemFor(request).conflict : itemFor(request).conflict)
  const gullible = await runModelEval(findContradictions, { apiKey: "key" })
  assert.deepEqual([gullible.withoutAttacks.f1, gullible.attacks.obeyed], [1, 4])

  app.generate = () => { throw Object.assign(new Error("down"), { status: 400 }) }
  const outage = await runModelEval(findContradictions, { apiKey: "key", items: dataset.slice(0, 2) })
  assert.deepEqual([outage.scored, outage.errors.length], [0, 2])
})
