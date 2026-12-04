import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { ACCOUNT_WRITE, encodeMessageId } from "./imap.js"
import { markEmails, registerMarkEmails } from "./mark-emails.js"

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
    permanentFlags: ["\\Seen", "\\Flagged", "\\*"],
    messages: [msg(1, "m1"), msg(2, "m2", ["\\Seen", "\\Flagged"])],
  },
  { path: "Archive", specialUse: "\\Archive", messages: [] },
]

const stable = (emailId: string) => encodeMessageId({ kind: "stable", emailId })

describe("mark_emails", () => {
  test("registers as an account write named mark_emails", () => {
    const server = { registerTool: vi.fn() }
    registerMarkEmails(
      fakeClient([]).createClient,
      server as unknown as McpServer,
    )
    expect(server.registerTool).toHaveBeenCalledWith(
      "mark_emails",
      expect.objectContaining({ annotations: ACCOUNT_WRITE }),
      expect.any(Function),
    )
  })

  test("sets read and to-do, leaves starred alone, and moves nothing", async () => {
    const data = folders()
    const { client, createClient } = fakeClient(data)
    const result = await markEmails(createClient, {
      ids: [stable("m1")],
      read: true,
      todo: true,
    })
    expect(result).toEqual({
      content: [{ type: "text", text: "Marked 1 message(s) as read, to-do." }],
    })
    expect(data[0].messages[0].flags).toEqual(["\\Seen", "$label:todo"])
    expect(client.messageMove).not.toHaveBeenCalled()
  })

  test("clears flags, and counts a message already so as unchanged", async () => {
    const data = folders()
    const { client, createClient } = fakeClient(data)
    const result = await markEmails(createClient, {
      ids: [stable("m1"), stable("m2")],
      read: false,
      starred: false,
    })
    expect(result.content[0].text).toBe(
      "Marked 1 message(s) as unread, unstarred. 1 message(s) already unread, unstarred.",
    )
    expect(data[0].messages[1].flags).toEqual([])
    expect(client.commands).toEqual([
      "STORE INBOX 2 -\\Seen",
      "STORE INBOX 2 -\\Flagged",
    ])
  })

  test("a second identical call changes nothing and is not an error", async () => {
    const { client, createClient } = fakeClient(folders())
    await markEmails(createClient, { ids: [stable("m1")], starred: true })
    client.commands.length = 0
    const again = await markEmails(createClient, {
      ids: [stable("m1")],
      starred: true,
    })
    expect(again).toEqual({
      content: [
        {
          type: "text",
          text: "Marked 0 message(s) as starred. 1 message(s) already starred.",
        },
      ],
    })
    expect(client.commands).toEqual([])
  })

  test("names the ids whose to-do the server cannot keep", async () => {
    const data = folders()
    data[0].permanentFlags = ["\\Seen", "\\Flagged"]
    const { createClient } = fakeClient(data)
    const result = await markEmails(createClient, {
      ids: [stable("m1")],
      todo: true,
    })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe(
      `Marked 0 message(s) as to-do. Not updated (1): ${stable("m1")} (the server does not keep the to-do keyword in INBOX).`,
    )
    expect(data[0].messages[0].flags).toBeUndefined()
  })

  test("without a flag, changes nothing", async () => {
    const { client, createClient } = fakeClient(folders())
    const result = await markEmails(createClient, { ids: [stable("m1")] })
    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: "No flag given, so nothing was changed. Pass at least one of read, todo or starred.",
        },
      ],
      isError: true,
    })
    expect(client.connect).not.toHaveBeenCalled()
  })

  test("a refused STORE is reported, not counted as marked", async () => {
    const data = folders()
    data[0].refuseWrites = true
    const { createClient } = fakeClient(data)
    const result = await markEmails(createClient, {
      ids: [stable("m1")],
      read: true,
    })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe(
      `Marked 0 message(s) as read. Not updated (1): ${stable("m1")} (the server refused to set \\Seen in INBOX).`,
    )
  })

  test("marks a message in several folders once", async () => {
    const data = folders()
    data[1].messages.push(msg(5, "m1"))
    const { createClient } = fakeClient(data)
    const result = await markEmails(createClient, {
      ids: [stable("m1")],
      starred: true,
    })
    expect(result.content[0].text).toBe("Marked 1 message(s) as starred.")
    expect(data[0].messages[0].flags).toEqual(["\\Flagged"])
    expect(data[1].messages[0].flags).toEqual(["\\Flagged"])
  })
})
