import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { encodeMessageId, READ_ONLY } from "./imap.js"
import { getThread, messageIdsIn, registerGetThread } from "./get-thread.js"

// Gmail-like: stable message ids and thread ids, a message in two folders.
const gmail = (): FakeFolder[] => [
  {
    path: "INBOX",
    messages: [
      {
        uid: 1,
        emailId: "m1",
        threadId: "t1",
        date: "2026-11-01T09:00:00Z",
        subject: "Offsite plan",
        from: "lead@example.com",
      },
      {
        uid: 2,
        emailId: "m3",
        threadId: "t1",
        date: "2026-11-03T09:00:00Z",
        subject: "Re: Offsite plan",
        from: "lead@example.com",
      },
      {
        uid: 3,
        emailId: "m9",
        threadId: "t9",
        date: "2026-11-02T09:00:00Z",
        subject: "Unrelated",
        from: "news@example.org",
      },
    ],
  },
  {
    path: "[Gmail]/Sent Mail",
    specialUse: "\\Sent",
    messages: [
      {
        uid: 7,
        emailId: "m2",
        threadId: "t1",
        date: "2026-11-02T10:00:00Z",
        subject: "Re: Offsite plan",
        from: "me@example.com",
        flags: ["\\Seen"],
      },
    ],
  },
  {
    path: "[Gmail]/All Mail",
    specialUse: "\\All",
    messages: [
      {
        uid: 11,
        emailId: "m1",
        threadId: "t1",
        date: "2026-11-01T09:00:00Z",
        subject: "Offsite plan",
        from: "lead@example.com",
      },
    ],
  },
]

// A plain IMAP server: no stable ids, threads only by headers.
const plain = (): FakeFolder[] => [
  {
    path: "INBOX",
    uidValidity: 5,
    messages: [
      {
        uid: 1,
        date: "2026-11-01T09:00:00Z",
        subject: "Budget",
        from: "cfo@example.com",
        messageId: "<root@example.com>",
      },
      {
        uid: 2,
        date: "2026-11-03T09:00:00Z",
        subject: "Re: Budget",
        from: "cfo@example.com",
        messageId: "<r2@example.com>",
        inReplyTo: "<r1@example.org>",
        references: "<root@example.com>\r\n <r1@example.org>",
      },
      {
        uid: 3,
        date: "2026-11-02T09:00:00Z",
        subject: "Lunch",
        from: "friend@example.org",
        messageId: "<lunch@example.org>",
      },
      {
        uid: 4,
        date: "2026-11-04T09:00:00Z",
        subject: "No id",
        from: "old@example.org",
      },
    ],
  },
  {
    path: "Sent",
    specialUse: "\\Sent",
    uidValidity: 6,
    messages: [
      {
        uid: 9,
        date: "2026-11-02T10:00:00Z",
        subject: "Re: Budget",
        from: "me@example.org",
        messageId: "<r1@example.org>",
        inReplyTo: "<root@example.com>",
        references: "<root@example.com>",
        flags: ["\\Seen"],
      },
    ],
  },
]

const uidId = (path: string, uidValidity: string, uid: number) =>
  encodeMessageId({ kind: "uid", path, uidValidity, uid })

