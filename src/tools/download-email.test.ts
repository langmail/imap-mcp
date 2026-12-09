import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"

import type { Links } from "../links.js"
import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { READ_ONLY } from "./imap.js"
import {
  downloadEmail,
  emlFilename,
  registerDownloadEmail,
} from "./download-email.js"

const folders = (): FakeFolder[] => [
  {
    path: "INBOX",
    messages: [
      {
        uid: 1,
        emailId: "m1",
        date: "2026-11-01T09:00:00Z",
        subject: "Your invoice for June",
        from: "billing@example.com",
        source: "Subject: Your invoice for June\r\n\r\nHi\r\n",
        size: 49_357,
        flags: [],
        bodyStructure: {
          type: "multipart/mixed",
          childNodes: [
            { type: "text/plain", part: "1" },
            {
              type: "application/pdf",
              part: "2",
              disposition: "attachment",
              dispositionParameters: { filename: "invoice-2026-06.pdf" },
              size: 186_778,
            },
          ],
        },
      },
    ],
  },
]

const fakeLinks = () => ({
  download: vi.fn(async () => "http://127.0.0.1:4100/attachments/TOKEN"),
  upload: vi.fn(async () => ({
    url: "http://127.0.0.1:4100/attachments/uploads/UPTOKEN",
    expiresAt: Date.UTC(2026, 9, 26, 9, 15),
  })),
  uploaded: vi.fn(async () => undefined),
  preview: vi.fn(),
  close: vi.fn(async () => {}),
})

const text = (r: { content: { text: string }[] }) => r.content[0].text

describe("download_email", () => {
  test("registers read-only", () => {
    const server = { registerTool: vi.fn() }
    registerDownloadEmail(
      fakeClient([]).imap,
      undefined,
      server as unknown as McpServer,
    )
    expect(server.registerTool).toHaveBeenCalledWith(
      "download_email",
      expect.objectContaining({
        title: "Download email source",
        annotations: READ_ONLY,
      }),
      expect.any(Function),
    )
  })

  test("mints a link for the whole source, named after the subject", async () => {
    const { imap, client } = fakeClient(folders())
    const links = fakeLinks()
    const result = await downloadEmail(imap, links as Links, {
      emailId: "e.m1",
    })
    expect(links.download).toHaveBeenCalledWith({
      messageId: "e.m1",
      name: "Your invoice for June.eml",
      type: "message/rfc822",
    })
    expect(text(result)).toContain(
      "Your invoice for June.eml (message/rfc822, 48.2 KB)\nDownload URL (expires in 24 hours):\n",
    )
    expect(text(result)).toContain(
      "  curl -sS -o 'Your invoice for June.eml' 'http://127.0.0.1:4100/attachments/TOKEN'\n",
    )
    expect(text(result)).not.toContain("Hi")
    expect(client.messageFlagsAdd).not.toHaveBeenCalled()
  })

  test("refuses an unknown id", async () => {
    const result = await downloadEmail(
      fakeClient(folders()).imap,
      fakeLinks() as Links,
      { emailId: "e.gone" },
    )
    expect(text(result)).toBe(
      "Email not found: e.gone. Nothing was downloaded. Use search_emails or get_thread to find the message id.",
    )
  })

  test("cleans the filename and caps it at 200 bytes", () => {
    expect(emlFilename(`Re: a/b "c" 'd'`, "e.m1")).toBe("Re: a_b _c_ _d_.eml")
    expect(emlFilename("", "e.m1")).toBe("e.m1.eml")
    // curl reads `-o -` as stdout.
    expect(emlFilename("- -", "e.m1")).toBe("e.m1.eml")
    expect(emlFilename("請".repeat(100), "e.m1")).toBe(`${"請".repeat(66)}.eml`)
  })
})
