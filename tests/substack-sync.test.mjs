import assert from "node:assert/strict"
import test, { beforeEach } from "node:test"
import { app, call, wordVector } from "./support/app.mjs"
import { ALICE, BOB, createDatabase, distilled } from "./support/database.mjs"

const { encryptSubstackSession, decryptSubstackSession } = await import("../lib/substack-session.ts")
const { syncSubstackIntegration, retrySubstackEvent } = await import("../services/substack-sync-service.ts")
const { POST: connect, GET: status, DELETE: disconnect } = await import("../app/api/integrations/substack/route.ts")
const { POST: syncNow } = await import("../app/api/integrations/substack/sync/route.ts")

const db = app.db = await createDatabase()
const COOKIE = "substack.sid=abcdefghijklmnop"
let feed

beforeEach(async () => {
  await db.exec("truncate knowledge_entries, substack_integrations, rate_limit_buckets cascade")
  globalThis.__noesis_rate_limit_store__?.store.clear()
  app.userId = ALICE
  app.calls.generate.length = 0
  app.embed = wordVector
  app.generate = () => JSON.stringify(distilled())
  app.https = (url) => ({ json: { title: "Post", body_text: `Body of ${url.pathname}`, author: { name: "Ann" } } })
  feed = { likes: { status: 200, items: [] }, saves: { status: 200, posts: [] } }
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/user/profile/self")) return Response.json({ id: 42, handle: "alice" })
    const { status: code, ...body } = String(url).includes("/feed/profile/") ? feed.likes : feed.saves
    return Response.json(body, { status: code })
  }
})

const like = (slug) => ({ entity_key: `like-${slug}`, post: { canonical_url: `https://pub.substack.com/p/${slug}` } })
const connected = async () => {
  assert.equal((await call(connect, { method: "POST", body: { sessionCookie: COOKIE } })).status, 200)
  return (await db.query("select * from substack_integrations")).rows[0]
}
const events = async () => (await db.query("select status, error, attempt_count from substack_sync_events order by remote_event_id")).rows

test("a session is encrypted at rest and bound to its owner", async () => {
  const integration = await connected()
  assert(!integration.encrypted_session.includes("abcdefghijklmnop"))
  assert.equal(decryptSubstackSession(integration.encrypted_session, ALICE), COOKIE)
  assert.throws(() => decryptSubstackSession(integration.encrypted_session, BOB))
  assert.notEqual(encryptSubstackSession(COOKIE, ALICE), encryptSubstackSession(COOKIE, ALICE))
  const [version, iv, tag, body] = integration.encrypted_session.split(".")
  assert.throws(() => decryptSubstackSession([version, iv, tag.slice(0, 6), body].join("."), ALICE))
  assert.throws(() => decryptSubstackSession(["v1", iv, tag, body].join("."), ALICE))
  const { json } = await call(status)
  assert.deepEqual([json.integration.remote_handle, json.integration.encrypted_session], ["alice", undefined])
})

test("sessions saved before owner binding still decrypt", async () => {
  const { createCipheriv } = await import("node:crypto")
  const iv = Buffer.alloc(12, 1)
  const cipher = createCipheriv("aes-256-gcm", Buffer.alloc(32, 7), iv)
  const body = Buffer.concat([cipher.update(COOKIE, "utf8"), cipher.final()])
  const stored = ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".")
  assert.equal(decryptSubstackSession(stored, ALICE), COOKIE)
})

test("likes and saves become entries once, even when the same post is both", async () => {
  const integration = await connected()
  feed.likes.items = [like("one"), like("two")]
  feed.saves.posts = [{ id: 1, canonical_url: "https://pub.substack.com/p/one" }]
  assert.deepEqual(await syncSubstackIntegration(app.adminClient(), integration), { discovered: 3, processed: 3 })
  assert.deepEqual(await syncSubstackIntegration(app.adminClient(), integration), { discovered: 3, processed: 0 })
  const { rows } = await db.query("select user_id, original_url from knowledge_entries order by original_url")
  assert.deepEqual(rows, ["one", "two"].map((slug) => ({ user_id: ALICE, original_url: `https://pub.substack.com/p/${slug}` })))
  assert.equal(app.calls.generate.length, 2)
})

