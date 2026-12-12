import assert from "node:assert/strict"
import test from "node:test"
import { consumeRateLimit } from "../lib/api/rate-limit.ts"

const input = (key, overrides = {}) => ({ namespace: "t", key, limit: 2, windowMs: 60_000, ...overrides })

test("allows up to the limit then blocks with a retry hint", () => {
  const key = `a-${Math.random()}`
  assert.equal(consumeRateLimit(input(key)).remaining, 1)
  assert.equal(consumeRateLimit(input(key)).remaining, 0)
  const blocked = consumeRateLimit(input(key))
  assert.equal(blocked.allowed, false)
  assert.ok(blocked.retryAfterSeconds >= 1 && blocked.retryAfterSeconds <= 60)
})

test("buckets are isolated by key and namespace", () => {
  const key = `b-${Math.random()}`
  consumeRateLimit(input(key, { limit: 1 }))
  assert.equal(consumeRateLimit(input(key, { limit: 1 })).allowed, false)
  assert.equal(consumeRateLimit(input(`${key}-other`, { limit: 1 })).allowed, true)
  assert.equal(consumeRateLimit(input(key, { limit: 1, namespace: "other" })).allowed, true)
})

test("a bucket resets after its window", async (t) => {
  const key = `c-${Math.random()}`
  const realNow = Date.now
  t.after(() => {
    Date.now = realNow
  })
  consumeRateLimit(input(key, { limit: 1, windowMs: 1000 }))
  assert.equal(consumeRateLimit(input(key, { limit: 1, windowMs: 1000 })).allowed, false)
  Date.now = () => realNow() + 1500
  assert.equal(consumeRateLimit(input(key, { limit: 1, windowMs: 1000 })).allowed, true)
})

test("invalid limit and window are clamped to safe minimums", () => {
  const result = consumeRateLimit(input(`d-${Math.random()}`, { limit: 0, windowMs: 5 }))
  assert.equal(result.allowed, true)
  assert.equal(result.limit, 1)
  assert.equal(result.windowMs, 1000)
})
