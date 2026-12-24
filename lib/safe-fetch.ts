import { lookup as dnsLookup } from "node:dns"
import type { LookupAddress, LookupOptions } from "node:dns"
import https from "node:https"
import { BlockList, isIP } from "node:net"

/**
 * Outbound requests to hosts that a user or a third-party feed chose.
 * HTTPS on port 443 only, every resolved address must be public, and each redirect
 * is checked again. The check runs inside the socket's own DNS lookup, so the
 * address that was checked is the address that is connected to (no DNS rebinding).
 */
export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "UnsafeUrlError"
  }
}

const blockedV4 = new BlockList()
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) blockedV4.addSubnet(network, prefix, "ipv4")

// IPv6 is an allowlist: only global unicast, minus the ranges that embed or document other addresses.
const globalV6 = new BlockList()
globalV6.addSubnet("2000::", 3, "ipv6")
const blockedV6 = new BlockList()
blockedV6.addSubnet("2001::", 23, "ipv6")
blockedV6.addSubnet("2001:db8::", 32, "ipv6")
blockedV6.addSubnet("2002::", 16, "ipv6")

export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !blockedV4.check(address, "ipv4")
  if (family === 6) return globalV6.check(address, "ipv6") && !blockedV6.check(address, "ipv6")
  return false
}

export function assertSafeUrl(input: string | URL): URL {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new UnsafeUrlError("Invalid URL")
  }
  if (url.protocol !== "https:") throw new UnsafeUrlError("Only https URLs are allowed")
  if (url.username || url.password) throw new UnsafeUrlError("URLs with credentials are not allowed")
  if (url.port) throw new UnsafeUrlError("Only the default https port is allowed")
  const host = url.hostname.replace(/^\[|\]$/g, "")
  if (isIP(host) ? !isPublicAddress(host) : !host.includes(".")) throw new UnsafeUrlError("Host is not public")
  return url
}

type LookupCallback = (error: Error | null, address: string | LookupAddress[], family?: number) => void
type Resolver = (hostname: string, options: { all: true }, callback: (error: Error | null, addresses: LookupAddress[]) => void) => void

export function createGuardedLookup(resolve: Resolver = dnsLookup as Resolver) {
  return (hostname: string, options: LookupOptions, callback: LookupCallback): void => {
    resolve(hostname, { all: true }, (error, addresses) => {
      if (error) return callback(error, [])
      if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
        return callback(new UnsafeUrlError("Host is not public"), [])
      }
      if (options.all) callback(null, addresses)
      else callback(null, addresses[0].address, addresses[0].family)
    })
  }
}

export interface SafeResponse {
  status: number
  location: string | null
  body: string
}

export type Transport = (url: URL, options: { signal: AbortSignal; maxBytes: number }) => Promise<SafeResponse>

const httpsTransport: Transport = (url, { signal, maxBytes }) => new Promise((resolve, reject) => {
  const request = https.get(url, {
    lookup: createGuardedLookup() as never,
    signal,
    headers: {
      Accept: "application/json",
      "Accept-Encoding": "identity",
      "User-Agent": "Mozilla/5.0 (compatible; Noesis/1.0)",
    },
  }, (response) => {
    const chunks: Buffer[] = []
    let size = 0
    response.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBytes) request.destroy(new Error("Response is too large"))
      else chunks.push(chunk)
    })
    response.on("error", reject)
    response.on("end", () => resolve({
      status: response.statusCode ?? 0,
      location: response.headers.location ?? null,
      body: Buffer.concat(chunks).toString("utf8"),
    }))
  })
  request.on("error", reject)
})

export async function safeFetch(
  input: string,
  { timeoutMs = 15_000, maxBytes = 5_000_000, maxRedirects = 3, transport = httpsTransport }:
    { timeoutMs?: number; maxBytes?: number; maxRedirects?: number; transport?: Transport } = {}
): Promise<SafeResponse> {
  const signal = AbortSignal.timeout(timeoutMs)
  let url = assertSafeUrl(input)
  for (let hop = 0; ; hop++) {
    const response = await transport(url, { signal, maxBytes })
    if (response.status < 300 || response.status >= 400 || !response.location) return response
    if (hop >= maxRedirects) throw new Error("Too many redirects")
    url = assertSafeUrl(new URL(response.location, url))
  }
}
