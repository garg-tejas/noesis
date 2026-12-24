// Runs route handlers in process. Only the edges are replaced: the signed-in user,
// the Supabase HTTP layer (see fake-supabase.mjs) and the Gemini SDK.
import { registerHooks } from "node:module"
import "./resolve.mjs"
import { fakeSupabase } from "./fake-supabase.mjs"

export const app = globalThis.__noesisTest = {
  db: null,
  userId: null,
  /** (request) => string | Promise<string>: the text Gemini "returns" for generateContent. */
  generate: () => { throw new Error("unexpected generateContent call") },
  /** (text) => number[] */
  embed: () => { throw new Error("unexpected embedContent call") },
  /** (url) => { status?, location?, json? }: what the outside world answers over https. */
  https: () => { throw new Error("unexpected https request") },
  calls: { generate: [], embed: [] },
  background: [],
  serverClient: () => fakeSupabase(app.db, app.userId ? "authenticated" : "anon", app.userId),
  adminClient: () => fakeSupabase(app.db, "service_role", null),
  async settle() { while (app.background.length) await app.background.shift()() },
}

const stubs = {
  "@/lib/supabase/server": "export const createClient = async () => globalThis.__noesisTest.serverClient()",
  "@/lib/supabase/admin": "export const createAdminClient = () => globalThis.__noesisTest.adminClient()",
  "@google/genai": `
    const t = globalThis.__noesisTest
    export const Type = new Proxy({}, { get: (_, key) => key })
    export class GoogleGenAI {
      models = {
        generateContent: async (request) => { t.calls.generate.push(request); return { text: await t.generate(request) } },
        embedContent: async (request) => {
          t.calls.embed.push(request)
          return { embeddings: (await Promise.all(request.contents.map((text) => t.embed(text)))).map((values) => ({ values })) }
        },
      }
    }`,
  "node:https": `
    import { EventEmitter } from "node:events"
    export default { get(url, options, callback) {
      const request = new EventEmitter()
      request.destroy = (error) => request.emit("error", error)
      queueMicrotask(async () => {
        try {
          const { status = 200, location, json } = await globalThis.__noesisTest.https(url)
          const response = new EventEmitter()
          response.statusCode = status
          response.headers = { location }
          callback(response)
          response.emit("data", Buffer.from(JSON.stringify(json ?? null)))
          response.emit("end")
        } catch (error) { request.emit("error", error) }
      })
      return request
    } }`,
  "next/server": `
    import next from "next/server.js"
    export const { NextRequest, NextResponse } = next
    export const after = (task) => { globalThis.__noesisTest.background.push(task) }`,
}

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "node:https" && !context.parentURL?.endsWith("/lib/safe-fetch.ts")) return next(specifier, context)
    if (stubs[specifier] && !context.parentURL?.startsWith("stub:")) return { url: `stub:${encodeURIComponent(specifier)}`, shortCircuit: true }
    if (context.parentURL?.startsWith("stub:")) return next(specifier, { ...context, parentURL: import.meta.url })
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url.startsWith("stub:")) return { format: "module", source: stubs[decodeURIComponent(url.slice(5))], shortCircuit: true }
    return next(url, context)
  },
})

const { NextRequest } = await import("next/server.js").then((module) => module.default)

export async function call(handler, { url = "http://localhost/api", method = "GET", body, headers, params } = {}) {
  const request = new NextRequest(url, {
    method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  })
  const response = await handler(request, { params: Promise.resolve(params ?? {}) })
  return { status: response.status, headers: response.headers, json: await response.json() }
}

/** A deterministic bag-of-words embedding: shared words give similar vectors. */
export function wordVector(text) {
  const vector = new Array(768).fill(0)
  vector[0] = 0.01
  for (const word of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) {
    let hash = 7
    for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % 767
    vector[hash + 1] += 1
  }
  return vector
}

process.env.GEMINI_API_KEY = "test-key"
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role"
process.env.SUBSTACK_SESSION_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64")
process.env.CRON_SECRET = "test-cron-secret"
process.env.SERVER_LOG_LEVEL = "error"
process.env.GEMINI_RETRY_BASE_DELAY_MS = "1"
console.error = () => {}