test("an expired session asks the reader to reconnect", async () => {
  await connected()
  feed.likes.status = feed.saves.status = 401
  assert.equal((await call(syncNow, { method: "POST" })).status, 502)
  assert.equal((await call(status)).json.integration.status, "reauth_required")
})

test("one failing source does not stop the other", async () => {
  const integration = await connected()
  feed.saves.status = 500
  feed.likes.items = [like("one")]
  assert.equal((await syncSubstackIntegration(app.adminClient(), integration)).processed, 1)
  const { integration: row } = (await call(status)).json
  assert.deepEqual([row.status, row.last_error], ["active", "saved posts: Substack returned 500"])
})

test("two syncs at once spend one model call per article", async () => {
  const integration = await connected()
  feed.likes.items = [like("one"), like("two")]
  await Promise.all([syncSubstackIntegration(app.adminClient(), integration), syncSubstackIntegration(app.adminClient(), integration)])
  assert.equal(app.calls.generate.length, 2)
  assert.equal((await db.query("select id from knowledge_entries")).rows.length, 2)
})

test("a post URL from the feed cannot reach an internal host", async () => {
  const integration = await connected()
  feed.likes.items = [{ entity_key: "x", post: { canonical_url: "http://169.254.169.254/p/meta" } }]
  await syncSubstackIntegration(app.adminClient(), integration)
  assert.deepEqual(await events(), [{ status: "failed", error: "That URL cannot be fetched.", attempt_count: 1 }])
  assert.equal(app.calls.generate.length, 0)
})

test("a failed article makes exactly one attempt per retry and keeps a readable error", async () => {
  const integration = await connected()
  feed.likes.items = [like("one")]
  app.generate = () => { throw Object.assign(new Error("upstream detail with internals"), { status: 503 }) }
  await syncSubstackIntegration(app.adminClient(), integration)
  assert.equal(app.calls.generate.length, 1)
  assert.deepEqual(await events(), [{ status: "failed", error: "The AI service could not distill this article. Please try again.", attempt_count: 1 }])

  const { rows: [{ id }] } = await db.query("select id from substack_sync_events")
  await assert.rejects(retrySubstackEvent(app.adminClient(), BOB, id), /not found/)
  app.generate = () => JSON.stringify(distilled())
  assert.equal(await retrySubstackEvent(app.adminClient(), ALICE, id), 1)
  assert.equal(app.calls.generate.length, 2)
  assert.equal((await events())[0].status, "processed")
})

test("a double-clicked retry runs once and does not blame the quota", async () => {
  const integration = await connected()
  feed.likes.items = [like("one")]
  app.generate = () => { throw Object.assign(new Error("down"), { status: 503 }) }
  await syncSubstackIntegration(app.adminClient(), integration)
  app.calls.generate.length = 0
  app.generate = () => JSON.stringify(distilled())
  const { rows: [{ id }] } = await db.query("select id from substack_sync_events")
  const results = await Promise.allSettled([retrySubstackEvent(app.adminClient(), ALICE, id), retrySubstackEvent(app.adminClient(), ALICE, id)])
  assert.deepEqual(results.map((result) => result.value ?? result.reason.message).sort(), [1, "This article is already being retried"])
  assert.equal(app.calls.generate.length, 1)
  assert.equal((await events())[0].status, "processed")
})

test("a retry refused by the quota makes no model call and keeps the article's own error", async () => {
  const integration = await connected()
  feed.likes.items = [like("one")]
  app.generate = () => { throw Object.assign(new Error("down"), { status: 503 }) }
  await syncSubstackIntegration(app.adminClient(), integration)
  const failed = await events()
  const { rows: [{ id }] } = await db.query("select id from substack_sync_events")
  await db.query("insert into substack_gemini_requests (event_id) select $1 from generate_series(1, 5)", [id])
  app.calls.generate.length = 0
  await assert.rejects(retrySubstackEvent(app.adminClient(), ALICE, id), /quota reached/)
  assert.equal(app.calls.generate.length, 0)
  assert.deepEqual(await events(), failed)
})

test("disconnecting erases the stored session", async () => {
  await connected()
  assert.equal((await call(disconnect, { method: "DELETE" })).status, 200)
  assert.equal((await db.query("select id from substack_integrations")).rows.length, 0)
})
