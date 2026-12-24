import assert from "node:assert/strict"
import test from "node:test"
import { addEntry, ALICE, as, BOB, createDatabase, distilled, migrations, readMigration } from "./support/database.mjs"

const vectorOf = (...values) => JSON.stringify([...values, ...new Array(768 - values.length).fill(0)])

test("tenant isolation in the database itself", async (t) => {
  const db = await createDatabase()
  const aliceEntry = await addEntry(db, ALICE)
  const bobEntry = await addEntry(db, BOB)
  const bobSecond = await addEntry(db, BOB)
  await db.query("insert into substack_integrations (user_id, encrypted_session, remote_user_id) values ($1, 'v2.secret', '1')", [ALICE])
  const { rows: [event] } = await db.query(
    `insert into substack_sync_events (user_id, integration_id, interaction_type, remote_event_id, post_url)
     select user_id, id, 'like', 'e', 'https://x.substack.com/p/y' from substack_integrations returning id`)

  await t.test("a user reads, edits and deletes only their own entries", async () => {
    const { rows } = await as(db, "authenticated", ALICE, "select id from knowledge_entries")
    assert.deepEqual(rows, [{ id: aliceEntry }])
    assert.equal((await as(db, "authenticated", ALICE, "update knowledge_entries set author = 'x' where id = $1", [bobEntry])).affectedRows, 0)
    assert.equal((await as(db, "authenticated", ALICE, "delete from knowledge_entries where id = $1", [bobEntry])).affectedRows, 0)
    assert.equal((await as(db, "anon", null, "select id from knowledge_entries")).rows.length, 0)
  })

  await t.test("an entry cannot be created for, or handed to, another user", async () => {
    await assert.rejects(as(db, "authenticated", ALICE,
      "insert into knowledge_entries (user_id, source_type, original_url, author, distilled) values ($1,'blog','u','a',$2)", [BOB, distilled()]), /row-level security/)
    await assert.rejects(as(db, "authenticated", ALICE, "update knowledge_entries set user_id = $1", [BOB]), /row-level security/)
  })

  await t.test("a contradiction cannot reference another user's entry", async () => {
    await assert.rejects(as(db, "authenticated", ALICE,
      "insert into contradictions (user_id, item1_id, item2_id, description) values ($1,$2,$3,'x')", [ALICE, aliceEntry, bobEntry]), /foreign key/)
    await as(db, "authenticated", BOB,
      "insert into contradictions (user_id, item1_id, item2_id, description) values ($1,$2,$3,'x')", [BOB, ...[bobEntry, bobSecond].sort()])
    assert.equal((await as(db, "authenticated", ALICE, "select * from contradictions")).rows.length, 0)
  })

  await t.test("reviewers can change a verdict and nothing else", async () => {
    await assert.rejects(as(db, "authenticated", BOB, "update contradictions set description = 'edited'"), /permission denied/)
    await assert.rejects(as(db, "authenticated", BOB, "update contradictions set verdict = 'nonsense'"), /check constraint/)
    assert.equal((await as(db, "authenticated", ALICE, "update contradictions set verdict = 'dismissed'")).affectedRows, 0)
    assert.equal((await as(db, "authenticated", BOB, "update contradictions set verdict = 'confirmed'")).affectedRows, 1)
  })

  await t.test("the encrypted Substack session is unreadable even by its owner", async () => {
    await assert.rejects(as(db, "authenticated", ALICE, "select encrypted_session from substack_integrations"), /permission denied/)
    await assert.rejects(as(db, "authenticated", ALICE, "update substack_integrations set remote_user_id = '2'"), /permission denied/)
    assert.equal((await as(db, "authenticated", ALICE, "select status from substack_integrations")).rows[0].status, "active")
    assert.equal((await as(db, "authenticated", BOB, "select status from substack_integrations")).rows.length, 0)
  })

  await t.test("service functions cannot be called by users", async () => {
    for (const [role, user] of [["anon", null], ["authenticated", ALICE]]) {
      await assert.rejects(as(db, role, user, "select reserve_substack_gemini_request($1)", [event.id]), /permission denied/)
      await assert.rejects(as(db, role, user, "select * from consume_rate_limit('a','b',1,1000)"), /permission denied/)
    }
    assert.equal((await as(db, "service_role", null, "select reserve_substack_gemini_request($1) as ok", [event.id])).rows[0].ok, true)
  })

  await t.test("anon cannot create a profile for someone else", async () => {
    await db.query("delete from profiles where id = $1", [BOB])
    await assert.rejects(as(db, "anon", null, "insert into profiles (id, email) values ($1, 'evil@example.com')", [BOB]), /row-level security/)
  })
  await db.close()
})

test("every public table has row level security enabled", async () => {
  const db = await createDatabase()
  const { rows } = await db.query("select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity")
  assert.deepEqual(rows, [])
  await db.close()
})

test("the table rejects malformed notes, whoever writes them", async () => {
  const db = await createDatabase()
  for (const bad of [{}, distilled({ tags: "AI" }), distilled({ quality_score: "90" }), distilled({ quality_score: 101 }), distilled({ context: null })]) {
    await assert.rejects(addEntry(db, ALICE, { distilled: bad }), /distilled_shape_check/)
  }
  await addEntry(db, ALICE)
  await db.close()
})

