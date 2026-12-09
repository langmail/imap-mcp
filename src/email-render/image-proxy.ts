// The image proxy behind preview_email, as langmail-mcp's
// src/email-render/image-proxy.ts runs it: remote images in a previewed
// message are fetched by this server and streamed to the view, so the
// client never contacts the sender's (tracking) servers.
//
// preview_email mints an unguessable token per remote URL in a message it
// rendered; GET /image-proxy/<token> on the links listener (src/links.ts)
// redeems it. The listener is no open proxy: only minted URLs are fetched.
//
// The URL is the sender's choice, so this is an SSRF surface:
// `isProxyableImageUrl` gates what is minted (https, default port, a public
// hostname shape, no credentials); at fetch time the hostname is resolved,
// every address must be public, and the connection goes to the checked
// address, so a rebinding domain cannot swap in an internal one in between.
// Redirects are not followed, and only a raster image type within a byte cap
// counted on the stream is passed on.

import { lookup } from "node:dns/promises"
import { randomBytes } from "node:crypto"
import { request as httpsRequest } from "node:https"
import type { IncomingMessage, ServerResponse } from "node:http"
import { BlockList, isIPv4, isIPv6, type LookupFunction } from "node:net"

/** How long an image link works: the preview is reopened from scrollback. */
export const IMAGE_PROXY_TTL_HOURS = 24
const TTL_MS = IMAGE_PROXY_TTL_HOURS * 60 * 60 * 1000

/** Any real image in a mail body is smaller. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024

const FETCH_TIMEOUT_MS = 10_000

// Hostname shapes of an internal target rather than a public image host. A
// cheap filter at mint time; the resolved address is checked again at fetch
// time (`isPublicAddress`), which is the actual defense.
const IP_LITERAL_RE = /^(\d{1,3}\.){3}\d{1,3}$/u
const INTERNAL_SUFFIXES = [".internal", ".local", ".localdomain"]

export function isProxyableImageUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (
    url.protocol !== "https:" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return false
  }
  const host = url.hostname.toLowerCase()
  if (
    host === "localhost" ||
    IP_LITERAL_RE.test(host) ||
    host.startsWith("[")
  ) {
    return false
  }
  return host.includes(".") && !INTERNAL_SUFFIXES.some((s) => host.endsWith(s))
}

// Ranges a resolved address must not fall into. BlockList matches an
// IPv4-mapped IPv6 address (::ffff:10.0.0.1) against the IPv4 rules itself.
const NON_PUBLIC_RANGES: ReadonlyArray<
  readonly [string, number, "ipv4" | "ipv6"]
> = [
  ["0.0.0.0", 8, "ipv4"], // "this network"
  ["10.0.0.0", 8, "ipv4"], // RFC 1918
  ["100.64.0.0", 10, "ipv4"], // CGNAT
  ["127.0.0.0", 8, "ipv4"], // loopback
  ["169.254.0.0", 16, "ipv4"], // link-local, cloud metadata
  ["172.16.0.0", 12, "ipv4"], // RFC 1918
  ["192.0.0.0", 24, "ipv4"], // IETF protocol assignments
  ["192.168.0.0", 16, "ipv4"], // RFC 1918
  ["198.18.0.0", 15, "ipv4"], // benchmarking
  ["224.0.0.0", 4, "ipv4"], // multicast
  ["240.0.0.0", 4, "ipv4"], // reserved, broadcast
  ["::", 96, "ipv6"], // unspecified, loopback, IPv4-compatible
  ["::ffff:0:0:0", 96, "ipv6"], // SIIT, embeds an IPv4 address
  ["64:ff9b::", 96, "ipv6"], // NAT64, embeds an IPv4 address
  ["64:ff9b:1::", 48, "ipv6"], // local-use NAT64
  ["2001::", 32, "ipv6"], // Teredo, embeds an IPv4 address
  ["2002::", 16, "ipv6"], // 6to4, embeds an IPv4 address
  ["fc00::", 7, "ipv6"], // unique local
  ["fec0::", 10, "ipv6"], // deprecated site-local
  ["fe80::", 10, "ipv6"], // link-local
  ["ff00::", 8, "ipv6"], // multicast
]

const nonPublic = new BlockList()
for (const [network, prefix, family] of NON_PUBLIC_RANGES) {
  nonPublic.addSubnet(network, prefix, family)
}

/** Fails closed: a string that is no IP literal is not public. */
export function isPublicAddress(address: string): boolean {
  if (isIPv6(address)) return !nonPublic.check(address, "ipv6")
  return isIPv4(address) && !nonPublic.check(address, "ipv4")
}

/** Every address a hostname resolves to; injectable so tests need no DNS. */
export type ResolveHost = (hostname: string) => Promise<string[]>

const resolveHost: ResolveHost = async (hostname) =>
  (await lookup(hostname, { all: true })).map((entry) => entry.address)

/**
 * GETs `url` from the already checked `address`; injectable so tests need
 * no network. The hostname stays the TLS server name and the Host header.
 */
export type FetchPinned = (
  url: URL,
  address: string,
  signal: AbortSignal,
) => Promise<IncomingMessage>

