import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { encodeMessageId, READ_ONLY } from "./imap.js"
import { getEmail, registerGetEmail } from "./get-email.js"

const SOURCE = [
  "From: Example Billing <billing@example.com>",
  "To: jane@example.com",
  "Subject: Invoice November",
  "Date: Sun, 01 Nov 2026 09:00:00 +0000",
  "MIME-Version: 1.0",
  'Content-Type: text/html; charset="utf-8"',
  "",
  "<html><body><h1>Invoice</h1><p>Total: <b>42 EUR</b></p></body></html>",
].join("\r\n")

const folders = (): FakeFolder[] => [
  {
    path: "INBOX",
    uidValidity: 9,
    messages: [
      {
        uid: 1,
        emailId: "m1",
        date: "2026-11-01T09:00:00Z",
        subject: "Invoice November",
        from: "billing@example.com",
        to: "jane@example.com",
        flags: ["$label:todo"],
        source: SOURCE,
        bodyStructure: {
          type: "multipart/mixed",
          childNodes: [
            { type: "text/html", part: "1" },
            {
              type: "application/pdf",
              part: "2",
              disposition: "attachment",
              dispositionParameters: { filename: "invoice.pdf" },
              size: 2048,
            },
          ],
        },
      },
    ],
  },
  {
    path: "Work",
    messages: [
      {
        uid: 5,
        emailId: "m1",
        date: "2026-11-01T09:00:00Z",
        subject: "Invoice November",
        from: "billing@example.com",
      },
    ],
  },
  {
    path: "Old",
    uidValidity: 4,
    messages: [
      {
        uid: 2,
        date: "2026-01-01T09:00:00Z",
        subject: "Big one",
        from: "friend@example.org",
        text: "Plain text body",
        source: SOURCE,
        size: 20_000_000,
        bodyStructure: {
          type: "multipart/mixed",
          childNodes: [{ type: "text/plain", part: "1" }],
        },
      },
    ],
  },
]

const stable = encodeMessageId({ kind: "stable", emailId: "m1" })

describe("get_email", () => {
  test("registers as a read-only tool named get_email", () => {
    const server = { registerTool: vi.fn() }
    registerGetEmail(
      fakeClient([]).createClient,
      server as unknown as McpServer,
    )
    expect(server.registerTool).toHaveBeenCalledWith(
      "get_email",
      expect.objectContaining({ annotations: READ_ONLY }),
      expect.any(Function),
    )
  })

  test("reads a message by stable id: recipients, every folder, Markdown body, attachments", async () => {
    const { client, createClient } = fakeClient(folders())
    const result = await getEmail(createClient, stable)
    const out = result.content[0].text

    expect(out).toMatch(
      /^Subject: Invoice November\nFrom: billing@example.com\nTo: jane@example.com\nDate: 2026-11-01T09:00:00Z\nFolders: Inbox, Work\nTags: todo\n\n/,
    )
    expect(out).toContain("42 EUR")
    expect(out).not.toContain("<html>")
    expect(out).toMatch(
      /\n\nAttachments \(1\):\n1\. invoice\.pdf — application\/pdf, 2\.0 KB$/,
    )
    // Opened read-only, so \Seen never changes
    expect(
      client.mailboxOpen.mock.calls.every((c) => c[1]?.readOnly === true),
    ).toBe(true)
  })

  test("reads a message by folder and UID, falling back to its text part when too large", async () => {
    const id = encodeMessageId({
      kind: "uid",
      path: "Old",
      uidValidity: "4",
      uid: 2,
    })
    const { client: c, createClient: make } = fakeClient(folders())
    const out = (await getEmail(make, id)).content[0].text
    expect(out).toContain("Folders: Old")
    expect(out).toMatch(/\n\nPlain text body$/)
    // Over 10 MB: the raw message is never fetched
    expect(
      c.fetchOne.mock.calls.some((call) => "source" in (call[1] ?? {})),
    ).toBe(false)
  })

  test("a UID id from another UIDVALIDITY is not found", async () => {
    const { createClient } = fakeClient(folders())
    const id = encodeMessageId({
      kind: "uid",
      path: "Old",
      uidValidity: "3",
      uid: 2,
    })
    const result = await getEmail(createClient, id)
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("Email not found")
  })

  test("an unknown or malformed id is an error", async () => {
    const { createClient } = fakeClient(folders())
    expect(
      (
        await getEmail(
          createClient,
          encodeMessageId({ kind: "stable", emailId: "nope" }),
        )
      ).isError,
    ).toBe(true)
    const bad = await getEmail(createClient, "garbage")
    expect(bad.isError).toBe(true)
    expect(bad.content[0].text).toContain("Not a message id")
  })
})
