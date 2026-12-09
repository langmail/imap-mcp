import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"

import {
  EMAIL_VIEWER_RESOURCE_URI,
  PREVIEW_META_KEY,
} from "../email-render/meta.js"
import type { Links, PreviewLinks } from "../links.js"
import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { READ_ONLY } from "./imap.js"
import { previewEmail, registerPreviewEmail } from "./preview-email.js"

const HTML =
  '<table><tr><td style="color:red">Gate B12</td></tr></table>' +
  '<img src="cid:qr@example.com" alt="QR">' +
  '<img src="https://cdn.example.com/logo.png">' +
  '<img src="http://tracker.example.com/pixel.gif">' +
  '<script>alert(1)</script><a href="#" onclick="steal()">x</a>' +
  '<form><input></form><iframe src="https://example.com"></iframe>'

const ticket = {
  uid: 1,
  emailId: "m1",
  date: "2026-11-01T09:00:00Z",
  subject: "Your boarding pass",
  from: "Example Air <checkin@example.com>",
  flags: ["$label:ticket"],
  source: "Subject: Your boarding pass\r\n\r\nGate B12\r\n",
  bodyStructure: {
    type: "multipart/mixed",
    childNodes: [
      {
        type: "multipart/related",
        childNodes: [
          {
            type: "multipart/alternative",
            childNodes: [
              { type: "text/plain", part: "1.1.1", size: 20 },
              { type: "text/html", part: "1.1.2", size: HTML.length },
            ],
          },
          {
            type: "image/png",
            part: "1.2",
            id: "<qr@example.com>",
            disposition: "inline",
            dispositionParameters: { filename: "qr.png" },
            size: 900,
          },
        ],
      },
      {
        type: "application/pdf",
        part: "2",
        disposition: "attachment",
        dispositionParameters: { filename: "pass.pdf" },
        size: 4096,
      },
    ],
  },
  parts: { "1.1.2": HTML },
}

const folders = (message: object = ticket): FakeFolder[] => [
  { path: "INBOX", messages: [message as FakeFolder["messages"][number]] },
]

const fakeLinks = () => {
  const preview: PreviewLinks = {
    base: "http://127.0.0.1:4100",
    image: vi.fn((url: string) =>
      url.startsWith("https://")
        ? "http://127.0.0.1:4100/image-proxy/IMG"
        : null,
    ),
    part: vi.fn(() => "http://127.0.0.1:4100/attachments/QR"),
  }
  return { preview: vi.fn(async () => preview), urls: preview }
}

type Result = Awaited<ReturnType<typeof previewEmail>>
const html = (r: Result) =>
  (r._meta as Record<string, { html: string; renderSource: string }>)[
    PREVIEW_META_KEY
  ]

