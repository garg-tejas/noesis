// The real migrations on a real Postgres (PGlite, in process), with Supabase's roles and default grants.
import { readdirSync, readFileSync } from "node:fs"
import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"

const scripts = new URL("../../scripts/", import.meta.url)
export const migrations = readdirSync(scripts).filter((name) => name.endsWith(".sql")).sort()
export const readMigration = (name) => readFileSync(new URL(name, scripts), "utf8")

export const ALICE = "a0000000-0000-4000-8000-000000000001"
export const BOB = "b0000000-0000-4000-8000-000000000001"

export async function createDatabase({ until } = {}) {
  const db = new PGlite({ extensions: { vector } })
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema extensions;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public, extensions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  `)
  for (const name of migrations) {
    if (until && name >= until) break
    await db.exec(readMigration(name))
  }
  await db.exec(`insert into auth.users values ('${ALICE}', 'alice@example.com'), ('${BOB}', 'bob@example.com')`)
  return db
}

/** Runs one statement as a signed-in user, as anon (no user), or as the service role. */
export const as = (db, role, userId, sql, params = []) => db.transaction(async (tx) => {
  await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId ?? ""])
  await tx.exec(`set local role ${role}`)
  return tx.query(sql, params)
})

export const distilled = (overrides = {}) => ({
  core_ideas: ["An idea"], context: "Some context", actionables: ["Do it"], tags: ["AI"], quality_score: 70, ...overrides,
})

export async function addEntry(db, userId, overrides = {}) {
  const row = { source_type: "blog", original_url: "https://example.com", author: "Author", raw_text: "Some raw text", distilled: distilled(), ...overrides }
  const { rows } = await db.query(
    `insert into knowledge_entries (user_id, source_type, original_url, author, raw_text, distilled) values ($1,$2,$3,$4,$5,$6) returning id`,
    [userId, row.source_type, row.original_url, row.author, row.raw_text, row.distilled])
  return rows[0].id
}
