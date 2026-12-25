import assert from "node:assert/strict"
import test from "node:test"
import "./support/resolve.mjs"

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://localhost:54321"
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test"
const { updateSession } = await import("../lib/supabase/proxy.ts")
const { NextRequest } = (await import("next/server.js")).default

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url")
const session = (refreshToken, expiresAt) => ({
  access_token: `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: "u", exp: expiresAt })}.c2ln`,
  refresh_token: refreshToken, token_type: "bearer", expires_in: 3600, expires_at: expiresAt, user: { id: "u", aud: "authenticated" },
})

test("a redirect keeps the session cookies that were refreshed on the way", async () => {
  const now = Math.floor(Date.now() / 1000)
  globalThis.fetch = async (url) => Response.json(String(url).includes("/token") ? session("NEW", now + 3600) : { id: "u", aud: "authenticated" })
  const cookie = `sb-localhost-auth-token=${encodeURIComponent(JSON.stringify(session("OLD", now - 100)))}`
  const visit = (path) => updateSession(new NextRequest(`http://localhost${path}`, { headers: { cookie } }))
  const page = await visit("/dashboard")
  const redirect = await visit("/auth/login")
  assert.equal(redirect.headers.get("location"), "http://localhost/dashboard")
  assert(redirect.headers.getSetCookie().length > 0)
  assert.deepEqual(redirect.headers.getSetCookie(), page.headers.getSetCookie())
})