test("the ledger migration folds repeated pairs without losing a wording", async () => {
  const db = await createDatabase({ until: "009" })
  const pair = [await addEntry(db, ALICE), await addEntry(db, ALICE)].sort()
  const foreign = await addEntry(db, BOB)
  for (const [index, text] of ["first wording", "second wording"].entries()) {
    await db.query("insert into contradictions (user_id, item1_id, item2_id, description, created_at) values ($1,$2,$3,$4,$5)",
      [ALICE, ...pair, text, `2026-01-0${index + 1}`])
  }
  await db.query("insert into contradictions (user_id, item1_id, item2_id, description) values ($1,$2,$3,'cross-tenant')", [ALICE, pair[0], foreign])
  const added = migrations.filter((name) => name >= "009")
  for (const name of added) await db.exec(readMigration(name))
  for (const name of added) await db.exec(readMigration(name)) // safe to run twice
  const { rows } = await db.query("select description, verdict from contradictions")
  assert.deepEqual(rows, [{ description: "first wording\nsecond wording", verdict: "open" }])
  await db.close()
})

test("the shared limiter counts across callers, blocks, and reopens after the window", async () => {
  const db = await createDatabase()
  const consume = async (key = "alice") =>
    (await as(db, "service_role", null, "select * from consume_rate_limit('distill', $1, 2, 60000)", [key])).rows[0]
  const results = await Promise.all([consume(), consume(), consume()])
  assert.deepEqual(results.map((result) => result.allowed), [true, true, false])
  assert(results[2].retry_after_seconds >= 1 && results[2].retry_after_seconds <= 60)
  assert.equal((await consume("bob")).allowed, true)
  await db.exec("update rate_limit_buckets set reset_at = now() - interval '1 second'")
  assert.equal((await consume()).allowed, true)
  await db.close()
})

test("the global Gemini quota stops at five requests a minute", async () => {
  const db = await createDatabase()
  await db.query("insert into substack_integrations (user_id, encrypted_session, remote_user_id) values ($1, 'x', '1')", [ALICE])
  const { rows: [event] } = await db.query(
    `insert into substack_sync_events (user_id, integration_id, interaction_type, remote_event_id, post_url)
     select user_id, id, 'like', 'e', 'u' from substack_integrations returning id`)
  const reserve = async () => (await db.query("select reserve_substack_gemini_request($1) as ok", [event.id])).rows[0].ok
  const results = []
  for (let i = 0; i < 6; i++) results.push(await reserve())
  assert.deepEqual(results, [true, true, true, true, true, false])
  await db.close()
})

test("hybrid search", async (t) => {
  const db = await createDatabase()
  const add = (user, idea, vector, extra = {}) => addEntry(db, user, { raw_text: "", distilled: distilled({ core_ideas: [idea], context: "", actionables: [], tags: [], ...extra }) })
    .then(async (id) => {
      if (vector) await db.query("update knowledge_entries set embedding = $1, embedding_model = 'm' where id = $2", [vector, id])
      return id
    })
  const both = await add(ALICE, "caching strategies for web servers", vectorOf(1, 0))
  const meaning = await add(ALICE, "keeping hot data close to the processor", vectorOf(0.9, 0.1))
  const keyword = await add(ALICE, "caching invoices in a shoebox", null)
  const noise = await add(ALICE, "caching junk", vectorOf(0, 1), { quality_score: 5 })
  const bobs = await add(BOB, "caching strategies for web servers", vectorOf(1, 0))
  const search = async (user, query, embedding = null, model = "m", quality = 40) => (await as(db, "authenticated", user,
    "select * from search_entries_hybrid($1, $2, $3, null, $4, 20)", [query, embedding, model, quality])).rows

  await t.test("an entry found by keywords and by meaning ranks first", async () => {
    const rows = await search(ALICE, "caching", vectorOf(1, 0))
    assert.equal(rows[0].id, both)
    assert.deepEqual(new Set(rows.map((row) => row.id)), new Set([both, meaning, keyword]))
    assert.equal(rows.find((row) => row.id === meaning).lexical_rank, null)
    assert(rows[0].score >= 1 / 61 + 1 / 62 - 1e-9) // first by meaning, first or tied second by keywords
  })
  await t.test("without an embedding it is keyword search, with stemming", async () => {
    assert.deepEqual((await search(ALICE, "cached")).map((row) => row.id).sort(), [both, keyword].sort())
  })
  await t.test("vectors from another model are never compared", async () => {
    assert.deepEqual(await search(ALICE, "zebra", vectorOf(1, 0), "other-model"), [])
  })
  await t.test("results respect the quality filter and stay inside the tenant", async () => {
    const ids = (await search(ALICE, "caching", vectorOf(1, 0))).map((row) => row.id)
    assert(!ids.includes(noise) && !ids.includes(bobs))
    assert.deepEqual((await search(BOB, "caching", vectorOf(1, 0))).map((row) => row.id), [bobs])
    await assert.rejects(as(db, "anon", null, "select * from search_entries_hybrid('caching')"), /permission denied/)
  })
  await db.close()
})
