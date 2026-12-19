// The draft tools on a server that refuses keywords with a colon and never
// matches a keyword search, as iCloud does: drafts are named by their UID.

import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"

import { createDraft } from "./create-draft.js"
import { deleteDraft } from "./delete-draft.js"
import { draftMessageId } from "./drafts.js"
import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { getDraft } from "./get-draft.js"
import { listDrafts } from "./list-drafts.js"
import { registerSendDraft, type Smtp } from "./send-draft.js"
import { updateDraft } from "./update-draft.js"

type Result = { content: { type: string; text: string }[]; isError?: boolean }

const text = (r: Result) => r.content[0].text
const idIn = (r: Result) => /^draftId: (\S+)$/m.exec(text(r))?.[1] ?? ""

const APP_DRAFT = [
  "From: jane@example.com",
  "To: omar@example.org",
  "Subject: Lunch",
  "Content-Type: text/plain",
  "",
  "Thursday?",
].join("\r\n")

function setup(capabilities?: string[]) {
  const drafts: FakeFolder = {
    path: "Drafts",
    flags: ["\\Drafts"],
    refusesColonKeywords: true,
    messages: [],
  }
  const sent: FakeFolder = {
    path: "Sent",
    flags: ["\\Sent"],
    specialUse: "\\Sent",
    refusesColonKeywords: true,
    messages: [],
  }
  const fake = fakeClient(
    [{ path: "INBOX", messages: [] }, drafts, sent],
    capabilities,
  )
  const sendMail = vi.fn<Smtp["sendMail"]>(async () => ({ rejected: [] }))
  let send: ((args: { draftId: string }) => Promise<Result>) | undefined
  const server = {
    registerTool: vi.fn((_: string, __: unknown, h: typeof send) => {
      send = h
    }),
  } as unknown as McpServer
  registerSendDraft(
    fake.imap,
    { verify: async () => true, sendMail },
    server,
    [0],
  )
  return { ...fake, drafts, sent, sendMail, send: send! }
}

const create = (t: ReturnType<typeof setup>) =>
  createDraft(t.imap, {
    from: "jane@example.com",
    to: ["omar@example.org"],
    subject: "Proposal",
    text: "Here it is.",
  })

describe("on a server that refuses keywords with a colon", () => {
  test("create, get, list, update and delete work on the id each returned", async () => {
    const t = setup()
    const created = await create(t)
    expect(created.isError).toBeUndefined()
    const draftId = idIn(created)
    expect(draftId).toMatch(/^u\./)
    expect(t.drafts.messages).toHaveLength(1)
    expect(t.drafts.messages[0].flags).toEqual(["\\Draft", "\\Seen"])

    expect(text(await getDraft(t.imap, draftId))).toContain("subject: Proposal")
    expect(text(await listDrafts(t.imap, { limit: 20 }))).toContain(draftId)

    const updated = await updateDraft(t.imap, { draftId, subject: "Offer" })
    expect(updated.isError).toBeUndefined()
    const newId = idIn(updated)
    expect(newId).toMatch(/^u\./)
    expect(newId).not.toBe(draftId)
    expect(t.drafts.messages).toHaveLength(1)
    expect(text(await getDraft(t.imap, newId))).toContain("subject: Offer")

    expect((await deleteDraft(t.imap, newId)).isError).toBeUndefined()
    expect(t.drafts.messages).toHaveLength(0)
  })

  test("names the draft by its UID when the server reports none for the append", async () => {
    const t = setup(["MOVE", "OBJECTID"])
    const append = t.client.append.getMockImplementation()!
    t.client.append.mockImplementation(async (...args) => {
      const { destination } = await append(...args)
      // As imapflow without UIDPLUS when its own lookup finds nothing.
      return { destination } as never
    })
    const created = await create(t)
    expect(idIn(created)).toMatch(/^u\./)
    const updated = await updateDraft(t.imap, {
      draftId: idIn(created),
      subject: "Offer",
    })
    expect(text(await getDraft(t.imap, idIn(updated)))).toContain(
      "subject: Offer",
    )
  })

  test("does not append again when the connection is lost", async () => {
    const t = setup()
    t.client.append.mockRejectedValueOnce(new Error("Connection closed"))
    const created = await create(t)
    expect(created.isError).toBe(true)
    expect(text(created)).toContain("Connection closed")
    expect(t.client.append).toHaveBeenCalledOnce()
    expect(t.drafts.messages).toHaveLength(0)
  })

  test("send_draft delivers once, files the message in Sent and refuses a repeat", async () => {
    const t = setup()
    const draftId = idIn(await create(t))
    const result = await t.send({ draftId })
    expect(result.isError).toBeUndefined()
    expect(text(result)).toContain("The message is in Sent.")
    expect(t.sent.messages).toHaveLength(1)
    expect(t.drafts.messages).toHaveLength(0)

    const again = await t.send({ draftId })
    expect(again.isError).toBe(true)
    expect(text(again)).toContain("already been sent")
    expect(t.sendMail).toHaveBeenCalledOnce()
  })

  test("send_draft files a mail-app draft without a Message-ID in Sent", async () => {
    const t = setup()
    t.drafts.messages.push({
      uid: 3,
      date: "2026-10-05T12:00:00Z",
      subject: "Lunch",
      from: "jane@example.com",
      flags: ["\\Draft"],
      source: APP_DRAFT,
    })
    const draftId = draftMessageId({ path: "Drafts", uidValidity: 1n }, 3)
    const result = await t.send({ draftId })
    expect(result.isError).toBeUndefined()
    expect(text(result)).toContain("The message is in Sent.")
    expect(t.sent.messages).toHaveLength(1)
    expect(t.sent.messages[0].flags).toEqual(["\\Seen"])
    expect(t.drafts.messages).toHaveLength(0)
    expect((await t.send({ draftId })).isError).toBe(true)
    expect(t.sendMail).toHaveBeenCalledOnce()
  })

  test("send_draft leaves the draft locked when the SMTP answer is lost", async () => {
    const t = setup()
    const draftId = idIn(await create(t))
    t.sendMail.mockRejectedValueOnce(new Error("Connection closed"))
    const lost = await t.send({ draftId })
    expect(text(lost)).toContain("may already have gone out")
    expect(t.drafts.messages[0].flags).toContain("$sending")
  })

  test("send_draft unlocks the draft when the SMTP server refuses it", async () => {
    const t = setup()
    const draftId = idIn(await create(t))
    t.sendMail.mockRejectedValueOnce(
      Object.assign(new Error("Mailbox unavailable"), { responseCode: 550 }),
    )
    const refused = await t.send({ draftId })
    expect(text(refused)).toContain("it is still a draft")
    expect(t.drafts.messages[0].flags).not.toContain("$sending")
    expect((await t.send({ draftId })).isError).toBeUndefined()
    expect(t.sent.messages).toHaveLength(1)
  })
})
