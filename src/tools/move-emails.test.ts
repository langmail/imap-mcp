import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { ACCOUNT_WRITE, encodeMessageId } from "./imap.js"
import { moveEmails, registerMoveEmails } from "./move-emails.js"

const msg = (uid: number, emailId?: string, flags?: string[]) => ({
  uid,
  emailId,
  date: "2026-11-01T09:00:00Z",
  subject: `Message ${uid}`,
  from: "sender@example.com",
  flags,
})

const folders = (): FakeFolder[] => [
  {
    path: "INBOX",
    messages: [msg(1, "m1", ["\\Flagged"]), msg(2, "m2")],
  },
  { path: "Projects", messages: [] },
  { path: "Bin", specialUse: "\\Trash", messages: [] },
  { path: "Work", messages: [msg(3, "m1", ["\\Flagged"])] },
]

const stable = (emailId: string) => encodeMessageId({ kind: "stable", emailId })
const subjects = (f: FakeFolder | undefined) =>
  f?.messages.map((m) => m.subject)

describe("move_emails", () => {
  test("registers as an account write named move_emails", () => {
    const server = { registerTool: vi.fn() }
    registerMoveEmails(
      fakeClient([]).createClient,
      server as unknown as McpServer,
    )
    expect(server.registerTool).toHaveBeenCalledWith(
      "move_emails",
      expect.objectContaining({ annotations: ACCOUNT_WRITE }),
      expect.any(Function),
    )
  })

  test("moves every copy into the folder, keeping flags", async () => {
    const data = folders()
    const { createClient } = fakeClient(data)
    const result = await moveEmails(createClient, {
      ids: [stable("m1")],
      mailbox: "Projects",
    })
    expect(result).toEqual({
      content: [{ type: "text", text: "Moved 1 message(s) to Projects." }],
    })
    expect(subjects(data[0])).toEqual(["Message 2"])
    expect(subjects(data[3])).toEqual([])
    expect(data[1].messages.every((m) => m.flags?.includes("\\Flagged"))).toBe(
      true,
    )
  })

  test("a place name resolves to its folder, and a re-run changes nothing", async () => {
    const data = folders()
    const { createClient } = fakeClient(data)
    await moveEmails(createClient, { ids: [stable("m2")], mailbox: "Projects" })
    const back = await moveEmails(createClient, {
      ids: [stable("m2")],
      mailbox: "inbox",
    })
    expect(back.content[0].text).toBe("Moved 1 message(s) to inbox.")
    const again = await moveEmails(createClient, {
      ids: [stable("m2")],
      mailbox: "inbox",
    })
    expect(again).toEqual({
      content: [
        {
          type: "text",
          text: "Moved 0 message(s) to inbox. 1 message(s) already only in inbox.",
        },
      ],
    })
  })

  test("an unknown folder is an error listing the folders, and nothing is created", async () => {
    const data = folders()
    const { client, createClient } = fakeClient(data)
    const result = await moveEmails(createClient, {
      ids: [stable("m1")],
      mailbox: "Receipts",
    })
    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: "Mailbox not found: Receipts. Nothing was moved. Available folders: Inbox, Trash, Projects, Work.",
        },
      ],
      isError: true,
    })
    expect(client.commands).toEqual([])
  })

  test.each(["Trash", "trash", "Bin"])(
    "refuses %s as the destination",
    async (mailbox) => {
      const { client, createClient } = fakeClient(folders())
      const result = await moveEmails(createClient, {
        ids: [stable("m1")],
        mailbox,
      })
      expect(result).toEqual({
        content: [
          {
            type: "text",
            text: `Moving to ${mailbox} is a delete. Use trash_emails instead. Nothing was moved.`,
          },
        ],
        isError: true,
      })
      expect(client.commands).toEqual([])
    },
  )

  test("on Gmail, a message only in All Mail is copied into the folder and stays in All Mail", async () => {
    const data: FakeFolder[] = [
      {
        path: "[Gmail]/All Mail",
        specialUse: "\\All",
        messages: [msg(7, "g1")],
      },
      { path: "Work", messages: [] },
    ]
    const { client, createClient } = fakeClient(data)
    const result = await moveEmails(createClient, {
      ids: [stable("g1")],
      mailbox: "Work",
    })
    expect(result.content[0].text).toBe("Moved 1 message(s) to Work.")
    // A COPY adds the label; a MOVE out of All Mail would delete the message
    expect(client.commands).toEqual(["COPY [Gmail]/All Mail 7 Work"])
    expect(data[0].messages).toHaveLength(1)
  })

  test("on Gmail, a message in the destination and All Mail is already there", async () => {
    const data: FakeFolder[] = [
      {
        path: "[Gmail]/All Mail",
        specialUse: "\\All",
        messages: [msg(7, "g1")],
      },
      { path: "Work", messages: [msg(2, "g1")] },
    ]
    const { client, createClient } = fakeClient(data)
    const result = await moveEmails(createClient, {
      ids: [stable("g1")],
      mailbox: "Work",
    })
    expect(result.content[0].text).toBe(
      "Moved 0 message(s) to Work. 1 message(s) already only in Work.",
    )
    expect(client.commands).toEqual([])
  })

  test("on Gmail, never moves out of Starred or Important, so the star stays", async () => {
    const data: FakeFolder[] = [
      { path: "INBOX", messages: [msg(1, "g1", ["\\Flagged"])] },
      {
        path: "[Gmail]/All Mail",
        specialUse: "\\All",
        messages: [msg(7, "g1")],
      },
      {
        path: "[Gmail]/Starred",
        specialUse: "\\Flagged",
        messages: [msg(8, "g1")],
      },
      {
        path: "[Gmail]/Important",
        specialUse: "\\Important",
        messages: [msg(9, "g1")],
      },
      { path: "Work", messages: [] },
    ]
    const { client, createClient } = fakeClient(data, [
      "MOVE",
      "UIDPLUS",
      "X-GM-EXT-1",
    ])
    const result = await moveEmails(createClient, {
      ids: [stable("g1")],
      mailbox: "Work",
    })
    expect(result.content[0].text).toBe("Moved 1 message(s) to Work.")
    expect(client.commands).toEqual(["MOVE INBOX 1 Work"])
  })
})