describe("preview_email", () => {
  test("registers langmail-mcp's read-only tool, bound to the viewer", () => {
    const server = { registerTool: vi.fn() }
    registerPreviewEmail(
      fakeClient([]).imap,
      undefined,
      server as unknown as McpServer,
    )
    expect(server.registerTool).toHaveBeenCalledWith(
      "preview_email",
      expect.objectContaining({
        title: "Preview email",
        annotations: READ_ONLY,
        _meta: expect.objectContaining({
          ui: { resourceUri: EMAIL_VIEWER_RESOURCE_URI },
        }),
      }),
      expect.any(Function),
    )
  })

  test("renders the sanitized HTML for the view and gives the model metadata only", async () => {
    const { imap, client } = fakeClient(folders())
    const links = fakeLinks()
    const result = await previewEmail(imap, links as unknown as Links, "e.m1")

    expect(result.isError).toBeUndefined()
    expect(result.structuredContent).toEqual({
      attachmentCount: 1,
      date: "2026-11-01T09:00:00Z",
      from: "Example Air <checkin@example.com>",
      renderSource: "html",
      subject: "Your boarding pass",
      tags: ["ticket"],
    })
    expect(result.content).toHaveLength(1)
    expect(result.content[0].text).toContain(
      'Preview of "Your boarding pass" prepared (html rendering).',
    )
    expect(result.content[0].text).toContain("use get_email")
    expect(result.content[0].text).not.toContain("Gate B12")

    const { html: body, renderSource } = html(result)
    expect(renderSource).toBe("html")
    expect(body).toContain('<td style="color:red">Gate B12</td>')
    expect(body).toContain('src="http://127.0.0.1:4100/attachments/QR"')
    expect(body).toContain('src="http://127.0.0.1:4100/image-proxy/IMG"')
    expect(body).not.toContain("tracker.example.com")
    expect(body).not.toMatch(/<script|onclick|<form|<input|<iframe/)
    expect(links.urls.part).toHaveBeenCalledWith({
      messageId: "e.m1",
      part: "1.2",
      name: "inline",
      type: "image/png",
    })
    expect(client.download).toHaveBeenCalledWith("1", "1.1.2", { uid: true })
    expect(client.messageFlagsAdd).not.toHaveBeenCalled()
  })

  test("falls back to the text body without an HTML part", async () => {
    const { imap } = fakeClient(
      folders({
        ...ticket,
        bodyStructure: { type: "text/plain", part: "1" },
        parts: undefined,
      }),
    )
    const result = await previewEmail(
      imap,
      fakeLinks() as unknown as Links,
      "e.m1",
    )
    expect(result.structuredContent).toMatchObject({
      renderSource: "text",
      attachmentCount: 0,
    })
    expect(html(result).html).toMatch(/^<pre [^>]*>Gate B12<\/pre>$/)
  })

  test("falls back to the text body for an HTML part over 2,000,000 bytes or an empty one", async () => {
    for (const [size, part] of [
      [2_000_001, HTML],
      [10, "   "],
    ] as const) {
      const alt = ticket.bodyStructure.childNodes[0].childNodes![0]
      const message = {
        ...ticket,
        bodyStructure: {
          type: "multipart/alternative",
          childNodes: [
            alt.childNodes![0],
            { type: "text/html", part: "1.1.2", size },
          ],
        },
        parts: { "1.1.2": part },
      }
      const { imap } = fakeClient(folders(message))
      const result = await previewEmail(
        imap,
        fakeLinks() as unknown as Links,
        "e.m1",
      )
      expect(html(result).renderSource).toBe("text")
      expect(html(result).html).toContain("Gate B12")
    }
  })

  test("measures a base64 HTML part by its decoded size", async () => {
    const message = {
      ...ticket,
      bodyStructure: {
        type: "text/html",
        part: "1",
        encoding: "base64",
        size: 2_600_000,
      },
      parts: { "1": HTML },
    }
    const { imap } = fakeClient(folders(message))
    const result = await previewEmail(
      imap,
      fakeLinks() as unknown as Links,
      "e.m1",
    )
    expect(html(result).renderSource).toBe("html")
  })

  test("shows (no text body) when the message has no body at all", async () => {
    const { imap } = fakeClient(
      folders({
        ...ticket,
        source: "Subject: x\r\n\r\n",
        bodyStructure: { type: "text/plain", part: "1" },
        parts: undefined,
      }),
    )
    const result = await previewEmail(
      imap,
      fakeLinks() as unknown as Links,
      "e.m1",
    )
    expect(html(result).html).toContain("(no text body)")
  })

  test("answers Email not found for an unknown or malformed id", async () => {
    const { imap } = fakeClient(folders())
    for (const id of ["e.nope", "garbage"]) {
      const result = await previewEmail(
        imap,
        fakeLinks() as unknown as Links,
        id,
      )
      expect(result).toEqual({
        content: [{ type: "text", text: `Email not found: ${id}` }],
        isError: true,
      })
    }
  })

  test("answers with the setup error without an account", async () => {
    const result = await previewEmail(fakeClient([]).imap, undefined, "e.m1")
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("imap-mcp is not set up")
  })
})
