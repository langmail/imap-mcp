import { afterEach, describe, expect, test } from "vitest"

import {
  defaultPublicUrl,
  parseLinkSettings,
  startLinks,
  type Links,
} from "./links.js"
import { fakeClient, type FakeFolder } from "./tools/fake-imap.js"

// Every byte value, so a decode or charset conversion would show.
const PDF = Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256))
const SOURCE = "From: billing@example.com\r\nSubject: Invoice\r\n\r\nHello\r\n"

const folders = (): FakeFolder[] => [
  {
    path: "INBOX",
    messages: [
      {
        uid: 1,
        emailId: "m1",
        date: "2026-11-01T09:00:00Z",
        subject: "Invoice",
        from: "billing@example.com",
        source: SOURCE,
        parts: { "2": PDF },
      },
    ],
  },
]

let open: Links | undefined
afterEach(async () => {
  await open?.close()
  open = undefined
})

function start(clock = { now: 0 }) {
  const fake = fakeClient(folders())
  open = startLinks(
    fake.imap,
    { host: "127.0.0.1", port: 0 },
    (err) => {
      throw err
    },
    () => clock.now,
  )
  return { links: open, fake, clock }
}

describe("parseLinkSettings", () => {
  test("defaults to a free port on loopback", () => {
    expect(parseLinkSettings({})).toEqual({
      ok: true,
      settings: { host: "127.0.0.1", port: 0 },
    })
  })

  test("reads MCP_HOST, MCP_PORT and MCP_PUBLIC_URL", () => {
    expect(
      parseLinkSettings({
        MCP_HOST: "0.0.0.0",
        MCP_PORT: "8080",
        MCP_PUBLIC_URL: "https://mail-links.example.com/",
      }),
    ).toEqual({
      ok: true,
      settings: {
        host: "0.0.0.0",
        port: 8080,
        publicUrl: "https://mail-links.example.com",
      },
    })
  })

  test("refuses a bad port or URL", () => {
    expect(parseLinkSettings({ MCP_PORT: "70000" })).toMatchObject({
      ok: false,
    })
    expect(parseLinkSettings({ MCP_PUBLIC_URL: "ftp://x" })).toMatchObject({
      ok: false,
    })
  })

  test("names a wildcard host as loopback in the default URL", () => {
    expect(defaultPublicUrl("0.0.0.0", 8080)).toBe("http://127.0.0.1:8080")
    expect(defaultPublicUrl("::1", 8080)).toBe("http://[::1]:8080")
  })
})

describe("download links", () => {
  test("serve an attachment byte for byte, again and again, without marking it read", async () => {
    const { links, fake } = start()
    const url = await links.download({
      messageId: "e.m1",
      part: "2",
      name: "invoice “June”.pdf",
      type: "application/pdf",
    })
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/attachments\/[\w-]{43}$/)
    for (let i = 0; i < 2; i++) {
      const res = await fetch(url)
      expect(res.status).toBe(200)
      expect(res.headers.get("content-type")).toBe("application/pdf")
      expect(res.headers.get("content-disposition")).toContain(
        "filename*=UTF-8''invoice%20%E2%80%9CJune%E2%80%9D.pdf",
      )
      expect(Buffer.from(await res.arrayBuffer()).equals(PDF)).toBe(true)
    }
    expect(fake.client.download).toHaveBeenCalledWith("1", "2", {
      uid: true,
      decodeText: false,
    })
    for (const [, opts] of fake.client.mailboxOpen.mock.calls) {
      expect(opts).toEqual({ readOnly: true })
    }
    expect(fake.client.messageFlagsAdd).not.toHaveBeenCalled()
  })

  test("serve the whole source as message/rfc822", async () => {
    const { links } = start()
    const url = await links.download({
      messageId: "e.m1",
      name: "Invoice.eml",
      type: "message/rfc822",
    })
    const res = await fetch(url)
    expect(res.headers.get("content-type")).toBe("message/rfc822")
    expect(await res.text()).toBe(SOURCE)
  })

  test("answer 404 after 24 hours, and for an unknown token", async () => {
    const { links, clock } = start()
    const url = await links.download({
      messageId: "e.m1",
      part: "2",
      name: "a.pdf",
      type: "application/pdf",
    })
    clock.now += 24 * 60 * 60 * 1000 - 1
    expect((await fetch(url)).status).toBe(200)
    clock.now += 1
    expect((await fetch(url)).status).toBe(404)
    expect(
      (await fetch(`${new URL(url).origin}/attachments/nope`)).status,
    ).toBe(404)
  })
})

describe("preview links", () => {
  test("mint image proxy links only for proxyable URLs, and part links that serve the part", async () => {
    const { links } = start()
    const preview = await links.preview()
    expect(preview.base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(preview.image("https://cdn.example.com/logo.png")).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/image-proxy\/[\w-]{43}$/,
    )
    expect(preview.image("http://cdn.example.com/logo.png")).toBeNull()
    expect(preview.image("https://192.168.1.1/x.png")).toBeNull()
    const part = preview.part({
      messageId: "e.m1",
      part: "2",
      name: "qr.png",
      type: "image/png",
    })
    const res = await fetch(part)
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("image/png")
  })

  test("answer 404 for an unknown image token", async () => {
    const { links } = start()
    const { base } = await links.preview()
    expect((await fetch(`${base}/image-proxy/nope`)).status).toBe(404)
    expect((await fetch(`${base}/image-proxy/`)).status).toBe(404)
  })
})

describe("upload links", () => {
  test("take one file and answer with the blobId it is kept under for an hour", async () => {
    const { links, clock } = start()
    const { url, expiresAt } = await links.upload("scan.pdf", "application/pdf")
    expect(expiresAt).toBe(15 * 60 * 1000)
    const res = await fetch(url, { method: "PUT", body: PDF })
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(body).toMatchObject({
      filename: "scan.pdf",
      mimeType: "application/pdf",
      size: PDF.length,
    })
    const blobId = body.blobId as string
    expect(blobId).toMatch(/^up\./)
    expect(body.next).toContain(
      `{"blobId":"${blobId}","filename":"scan.pdf","mimeType":"application/pdf"}`,
    )
    expect((await links.uploaded(blobId))?.equals(PDF)).toBe(true)

    const again = await fetch(url, { method: "PUT", body: PDF })
    expect(again.status).toBe(404)
    expect(await again.json()).toMatchObject({ error: "not_found" })

    clock.now += 60 * 60 * 1000
    expect(await links.uploaded(blobId)).toBeUndefined()
  })

  test("refuse an empty body, and expire after 15 minutes", async () => {
    const { links, clock } = start()
    const empty = await links.upload("a.txt", "text/plain")
    const res = await fetch(empty.url, { method: "PUT", body: "" })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: "empty" })

    const late = await links.upload("b.txt", "text/plain")
    clock.now += 15 * 60 * 1000
    expect((await fetch(late.url, { method: "PUT", body: "x" })).status).toBe(
      404,
    )
  })

  test("refuse a declared oversize file without spending the URL", async () => {
    const { links } = start()
    const { url } = await links.upload("big.bin", "application/octet-stream")
    const { request } = await import("node:http")
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        url,
        {
          method: "PUT",
          headers: { "content-length": String(26 * 1024 * 1024) },
        },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        },
      )
      req.on("error", reject)
      req.end()
    })
    expect(status).toBe(413)
    expect((await fetch(url, { method: "PUT", body: "small" })).status).toBe(
      200,
    )
  })
})
