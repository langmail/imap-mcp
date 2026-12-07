import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"

import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { encodeMessageId, READ_ONLY, uidRanges } from "./imap.js"
import {
  queryTerms,
  registerSearchEmails,
  type SearchEmailsArgs,
  searchEmails,
  searchEmailsShape,
} from "./search-emails.js"

const gmail = (): FakeFolder[] => [
  {
    path: "INBOX",
    messages: [
      {
        uid: 1,
        emailId: "m1",
        date: "2026-11-01T09:00:00Z",
        subject: "Invoice November",
        from: "billing@example.com",
        text: "Your invoice from Example Corp",
        flags: ["$label:todo"],
      },
      {
        uid: 2,
        emailId: "m2",
        date: "2026-11-02T09:00:00Z",
        subject: "Lunch?",
        from: "friend@example.org",
        flags: ["\\Seen"],
      },
    ],
  },
  { path: "[Gmail]", flags: ["\\Noselect"], messages: [] },
  {
    path: "[Gmail]/Sent Mail",
    specialUse: "\\Sent",
    messages: [
      {
        uid: 7,
        emailId: "m3",
        date: "2026-11-03T09:00:00Z",
        subject: "Re: Lunch?",
        from: "me@example.com",
        flags: ["\\Seen"],
      },
    ],
  },
  {
    path: "Work",
    messages: [
      {
        uid: 3,
        emailId: "m1",
        date: "2026-11-01T09:00:00Z",
        subject: "Invoice November",
        from: "billing@example.com",
        text: "Your invoice from Example Corp",
        flags: ["$label:todo"],
      },
      {
        uid: 4,
        emailId: "m4",
        date: "2026-10-01T09:00:00Z",
        subject: "Old invoice",
        from: "billing@example.com",
        flags: ["\\Flagged"],
        bodyStructure: {
          type: "multipart/mixed",
          childNodes: [
            { type: "text/plain", part: "1" },
            {
              type: "application/pdf",
              part: "2",
              disposition: "attachment",
              dispositionParameters: { filename: "invoice.pdf" },
              size: 2048,
            },
            {
              type: "image/png",
              part: "3",
              disposition: "inline",
              id: "<logo>",
              dispositionParameters: { filename: "logo.png" },
              size: 10,
            },
          ],
        },
      },
    ],
  },
]

const search = (folders: FakeFolder[], args: Partial<SearchEmailsArgs>) => {
  const fake = fakeClient(folders)
  const result = searchEmails(fake.createClient, {
    limit: 20,
    ...args,
  } as SearchEmailsArgs)
  return { ...fake, result }
}

const text = async (p: Promise<{ content: { text: string }[] }>) =>
  (await p).content[0].text

