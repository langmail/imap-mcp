import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"

import { createDraft } from "./create-draft.js"
import { deleteDraft, registerDeleteDraft } from "./delete-draft.js"
import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { getDraft } from "./get-draft.js"
import { ACCOUNT_DESTRUCTIVE_IDEMPOTENT, encodeMessageId } from "./imap.js"

const APP_DRAFT = [
  "From: dana@example.com",
  "To: nadia@example.org",
  "Bcc: archive@example.org",
  "Subject: Lunch",
  "Content-Type: text/plain",
  "",
  "Friday?",
].join("\r\n")

const RECEIVED = [
  "From: nadia@example.org",
  "To: dana@example.com",
  "Subject: Hello",
  "Content-Type: text/plain",
  "",
  "Hi",
].join("\r\n")

const folders = (): FakeFolder[] => [
  {
    path: "INBOX",
    uidValidity: 3,
    messages: [
      {
        uid: 9,
        emailId: "M9",
        date: "2026-10-06T12:00:00Z",
        subject: "Hello",
        from: "nadia@example.org",
        source: RECEIVED,
      },
    ],
  },
  {
    path: "Drafts",
    flags: ["\\Drafts"],
    uidValidity: 7,
    messages: [
      {
        uid: 5,
        date: "2026-10-07T12:00:00Z",
        subject: "Lunch",
        from: "dana@example.com",
        flags: ["\\Draft"],
        source: APP_DRAFT,
      },
    ],
  },
]

const draftsUid = (uid: number) =>
  encodeMessageId({ kind: "uid", path: "Drafts", uidValidity: "7", uid })

describe("delete_draft", () => {
  test("registers as an account-destructive tool named delete_draft", () => {
    const server = { registerTool: vi.fn() }
    registerDeleteDraft(fakeClient([]).imap, server as unknown as McpServer)
    expect(server.registerTool).toHaveBeenCalledWith(
      "delete_draft",
      expect.objectContaining({
        title: "Delete draft",
        annotations: ACCOUNT_DESTRUCTIVE_IDEMPOTENT,
      }),
      expect.any(Function),
    )
  })

  test("deletes what create_draft staged for good; get_draft then finds nothing", async () => {
    const data = folders()
    const { client, imap } = fakeClient(data)
    const staged = await createDraft(imap, {
      to: ["nadia@example.org"],
      cc: ["carl@example.org"],
      subject: "Plans",
      text: "See you Friday",
    })
    const draftId = /draftId: (.*)/.exec(staged.content[0].text)![1]
    client.commands.length = 0

    const result = await deleteDraft(imap, draftId)
    expect(result.isError).toBeUndefined()
    expect(result.content[0].text).toBe(
      `Deleted draft ${draftId} ("Plans", to nadia@example.org; cc carl@example.org). The deleted version cannot be recovered.`,
    )
    expect(client.commands).toEqual(["UID EXPUNGE Drafts"])
    // Gone, not moved to Trash; the other draft stays.
    expect(data[1].messages.map((m) => m.uid)).toEqual([5])
    const after = await getDraft(imap, draftId)
    expect(after.content[0].text).toBe(
      `Draft not found: ${draftId}. Find it with list_drafts.`,
    )
  })

  test("deletes a mail app's draft by the id list_drafts gave it, Bcc labelled", async () => {
    const data = folders()
    const result = await deleteDraft(fakeClient(data).imap, draftsUid(5))
    expect(result.content[0].text).toBe(
      `Deleted draft ${draftsUid(5)} ("Lunch", to nadia@example.org; bcc archive@example.org). The deleted version cannot be recovered.`,
    )
    expect(data[1].messages).toEqual([])
  })

  test("refuses received mail by its message id and changes nothing", async () => {
    const data = folders()
    const { client, imap } = fakeClient(data)
    for (const id of [
      "e.M9",
      encodeMessageId({ kind: "uid", path: "INBOX", uidValidity: "3", uid: 9 }),
    ]) {
      const result = await deleteDraft(imap, id)
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toBe(
        `${id} is not a draft — it has already been sent or received, and only unsent drafts can be deleted. Nothing was deleted. Read it with get_email, passing id ${id}.`,
      )
    }
    expect(client.commands).toEqual([])
    expect(data[0].messages).toHaveLength(1)
  })

  test("refuses a message in Drafts without \\Draft, also by its draft id", async () => {
    const data = folders()
    data[1].messages[0].flags = ["$draftid:sent-1"]
    data[1].messages[0].emailId = "M5"
    const { client, imap } = fakeClient(data)
    for (const id of ["sent-1", draftsUid(5)]) {
      const result = await deleteDraft(imap, id)
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain(
        `${id} is not a draft — it has already been sent or received`,
      )
      expect(result.content[0].text).toContain("passing id e.M5.")
    }
    expect(client.commands).toEqual([])
    expect(data[1].messages).toHaveLength(1)
  })

  test("refuses a draft send_draft is sending, or lost track of", async () => {
    const data = folders()
    data[1].messages[0].flags = ["\\Draft", "$sending"]
    const { client, imap } = fakeClient(data)
    const result = await deleteDraft(imap, draftsUid(5))
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("Nothing was deleted.")
    expect(client.commands).toEqual([])
    expect(data[1].messages).toHaveLength(1)
  })

  test("an unknown id is not found", async () => {
    for (const id of [
      "no-such-draft",
      "bad id!",
      encodeMessageId({
        kind: "uid",
        path: "Drafts",
        uidValidity: "6",
        uid: 5,
      }),
    ]) {
      const result = await deleteDraft(fakeClient(folders()).imap, id)
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toBe(
        `Draft not found: ${id}. Nothing was deleted. Find it with list_drafts.`,
      )
    }
  })

  test("says nothing was deleted when the server refuses", async () => {
    const data = folders()
    data[1].refuseWrites = true
    const result = await deleteDraft(fakeClient(data).imap, draftsUid(5))
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe(
      `The server refused to delete ${draftsUid(5)}. Nothing was deleted.`,
    )
    expect(data[1].messages).toHaveLength(1)
  })

  test("without UIDPLUS, leaves Drafts alone while it holds other deleted messages", async () => {
    const data = folders()
    data[1].messages.push({
      uid: 6,
      date: "2026-10-08T12:00:00Z",
      subject: "Old",
      from: "dana@example.com",
      flags: ["\\Deleted"],
      source: APP_DRAFT,
    })
    const { client, imap } = fakeClient(data, ["MOVE"])
    const result = await deleteDraft(imap, draftsUid(5))
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("Nothing was deleted.")
    expect(client.commands).toEqual([])
    expect(data[1].messages).toHaveLength(2)

    data[1].messages.pop()
    const ok = await deleteDraft(imap, draftsUid(5))
    expect(ok.isError).toBeUndefined()
    expect(client.commands).toEqual(["EXPUNGE Drafts"])
    expect(data[1].messages).toEqual([])
  })
})
