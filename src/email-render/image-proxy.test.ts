import { createServer, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { Readable } from "node:stream"
import { afterEach, describe, expect, test, vi } from "vitest"

import {
  createImageProxy,
  createImageProxyStore,
  type FetchPinned,
  isProxyableImageUrl,
  isPublicAddress,
  MAX_IMAGE_BYTES,
  type ResolveHost,
} from "./image-proxy.js"

describe("isProxyableImageUrl", () => {
  test("accepts a plain https URL with a public hostname", () => {
    expect(isProxyableImageUrl("https://cdn.example.com/qr.png")).toBe(true)
  })

  test("refuses http, non-URLs, other ports and credentials", () => {
    expect(isProxyableImageUrl("http://cdn.example.com/qr.png")).toBe(false)
    expect(isProxyableImageUrl("not a url")).toBe(false)
    expect(isProxyableImageUrl("https://cdn.example.com:8443/qr.png")).toBe(
      false,
    )
    expect(isProxyableImageUrl("https://user:pw@cdn.example.com/x.png")).toBe(
      false,
    )
  })

  test("refuses IP literals, localhost and internal suffixes", () => {
    for (const url of [
      "https://127.0.0.1/x.png",
      "https://[::1]/x.png",
      "https://192.168.1.7/x.png",
      "https://localhost/x.png",
      "https://mail.internal/x.png",
      "https://printer.local/x.png",
    ]) {
      expect(isProxyableImageUrl(url)).toBe(false)
    }
  })
})

describe("isPublicAddress", () => {
  test("accepts public addresses", () => {
    // Documentation ranges: in no non-public list, and nobody's real host.
    expect(isPublicAddress("192.0.2.10")).toBe(true)
    expect(isPublicAddress("2001:db8::1")).toBe(true)
    expect(isPublicAddress("::ffff:192.0.2.10")).toBe(true)
  })

  test("refuses private, loopback and link-local addresses, and non-IPs", () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.1",
      "192.168.1.7",
      "169.254.169.254",
      "100.100.1.1",
      "0.0.0.0",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:10.0.0.1",
      "64:ff9b::a9fe:a9fe",
      "2001:0:4136:e378:8000:63bf:3fff:fdd2",
      "cdn.example.com",
      "",
    ]) {
      expect(isPublicAddress(address)).toBe(false)
    }
  })
})

describe("image proxy store", () => {
  test("a token works until its 24 hours are up", () => {
    let t = 0
    const store = createImageProxyStore(() => t)
    const token = store.mint("https://cdn.example.com/qr.png")
    expect(store.lookup(token)).toBe("https://cdn.example.com/qr.png")
    t += 25 * 60 * 60 * 1000
    expect(store.lookup(token)).toBeUndefined()
  })

  test("the same URL gets the same token, and minting it again renews it", () => {
    let t = 0
    const store = createImageProxyStore(() => t)
    const a = store.mint("https://cdn.example.com/qr.png")
    t = 23 * 60 * 60 * 1000
    expect(store.mint("https://cdn.example.com/qr.png")).toBe(a)
    t = 46 * 60 * 60 * 1000
    expect(store.lookup(a)).toBe("https://cdn.example.com/qr.png")
  })
})

const upstream = (
  body: Buffer | string,
  headers: Record<string, string>,
  statusCode = 200,
): FetchPinned =>
  vi.fn(
    async () =>
      Object.assign(Readable.from([Buffer.from(body)]), {
        headers,
        statusCode,
      }) as unknown as IncomingMessage,
  )

const resolvesTo =
  (...addresses: string[]): ResolveHost =>
  async () =>
    addresses

describe("image proxy", () => {
  const servers: ReturnType<typeof createServer>[] = []
  afterEach(() => {
    for (const s of servers.splice(0)) s.close()
  })

  /** GETs the proxy for `token` through a real HTTP response. */
  async function get(
    proxy: ReturnType<typeof createImageProxy>,
    token: string,
  ) {
    const server = createServer((_req, res) => void proxy(token, res))
    servers.push(server)
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
    const { port } = server.address() as AddressInfo
    return fetch(`http://127.0.0.1:${port}/`).catch((error: Error) => error)
  }

  test("404s an unknown token", async () => {
    const proxy = createImageProxy(
      createImageProxyStore(),
      upstream("x", { "content-type": "image/png" }),
      resolvesTo("192.0.2.10"),
    )
    expect(((await get(proxy, "nope")) as Response).status).toBe(404)
  })

  test("streams a raster image from the checked address", async () => {
    const store = createImageProxyStore()
    const token = store.mint("https://cdn.example.com/qr.png")
    const fetchPinned = upstream("PNGDATA", { "content-type": "image/png" })
    const proxy = createImageProxy(
      store,
      fetchPinned,
      resolvesTo("2001:db8::1", "192.0.2.10"),
    )
    const res = (await get(proxy, token)) as Response
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("image/png")
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(await res.text()).toBe("PNGDATA")
    expect(fetchPinned).toHaveBeenCalledWith(
      new URL("https://cdn.example.com/qr.png"),
      "192.0.2.10",
      expect.any(AbortSignal),
    )
  })

  test("refuses a host with any non-public address, without fetching", async () => {
    const store = createImageProxyStore()
    const token = store.mint("https://rebind.example.com/x.png")
    const fetchPinned = upstream("x", { "content-type": "image/png" })
    const proxy = createImageProxy(
      store,
      fetchPinned,
      resolvesTo("192.0.2.10", "10.0.0.1"),
    )
    expect(((await get(proxy, token)) as Response).status).toBe(502)
    expect(fetchPinned).not.toHaveBeenCalled()
  })

  test("refuses SVG, HTML, redirects and errors upstream", async () => {
    for (const [type, status] of [
      ["image/svg+xml", 200],
      ["text/html", 200],
      ["image/png", 302],
      ["image/png", 500],
    ] as const) {
      const store = createImageProxyStore()
      const token = store.mint("https://cdn.example.com/x")
      const proxy = createImageProxy(
        store,
        upstream("x", { "content-type": type }, status),
        resolvesTo("192.0.2.10"),
      )
      expect(((await get(proxy, token)) as Response).status).toBe(502)
    }
  })

  test("cuts off an image that runs past the cap", async () => {
    const store = createImageProxyStore()
    const token = store.mint("https://cdn.example.com/big.png")
    const proxy = createImageProxy(
      store,
      upstream(Buffer.alloc(MAX_IMAGE_BYTES + 1), {
        "content-type": "image/png",
      }),
      resolvesTo("192.0.2.10"),
    )
    const res = await get(proxy, token)
    const body =
      res instanceof Response ? await res.arrayBuffer().catch(() => null) : null
    expect(body?.byteLength ?? 0).toBeLessThanOrEqual(MAX_IMAGE_BYTES)
  })
})
