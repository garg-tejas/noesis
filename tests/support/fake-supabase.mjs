// The part of the supabase-js query builder this app uses, sent to PGlite as the caller's
// role. Row level security, grants and constraints are therefore the real ones.
import { as } from "./database.mjs"

const ROW_CAP = 1000 // PostgREST's default max-rows on Supabase
const identifier = (name) => `"${name.trim().replaceAll('"', "")}"`
// A select item may be renamed and may reach into JSON: "tags:distilled->tags".
const selected = (item) => {
  const [alias, path] = item.includes(":") ? item.split(":") : [null, item]
  return `${column(path.trim())}${alias ? ` as ${identifier(alias)}` : ""}`
}
const column = (name) => {
  const [base, key] = name.split("->")
  return key ? `${identifier(base)} -> '${key}'` : identifier(base)
}

class Query {
  constructor(run, table) {
    Object.assign(this, { run, table, action: "select", columns: "*", filters: [], params: [], orders: [], from: 0, count: ROW_CAP })
  }
  param(value) { return `$${this.params.push(value !== null && typeof value === "object" && !Array.isArray(value) ? JSON.stringify(value) : value)}` }
  select(columns = "*", options = {}) { this.columns = columns; this.returning = true; this.options = options; return this }
  insert(rows) { this.action = "insert"; this.rows = [rows].flat(); return this }
  upsert(rows, options) { this.insert(rows); this.conflict = options; return this }
  update(values) { this.action = "update"; this.values = values; return this }
  delete() { this.action = "delete"; return this }
  where(name, operator, value) { this.filters.push([name, operator, value]); return this }
  eq(name, value) { return this.where(name, "=", value) }
  gte(name, value) { return this.where(name, ">=", value) }
  lte(name, value) { return this.where(name, "<=", value) }
  in(name, values) { return this.where(name, "in", values) }
  or(expression) { return this.where(null, "or", expression) }
  order(name, { ascending = true } = {}) { this.orders.push(`${identifier(name)} ${ascending ? "asc" : "desc"}`); return this }
  range(from, to) { this.from = from; this.count = Math.min(to - from + 1, ROW_CAP); return this }
  limit(count) { this.count = Math.min(count, ROW_CAP); return this }
  single() { this.one = "single"; return this }
  maybeSingle() { this.one = "maybe"; return this }

  whereSql() {
    const parts = this.filters.map(([name, operator, value]) => {
      if (operator === "or") {
        const terms = value.split(",").map((term) => {
          const [, field, op, raw] = term.match(/^(\w+)\.(is|neq)\.(.+)$/)
          return op === "is" ? `${identifier(field)} is ${raw}` : `${identifier(field)} <> ${this.param(raw.replaceAll('"', ""))}`
        })
        return `(${terms.join(" or ")})`
      }
      if (operator === "in") return value.length ? `${column(name)} in (${value.map((item) => this.param(item)).join(",")})` : "false"
      return `${column(name)} ${operator} ${name.includes("->") ? `to_jsonb(${this.param(value)}::numeric)` : this.param(value)}`
    })
    return parts.length ? ` where ${parts.join(" and ")}` : ""
  }

  sql() {
    const list = this.columns === "*" ? "*" : this.columns.split(",").map(selected).join(", ")
    const table = `public.${identifier(this.table)}`
    if (this.action === "select") {
      return this.options?.head
        ? `select count(*)::integer as count from ${table}${this.whereSql()}`
        : `select ${list} from ${table}${this.whereSql()}${this.orders.length ? ` order by ${this.orders.join(", ")}` : ""} limit ${this.count} offset ${this.from}`
    }
    let sql
    if (this.action === "insert") {
      const names = [...new Set(this.rows.flatMap(Object.keys))]
      const values = this.rows.map((row) => `(${names.map((name) => row[name] === undefined ? "default" : this.param(row[name])).join(",")})`)
      sql = `insert into ${table} (${names.map(identifier).join(",")}) values ${values.join(",")}`
      if (this.conflict) {
        const target = this.conflict.onConflict.split(",")
        sql += ` on conflict (${target.map(identifier).join(",")}) do ${this.conflict.ignoreDuplicates ? "nothing"
          : `update set ${names.filter((name) => !target.includes(name)).map((name) => `${identifier(name)} = excluded.${identifier(name)}`).join(",")}`}`
      }
    } else if (this.action === "update") {
      const assignments = Object.entries(this.values).map(([name, value]) => `${identifier(name)} = ${this.param(value)}`)
      sql = `update ${table} set ${assignments.join(", ")}${this.whereSql()}`
    } else {
      sql = `delete from ${table}${this.whereSql()}`
    }
    return this.returning ? `${sql} returning ${list}` : sql
  }

  async execute() {
    try {
      const sql = this.sql()
      const rows = (await this.run(sql, this.params)).rows.map((row) => Object.fromEntries(
        Object.entries(row).map(([name, value]) => [name, value instanceof Date ? value.toISOString() : value])))
      if (this.options?.head) return { data: null, count: rows[0].count, error: null }
      if (!this.one) return { data: this.returning ? rows : null, error: null }
      if (rows.length > 1 || (this.one === "single" && rows.length === 0)) return { data: null, error: new Error(`Expected one row, got ${rows.length}`) }
      return { data: rows[0] ?? null, error: null }
    } catch (error) {
      return { data: null, error }
    }
  }
  then(resolve, reject) { return this.execute().then(resolve, reject) }
}

export function fakeSupabase(db, role, userId) {
  const run = (sql, params) => as(db, role, userId, sql, params)
  return {
    auth: { getUser: async () => ({ data: { user: userId ? { id: userId } : null }, error: null }) },
    from: (table) => new Query(run, table),
    async rpc(name, args) {
      try {
        const entries = Object.entries(args)
        const call = `public.${identifier(name)}(${entries.map(([key], index) => `${identifier(key)} => $${index + 1}`).join(", ")})`
        const { rows } = await run(`select * from ${call}`, entries.map(([, value]) => value))
        return { data: rows.length === 1 && Object.keys(rows[0])[0] === name ? rows[0][name] : rows, error: null }
      } catch (error) {
        return { data: null, error }
      }
    },
  }
}
