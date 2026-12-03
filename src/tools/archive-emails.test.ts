import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { ACCOUNT_WRITE, encodeMessageId } from "./imap.js"
import { archiveEmails, registerArchiveEmails } from "./archive-emails.js"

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
    uidValidity: 9,
    messages: [msg(1, "m1", ["\\Seen", "$label:todo"]), msg(2)],
  },
  { path: "Archive", specialUse: "\\Archive", messages: [] },
  { path: "Junk", specialUse: "\\Junk", messages: [msg(3, "m3")] },
  { path: "Projects", messages: [msg(4, "m4")] },
]

const stable = (emailId: string) => encodeMessageId({ kind: "stable", emailId })
const byUid = (path: string, uid: number, uidValidity = "9") =>
  encodeMessageId({ kind: "uid", path, uidValidity, uid })
const subjects = (f: FakeFolder | undefined) =>
  f?.messages.map((m) => m.subject)

describe("archive_emails", () => {
  test("registers as an account write named archive_emails", () => {
    const server = { registerTool: vi.fn() }
    registerArchiveEmails(
      fakeClient([]).createClient,
      server as unknown as McpServer,
    )
    expect(server.registerTool).toHaveBeenCalledWith(
      "archive_emails",
      expect.objectContaining({ annotations: ACCOUNT_WRITE }),
      expect.any(Function),
    )
  })

  test("moves messages out of the Inbox and Junk into Archive, keeping their flags", async () => {
    const data = folders()
    const { createClient } = fakeClient(data)
    const result = await archiveEmails(createClient, {
      ids: [stable("m1"), stable("m3")],
    })
    expect(result).toEqual({
      content: [{ type: "text", text: "Archived 2 message(s)." }],
    })
    expect(subjects(data[0])).toEqual(["Message 2"])
    expect(subjects(data[2])).toEqual([])
    expect(data[1].messages.map((m) => [m.subject, m.flags])).toEqual([
      ["Message 1", ["\\Seen", "$label:todo"]],
      ["Message 3", []],
    ])
  })

  test("a second identical call changes nothing and is not an error", async () => {
    const data = folders()
    const { createClient } = fakeClient(data)
    await archiveEmails(createClient, { ids: [stable("m1")] })
    const again = await archiveEmails(createClient, { ids: [stable("m1")] })
    expect(again).toEqual({
      content: [
        {
          type: "text",
          text: "Archived 0 message(s). 1 message(s) already out of the Inbox, Junk and Trash.",
        },
      ],
    })
    expect(subjects(data[1])).toEqual(["Message 1"])
  })

  test("leaves a message in another folder where it is", async () => {
    const data = folders()
    const { client, createClient } = fakeClient(data)
    const result = await archiveEmails(createClient, { ids: [stable("m4")] })
    expect(result.content[0].text).toBe(
      "Archived 0 message(s). 1 message(s) already out of the Inbox, Junk and Trash.",
    )
    expect(client.messageMove).not.toHaveBeenCalled()
  })

  test("a UID id from before the move is listed as not found, not an error", async () => {
    const data = folders()
    const { createClient } = fakeClient(data)
    const id = byUid("INBOX", 2)
    expect(
      (await archiveEmails(createClient, { ids: [id] })).content[0].text,
    ).toBe("Archived 1 message(s).")
    const again = await archiveEmails(createClient, { ids: [id] })
    expect(again.isError).toBeUndefined()
    expect(again.content[0].text).toBe(
      `Archived 0 message(s). Not updated (1): ${id} (not found). Re-run search_emails or get_thread for current ids.`,
    )
  })

  test("an id that is not a message id is refused", async () => {
    const { createClient } = fakeClient(folders())
    const result = await archiveEmails(createClient, { ids: ["nope"] })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe(
      "Archived 0 message(s). Not updated (1): nope (not a message id). Re-run search_emails or get_thread for current ids.",
    )
  })

  test("on Gmail, takes the message out of the Inbox into All Mail", async () => {
    const data: FakeFolder[] = [
      { path: "INBOX", messages: [msg(1, "g1")] },
      {
        path: "[Gmail]/All Mail",
        specialUse: "\\All",
        messages: [msg(7, "g1")],
      },
      { path: "Work", messages: [msg(2, "g1")] },
    ]
    const { client, createClient } = fakeClient(data, [
      "MOVE",
      "UIDPLUS",
      "X-GM-EXT-1",
    ])
    const result = await archiveEmails(createClient, { ids: [stable("g1")] })
    expect(result.content[0].text).toBe("Archived 1 message(s).")
    expect(client.commands).toEqual(["MOVE INBOX 1 [Gmail]/All Mail"])
  })

  test("without an Archive folder, says so and creates none", async () => {
    const data = folders().filter((f) => f.path !== "Archive")
    const { client, createClient } = fakeClient(data)
    const result = await archiveEmails(createClient, { ids: [stable("m1")] })
    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: "This account has no Archive mailbox. Nothing was archived. Create one in the mail client, or use move_emails with an existing folder.",
        },
      ],
      isError: true,
    })
    expect(client.commands).toEqual([])
    expect(data.map((f) => f.path)).toEqual(["INBOX", "Junk", "Projects"])
  })

  test("without MOVE, copies and expunges only those UIDs (UIDPLUS)", async () => {
    const data = folders()
    data[0].messages.push(msg(5, undefined, ["\\Deleted"]))
    const { client, createClient } = fakeClient(data, ["UIDPLUS", "OBJECTID"])
    const result = await archiveEmails(createClient, { ids: [stable("m1")] })
    expect(result.content[0].text).toBe("Archived 1 message(s).")
    expect(client.commands).toEqual([
      "COPY INBOX 1 Archive",
      "UID EXPUNGE INBOX",
    ])
    // The other \Deleted message is still there
    expect(subjects(data[0])).toEqual(["Message 2", "Message 5"])
    expect(subjects(data[1])).toEqual(["Message 1"])
  })

  test("without MOVE and UIDPLUS, leaves a folder with other deleted messages alone", async () => {
    const data = folders()
    data[0].messages.push(msg(5, undefined, ["\\Deleted"]))
    const { client, createClient } = fakeClient(data, ["OBJECTID"])
    const result = await archiveEmails(createClient, { ids: [stable("m1")] })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain(
      "(the server cannot move without expunging the other deleted messages in INBOX)",
    )
    expect(client.commands).toEqual([])
    expect(subjects(data[0])).toEqual(["Message 1", "Message 2", "Message 5"])
  })

  test("a folder that refuses the move names its ids, and the rest still move", async () => {
    const data = folders()
    data[2].refuseWrites = true
    const { createClient } = fakeClient(data)
    const result = await archiveEmails(createClient, {
      ids: [stable("m1"), stable("m3")],
    })
    expect(result.isError).toBeUndefined()
    expect(result.content[0].text).toBe(
      `Archived 1 message(s). Not updated (1): ${stable("m3")} (the server refused the move out of Junk).`,
    )
  })
})
