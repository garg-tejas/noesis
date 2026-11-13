import assert from "node:assert/strict"
import test from "node:test"
import { contradictionRequestKey, scheduleAbortableRequest } from "../lib/request-lifecycle.ts"

function deferred() {
  let resolve, reject
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))
function observer(events) {
  return {
    success: (value) => events.push(["success", value]),
    error: (error) => events.push(["error", error.message]),
    settled: () => events.push(["settled"]),
  }
}

test("strict-mode setup/cleanup/setup schedules only the surviving request", async () => {
  let requests = 0
  const events = []
  const request = async () => { requests++; return "latest" }
  const discarded = scheduleAbortableRequest(request, observer(events))
  discarded()
  const cleanup = scheduleAbortableRequest(request, observer(events))
  await tick()
  assert.equal(requests, 1)
  assert.deepEqual(events, [["success", "latest"], ["settled"]])
  cleanup()
})

test("closing aborts active fetch and ignores an upstream success even if it ignores abort", async () => {
  const pending = deferred()
  const events = []
  let signal
  const cleanup = scheduleAbortableRequest((value) => { signal = value; return pending.promise }, observer(events))
  await tick()
  cleanup()
  assert.equal(signal.aborted, true)
  pending.resolve("stale")
  await tick()
  assert.deepEqual(events, [])
})

test("entries changing or reopening replaces the request without stale callbacks", async () => {
  const old = deferred()
  const current = deferred()
  const events = []
  const cleanupOld = scheduleAbortableRequest(() => old.promise, observer(events))
  await tick()
  cleanupOld()
  const cleanupCurrent = scheduleAbortableRequest(() => current.promise, observer(events))
  await tick()
  current.resolve("new entries")
  await tick()
  old.resolve("old entries")
  await tick()
  assert.deepEqual(events, [["success", "new entries"], ["settled"]])
  cleanupCurrent()
})

test("aborted old failures cannot replace the current result or clear its loading state", async () => {
  const old = deferred()
  const current = deferred()
  const events = []
  const cleanupOld = scheduleAbortableRequest(() => old.promise, observer(events))
  await tick()
  cleanupOld()
  const cleanupCurrent = scheduleAbortableRequest(() => current.promise, observer(events))
  await tick()
  old.reject(new Error("old failure"))
  await tick()
  assert.deepEqual(events, [])
  current.resolve("current")
  await tick()
  assert.deepEqual(events, [["success", "current"], ["settled"]])
  cleanupCurrent()
})

test("current failures are reported and settled once", async () => {
  const events = []
  const cleanup = scheduleAbortableRequest(async () => { throw new Error("current failure") }, observer(events))
  await tick()
  assert.deepEqual(events, [["error", "current failure"], ["settled"]])
  cleanup()
  cleanup()
})

test("fresh entry array references, ID order, and duplicates keep a stable selection key", () => {
  assert.equal(contradictionRequestKey(["b", "a", "a"]), contradictionRequestKey(["a", "b"]))
  assert.notEqual(contradictionRequestKey(["a", "b"]), contradictionRequestKey(["a", "c"]))
  assert.deepEqual(JSON.parse(contradictionRequestKey(["b", "a"])), ["a", "b"])
})