describe("search_emails", () => {
  test("registers as a read-only tool named search_emails", () => {
    const server = { registerTool: vi.fn() }
    registerSearchEmails(
      fakeClient([]).createClient,
      server as unknown as McpServer,
    )
    expect(server.registerTool).toHaveBeenCalledWith(
      "search_emails",
      expect.objectContaining({ annotations: READ_ONLY }),
      expect.any(Function),
    )
  })

  test("requires at least one filter", async () => {
    const server = { registerTool: vi.fn() }
    registerSearchEmails(
      fakeClient([]).createClient,
      server as unknown as McpServer,
    )
    const handler = server.registerTool.mock.calls[0][2]
    const result = await handler({ limit: 20 })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("Provide at least one filter")
  })

  test("read: false finds unread mail in every folder, merged by stable id, naming its folders", async () => {
    const { client, result } = search(gmail(), { read: false })
    const out = await text(result)

    expect(out).toMatch(/^2 of 2 message\(s\) matched:/)
    expect(out).toContain(
      `1. Invoice November\n   id: ${encodeMessageId({ kind: "stable", emailId: "m1" })}\n   from: billing@example.com\n   date: 2026-11-01T09:00:00Z\n   folders: Inbox, Work\n   tags: todo\n   flags: unread`,
    )
    expect(out).toContain("2. Old invoice")
    expect(out).not.toContain("Lunch")
    // \Noselect folders are never opened; every open is read-only
    const opened = client.mailboxOpen.mock.calls
    expect(opened.map((c) => c[0])).not.toContain("[Gmail]")
    expect(opened.every((c) => c[1]?.readOnly === true)).toBe(true)
  })

  test("Sent resolves through the special-use attribute", async () => {
    const out = await text(search(gmail(), { mailbox: "Sent" }).result)
    expect(out).toContain("Re: Lunch?")
    expect(out).toContain("folders: Sent")
    expect(out).not.toContain("Invoice")
  })

  test("any other mailbox matches a folder name exactly, and a miss lists the folders", async () => {
    expect(await text(search(gmail(), { mailbox: "Work" }).result)).toContain(
      "Old invoice",
    )
    const miss = await search(gmail(), { mailbox: "work" }).result
    expect(miss.isError).toBe(true)
    expect(miss.content[0].text).toBe(
      "Mailbox not found: work. Nothing was searched. Available folders: Inbox, Sent, Work.",
    )
  })

  test("passes the flag and sender filters to IMAP SEARCH", async () => {
    const { client, result } = search(gmail(), {
      starred: true,
      todo: false,
      from: "billing",
      mailbox: "Work",
    })
    expect(await text(result)).toContain("Old invoice")
    expect(client.search).toHaveBeenCalledWith(
      { flagged: true, unKeyword: "$label:todo", from: "billing" },
      { uid: true },
    )
  })

  test("todo: true finds the to-do list", async () => {
    const out = await text(search(gmail(), { todo: true }).result)
    expect(out).toMatch(/^1 of 1 message/)
    expect(out).toContain("Invoice November")
  })

  test("after and before bound the received time exactly", async () => {
    const out = await text(
      search(gmail(), {
        after: "2026-11-01T10:00:00Z",
        before: "2026-11-03T09:00:00Z",
      }).result,
    )
    expect(out).toMatch(/^1 of 1 message/)
    expect(out).toContain("Lunch?")
  })

  test("lists attachments, hiding inline images", async () => {
    const out = await text(search(gmail(), { starred: true }).result)
    expect(out).toContain(
      "   attachments:\n   1. invoice.pdf — application/pdf, 2.0 KB",
    )
    expect(out).not.toContain("logo.png")
  })

  test("ranks messages holding every term first and shows the terms matched", async () => {
    const out = await text(search(gmail(), { query: "invoice lunch" }).result)
    // every hit holds one term: newest first
    expect(out.indexOf("Re: Lunch?")).toBeLessThan(out.indexOf("Old invoice"))
    expect(out).toContain("matched: 1/2 terms")

    const both = await text(
      search(gmail(), { query: 'invoice "example corp"' }).result,
    )
    expect(both.indexOf("Invoice November")).toBeLessThan(
      both.indexOf("Old invoice"),
    )
    expect(both).toContain("matched: 2/2 terms")
  })

  test("pages with a cursor, without skipping or repeating", async () => {
    const first = await text(search(gmail(), { from: "e", limit: 2 }).result)
    expect(first).toMatch(/^2 of 4 message\(s\) matched — 2 more not shown/)
    const cursor = first.match(/cursor: "([^"]+)"/)![1]

    const second = await text(
      search(gmail(), { from: "e", limit: 2, cursor }).result,
    )
    expect(second).toMatch(/^2 of 2 remaining message\(s\) matched:/)
    expect(second).toContain("Invoice November")
    expect(second).toContain("Old invoice")
    expect(first).not.toContain("Invoice November")

    const other = await search(gmail(), { from: "x", cursor }).result
    expect(other.content[0].text).toContain("cursor belongs to a search")
  })

  test("without a stable id, each folder's copy has its own id", async () => {
    const folders = gmail().map((f) => ({
      ...f,
      messages: f.messages.map((m) => ({ ...m, emailId: undefined })),
    }))
    const out = await text(search(folders, { todo: true }).result)
    expect(out).toMatch(/^2 of 2 message/)
    expect(out).toContain(
      encodeMessageId({ kind: "uid", path: "Work", uidValidity: "1", uid: 3 }),
    )
  })

  test("pages through hits received in the same second without skipping or repeating", async () => {
    const folders: FakeFolder[] = [
      {
        path: "INBOX",
        messages: [1, 2, 3].map((uid) => ({
          uid,
          date: "2026-11-01T09:00:00Z",
          subject: `Same second ${uid}`,
          from: "a@example.com",
        })),
      },
    ]
    const seen: string[] = []
    let cursor: string | undefined
    do {
      const out = await text(
        search(folders, { from: "a", limit: 1, cursor }).result,
      )
      seen.push(...(out.match(/Same second \d/g) ?? []))
      cursor = out.match(/cursor: "([^"]+)"/)?.[1]
    } while (cursor)
    expect(seen.sort()).toEqual([
      "Same second 1",
      "Same second 2",
      "Same second 3",
    ])
  })

  test("fetches hits with UID ranges, not one UID after another", async () => {
    const { client, result } = search(gmail(), { mailbox: "Work" })
    await result
    expect(client.fetch.mock.calls[0][0]).toBe("3:4")
    expect(uidRanges([7, 1, 2, 3, 9, 10])).toBe("1:3,7,9:10")
  })

  test("a refused SEARCH is an error, not an empty result", async () => {
    const fake = fakeClient(gmail())
    fake.client.search.mockResolvedValueOnce(false as never)
    await expect(
      searchEmails(fake.createClient, { limit: 20, read: false }),
    ).rejects.toThrow("The server refused the search in INBOX.")
  })

  test("skips a folder the account cannot open", async () => {
    const fake = fakeClient(gmail())
    const open = fake.client.mailboxOpen.getMockImplementation()!
    fake.client.mailboxOpen.mockImplementation(async (path, opts) => {
      if (path === "Work") throw new Error("NO [NOPERM]")
      return open(path, opts)
    })
    const out = await text(
      searchEmails(fake.createClient, { limit: 20, todo: true }),
    )
    expect(out).toContain("folders: Inbox\n")
  })

  test("a mailbox the account cannot open is an error, not an empty result", async () => {
    const fake = fakeClient(gmail())
    const open = fake.client.mailboxOpen.getMockImplementation()!
    fake.client.mailboxOpen.mockImplementation(async (path, opts) => {
      if (path === "Work") throw new Error("NO [NOPERM]")
      return open(path, opts)
    })
    const result = await searchEmails(fake.createClient, {
      limit: 20,
      mailbox: "Work",
    })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain(
      "Mailbox Work (Work) could not be opened, so nothing was searched.",
    )
  })

  test("lists a forwarded message as one attachment", async () => {
    const folders: FakeFolder[] = [
      {
        path: "INBOX",
        messages: [
          {
            uid: 1,
            date: "2026-11-01T09:00:00Z",
            subject: "Fwd: report",
            from: "a@example.com",
            bodyStructure: {
              type: "multipart/mixed",
              childNodes: [
                { type: "text/plain", part: "1" },
                {
                  type: "message/rfc822",
                  part: "2",
                  size: 3000,
                  childNodes: [
                    {
                      type: "application/pdf",
                      part: "2.1",
                      disposition: "attachment",
                      dispositionParameters: { filename: "inner.pdf" },
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    ]
    const out = await text(search(folders, { from: "a" }).result)
    expect(out).toContain("1. (unnamed) — message/rfc822, 2.9 KB")
    expect(out).not.toContain("inner.pdf")
  })

  test("splits a query into words and quoted phrases", () => {
    expect(queryTerms('invoice "example corp"  2026')).toEqual([
      "invoice",
      "example corp",
      "2026",
    ])
  })
})

describe("searchEmailsShape", () => {
  const after = (value: string) =>
    z.object(searchEmailsShape).safeParse({ after: value }).success

  test("takes a UTC timestamp with or without seconds", () => {
    expect(after("2026-04-01T09:30Z")).toBe(true)
    expect(after("2026-04-01T09:30:00Z")).toBe(true)
    expect(after("2026-04-01T09:30:00.5Z")).toBe(true)
  })

  test("refuses a date alone, an offset and an impossible day", () => {
    expect(after("2026-04-01")).toBe(false)
    expect(after("2026-04-01T09:30:00+02:00")).toBe(false)
    expect(after("2026-02-30T00:00:00Z")).toBe(false)
  })
})