const fetchPinned: FetchPinned = (url, address, signal) =>
  new Promise((resolve, reject) => {
    const family = isIPv6(address) ? 6 : 4
    // Node asks with `all: true` when it tries address families in turn
    // (autoSelectFamily), and expects a list back then.
    const pinned = ((_host, options, callback) => {
      if ((options as { all?: boolean }).all) {
        callback(null, [{ address, family }])
      } else {
        callback(null, address, family)
      }
    }) as LookupFunction
    const req = httpsRequest(url, { lookup: pinned, signal }, resolve)
    req.on("error", reject)
    req.end()
  })

/** Mints and redeems image tokens, kept in memory. */
export interface ImageProxyStore {
  /** The upstream URL, or undefined when unknown or expired. */
  lookup(token: string): string | undefined
  /** The token for `url`: the same one again while it lasts. */
  mint(url: string): string
}

export function createImageProxyStore(
  now: () => number = Date.now,
): ImageProxyStore {
  const byToken = new Map<string, { expiresAt: number; url: string }>()
  const byUrl = new Map<string, string>()
  const sweep = () => {
    const t = now()
    for (const [token, entry] of byToken) {
      if (entry.expiresAt <= t) {
        byToken.delete(token)
        byUrl.delete(entry.url)
      }
    }
  }
  return {
    lookup(token) {
      sweep()
      return byToken.get(token)?.url
    },
    mint(url) {
      sweep()
      const existing = byUrl.get(url)
      const entry = existing ? byToken.get(existing) : undefined
      if (existing && entry) {
        // The preview minted now must not inherit a nearly spent TTL.
        entry.expiresAt = now() + TTL_MS
        return existing
      }
      const token = randomBytes(32).toString("base64url")
      byToken.set(token, { expiresAt: now() + TTL_MS, url })
      byUrl.set(url, token)
      return token
    },
  }
}

// Raster types only: image/svg+xml runs script when opened directly, and
// this proxy serves from the listener's origin.
const RASTER_TYPES = new Set([
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
])

const isRasterImageType = (contentType: string): boolean =>
  RASTER_TYPES.has((contentType.split(";")[0] ?? "").trim().toLowerCase())

const answer = (res: ServerResponse, status: number, text: string) => {
  res.writeHead(status, { "content-type": "text/plain" })
  res.end(`${text}\n`)
}

// dns.lookup takes no signal, so the deadline is raced against it.
const withDeadline = <T>(promise: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    if (signal.aborted) return onAbort()
    signal.addEventListener("abort", onAbort, { once: true })
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort))
  })

/**
 * Serves GET /image-proxy/<token>: the image streamed through, or 404 for an
 * unknown token and 502 for anything upstream that is not a usable image.
 * Nothing is logged: the URL is sender infrastructure, often with a
 * tracking id.
 */
export function createImageProxy(
  store: ImageProxyStore,
  fetchImpl: FetchPinned = fetchPinned,
  resolve: ResolveHost = resolveHost,
  timeoutMs: number = FETCH_TIMEOUT_MS,
) {
  return async (token: string, res: ServerResponse): Promise<void> => {
    const raw = store.lookup(token)
    if (!raw) return answer(res, 404, "not found")
    const url = new URL(raw)
    // One deadline for the lookup, the connect and the bytes.
    const signal = AbortSignal.timeout(timeoutMs)
    let upstream: IncomingMessage
    try {
      const addresses = await withDeadline(resolve(url.hostname), signal)
      // A mixed answer is a rebinding tell, not a host to serve images from.
      if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
        return answer(res, 502, "upstream error")
      }
      // IPv4 first: many networks route no IPv6.
      const address =
        addresses.find((a) => !isIPv6(a)) ?? (addresses[0] as string)
      upstream = await fetchImpl(url, address, signal)
    } catch {
      return answer(res, 502, "upstream error")
    }
    const type = upstream.headers["content-type"] ?? ""
    const length = Number(upstream.headers["content-length"] ?? "0")
    // A redirect is a status outside 2xx: refused, never followed.
    const status = upstream.statusCode ?? 0
    if (
      status < 200 ||
      status >= 300 ||
      !isRasterImageType(type) ||
      length > MAX_IMAGE_BYTES
    ) {
      upstream.resume()
      return answer(res, 502, "upstream error")
    }
    res.writeHead(200, {
      "cache-control": "private, max-age=300",
      // No sniffing away from the raster type, and no capabilities if a
      // browser ever opens this URL directly.
      "content-security-policy": "sandbox; default-src 'none'",
      "content-type": type,
      "x-content-type-options": "nosniff",
    })
    // The cap counts the bytes that arrive, not the declared length.
    let seen = 0
    try {
      for await (const chunk of upstream) {
        seen += (chunk as Buffer).length
        if (seen > MAX_IMAGE_BYTES) {
          upstream.destroy()
          res.destroy()
          return
        }
        if (!res.write(chunk)) {
          await new Promise((done) => res.once("drain", done))
        }
      }
      res.end()
    } catch {
      res.destroy()
    }
  }
}
