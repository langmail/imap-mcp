import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { ACCOUNT_DESTRUCTIVE, encodeMessageId } from "./imap.js"
import { registerTrashEmails, trashEmails } from "./trash-emails.js"

const msg = (uid: number, emailId?: string, flags?: string[]) => ({
  uid,
  emailId,
  date: "2026-11-01T09:00:00Z",
  subject: `Message ${uid}`,
  from: "sender@example.com",
  flags,
})

const folders = (): FakeFolder[] => [
  { path: "INBOX", messages: [msg(1, "m1", ["\\Seen"]), msg(2, "m2")] },
  { path: "Deleted Items", specialUse: "\\Trash", messages: [] },
]

const stable = (emailId: string) => encodeMessageId({ kind: "stable", emailId })

describe("trash_emails", () => {
  test("registers as an account-destructive tool named trash_emails", () => {
    const server = { registerTool: vi.fn() }
    registerTrashEmails(
      fakeClient([]).createClient,
      server as unknown as McpServer,
    )
    expect(server.registerTool).toHaveBeenCalledWith(
      "trash_emails",
      expect.objectContaining({ annotations: ACCOUNT_DESTRUCTIVE }),
      expect.any(Function),
    )
  })

  test("moves messages into the folder marked Trash, where they stay", async () => {
    const data = folders()
    const { createClient } = fakeClient(data)
    const result = await trashEmails(createClient, {
      ids: [stable("m1"), stable("m1")],
    })
    expect(result).toEqual({
      content: [{ type: "text", text: "Trashed 1 message(s)." }],
    })
    expect(data[0].messages.map((m) => m.subject)).toEqual(["Message 2"])
    expect(data[1].messages.map((m) => [m.subject, m.flags])).toEqual([
      ["Message 1", ["\\Seen"]],
    ])
  })

  test("a second identical call changes nothing and is not an error", async () => {
    const { createClient } = fakeClient(folders())
    await trashEmails(createClient, { ids: [stable("m1")] })
    const again = await trashEmails(createClient, { ids: [stable("m1")] })
    expect(again).toEqual({
      content: [
        {
          type: "text",
          text: "Trashed 0 message(s). 1 message(s) already in Trash.",
        },
      ],
    })
  })

  test("without a Trash folder, says so and moves nothing", async () => {
    const data = folders().slice(0, 1)
    const { client, createClient } = fakeClient(data)
    const result = await trashEmails(createClient, { ids: [stable("m1")] })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(
      /^This account has no Trash mailbox\. Nothing was trashed\./,
    )
    expect(client.commands).toEqual([])
  })

  test("on Gmail, an archived message moves out of All Mail into Trash", async () => {
    const data: FakeFolder[] = [
      {
        path: "[Gmail]/All Mail",
        specialUse: "\\All",
        messages: [msg(7, "g1")],
      },
      { path: "[Gmail]/Trash", specialUse: "\\Trash", messages: [] },
    ]
    const { client, createClient } = fakeClient(data)
    const result = await trashEmails(createClient, { ids: [stable("g1")] })
    expect(result.content[0].text).toBe("Trashed 1 message(s).")
    expect(client.commands).toEqual(["MOVE [Gmail]/All Mail 7 [Gmail]/Trash"])
  })
})