describe("get_thread", () => {
  test("registers as a read-only tool named get_thread", () => {
    const server = { registerTool: vi.fn() }
    registerGetThread(
      fakeClient([]).createClient,
      server as unknown as McpServer,
    )
    expect(server.registerTool).toHaveBeenCalledWith(
      "get_thread",
      expect.objectContaining({ annotations: READ_ONLY }),
      expect.any(Function),
    )
  })

  test("by thread id: the conversation across folders, oldest first, the requested one marked", async () => {
    const { client, createClient } = fakeClient(gmail())
    const result = await getThread(
      createClient,
      encodeMessageId({ kind: "stable", emailId: "m3" }),
    )
    const out = result.content[0].text
    expect(result.isError).toBeUndefined()
    expect(out).toMatch(/^3 message\(s\) in thread:\n\n1\. Offsite plan\n/)
    expect(out).toContain("   id: e.m1\n")
    expect(out).toContain("   folders: Inbox, [Gmail]/All Mail\n")
    expect(out).toMatch(
      /2\. Re: Offsite plan\n {3}id: e\.m2\n {3}from: me@example\.com\n {3}date: 2026-11-02T10:00:00Z\n {3}folders: Sent\n\n/,
    )
    expect(out).toContain("3. Re: Offsite plan  ← requested\n   id: e.m3")
    expect(out).not.toContain("Unrelated")
    // Opened read-only, so \Seen never changes
    expect(
      client.mailboxOpen.mock.calls.every((c) => c[1]?.readOnly === true),
    ).toBe(true)
  })

  test("by headers: replies in Sent and later replies, not other mail", async () => {
    const { client, createClient } = fakeClient(plain())
    const root = uidId("INBOX", "5", 1)
    const out = (await getThread(createClient, root)).content[0].text
    expect(out).toBe(
      [
        "3 message(s) in thread:",
        "",
        "1. Budget  ← requested",
        `   id: ${root}`,
        "   from: cfo@example.com",
        "   date: 2026-11-01T09:00:00Z",
        "   folders: Inbox",
        "   flags: unread",
        "",
        "2. Re: Budget",
        `   id: ${uidId("Sent", "6", 9)}`,
        "   from: me@example.org",
        "   date: 2026-11-02T10:00:00Z",
        "   folders: Sent",
        "",
        "3. Re: Budget",
        `   id: ${uidId("INBOX", "5", 2)}`,
        "   from: cfo@example.com",
        "   date: 2026-11-03T09:00:00Z",
        "   folders: Inbox",
        "   flags: unread",
      ].join("\n"),
    )
    expect(out).not.toContain("Lunch")
    expect(out).not.toContain("No id")
    expect(
      client.mailboxOpen.mock.calls.every((c) => c[1]?.readOnly === true),
    ).toBe(true)
  })

  test("by headers from the middle of a thread: parent and child found", async () => {
    const { createClient } = fakeClient(plain())
    const out = (await getThread(createClient, uidId("Sent", "6", 9)))
      .content[0].text
    expect(out).toMatch(/^3 message\(s\) in thread:/)
    expect(out).toContain("2. Re: Budget  ← requested")
  })

  test("by headers from the newest reply: its References find the root, In-Reply-To a later reply", async () => {
    const withLater = plain()
    // A client that sets In-Reply-To but no References.
    withLater[0].messages.push({
      uid: 5,
      date: "2026-11-05T09:00:00Z",
      subject: "Re: Re: Budget",
      from: "me@example.org",
      messageId: "<r3@example.org>",
      inReplyTo: "<r2@example.com>",
    })
    const { createClient } = fakeClient(withLater)
    const out = (await getThread(createClient, uidId("INBOX", "5", 2)))
      .content[0].text
    const subjects = [...out.matchAll(/^\d+\. (.*)$/gm)].map((m) => m[1])
    expect(subjects).toEqual([
      "Budget",
      "Re: Budget",
      "Re: Budget  ← requested",
      "Re: Re: Budget",
    ])
  })

  test("a message without a Message-ID is a thread of one", async () => {
    const { createClient } = fakeClient(plain())
    const out = (await getThread(createClient, uidId("INBOX", "5", 4)))
      .content[0].text
    expect(out).toMatch(
      /^1 message\(s\) in thread:\n\n1\. No id {2}← requested\n/,
    )
  })

  test("an unknown or malformed id is an error", async () => {
    const { createClient } = fakeClient(gmail())
    const missing = await getThread(
      createClient,
      encodeMessageId({ kind: "stable", emailId: "nope" }),
    )
    expect(missing.isError).toBe(true)
    expect(missing.content[0].text).toContain("Thread not found for message")
    const bad = await getThread(createClient, "garbage")
    expect(bad.isError).toBe(true)
    expect(bad.content[0].text).toContain("Not a message id")
  })

  test("reads message ids out of a folded header", () => {
    expect(messageIdsIn("<a@example.com>\r\n <b@example.org> junk")).toEqual([
      "<a@example.com>",
      "<b@example.org>",
    ])
    expect(messageIdsIn("")).toEqual([])
  })
})
