// Lets plain `node` run the app's TypeScript: "@/x" and extensionless imports resolve to .ts files.
import { registerHooks } from "node:module"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = new URL("../../", import.meta.url)

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") return next("next/server.js", context)
    const inRepo = context.parentURL?.startsWith(root.href) && !context.parentURL.includes("/node_modules/")
    const base = specifier.startsWith("@/")
      ? new URL(specifier.slice(2), root)
      : inRepo && /^\.\.?\//.test(specifier) ? new URL(specifier, context.parentURL) : null
    if (base && !existsSync(fileURLToPath(base)) && existsSync(`${fileURLToPath(base)}.ts`)) {
      return next(`${base.href}.ts`, context)
    }
    return next(base ? base.href : specifier, context)
  },
})
