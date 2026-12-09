import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"

import type { Links } from "../links.js"
import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { attachmentBlobId, READ_ONLY } from "./imap.js"
import {
  downloadAttachment,
  registerDownloadAttachment,
} from "./download-attachment.js"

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

describe("download_attachment", () => {
  test("registers read-only with langmail-mcp's inputs", () => {
    const server = { registerTool: vi.fn() }
    registerDownloadAttachment(
      fakeClient([]).imap,
      undefined,
      server as unknown as McpServer,
    )
    expect(server.registerTool).toHaveBeenCalledWith(
      "download_attachment",
      expect.objectContaining({
        title: "Download attachment",
        annotations: READ_ONLY,
        description: expect.stringContaining("http://127.0.0.1"),
      }),
      expect.any(Function),
    )
  })

  test("mints a link for the listed blobId and returns no content", async () => {
    const { imap } = fakeClient(folders())
    const links = fakeLinks()
    const blobId = attachmentBlobId("e.m1", "2")
    const result = await downloadAttachment(imap, links as Links, {
      emailId: "e.m1",
      blobId,
    })
    expect(result.isError).toBeUndefined()
    expect(links.download).toHaveBeenCalledWith({
      messageId: "e.m1",
      part: "2",
      name: "invoice-2026-06.pdf",
      type: "application/pdf",
    })
    expect(text(result)).toBe(
      "invoice-2026-06.pdf (application/pdf, 182.4 KB)\n" +
        "Download URL (expires in 24 hours):\n" +
        "http://127.0.0.1:4100/attachments/TOKEN\n\n" +
        "Save it straight to a file, e.g.:\n" +
        "  curl -sS -o 'invoice-2026-06.pdf' 'http://127.0.0.1:4100/attachments/TOKEN'\n" +
        "Do not fetch this URL into the conversation — the file may be large.",
    )
  })

  test("refuses a part that is not an attachment, or another message's", async () => {
    const { imap } = fakeClient(folders())
    const links = fakeLinks()
    for (const blobId of [
      attachmentBlobId("e.m1", "1"),
      attachmentBlobId("e.other", "2"),
    ]) {
      const result = await downloadAttachment(imap, links as Links, {
        emailId: "e.m1",
        blobId,
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toBe(
        `No attachment with blobId ${blobId} on message e.m1.`,
      )
    }
    const gone = await downloadAttachment(imap, links as Links, {
      emailId: "e.gone",
      blobId: attachmentBlobId("e.gone", "2"),
    })
    expect(text(gone)).toBe("Email not found: e.gone")
    expect(links.download).not.toHaveBeenCalled()
  })

  test("answers with the setup error without an account", async () => {
    const result = await downloadAttachment(fakeClient([]).imap, undefined, {
      emailId: "e.m1",
      blobId: "a.x",
    })
    expect(text(result)).toContain("imap-mcp is not set up")
  })
})
