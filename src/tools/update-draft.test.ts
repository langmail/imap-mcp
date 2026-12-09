import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { simpleParser } from "mailparser"
import type { McpServer } from "@modelcontextprotocol/server"

import type { Links } from "../links.js"
import { createDraft } from "./create-draft.js"
import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { getDraft } from "./get-draft.js"
import { ACCOUNT_DESTRUCTIVE, encodeMessageId } from "./imap.js"
import {
  registerUpdateDraft,
  updateDraft,
  updateDraftShape,
} from "./update-draft.js"

const ORIGINAL = [
  "From: Nadia Bram <nadia@example.org>",
  "To: jane@example.com",
  "Subject: Team dinner",
  "Date: Mon, 05 Oct 2026 12:00:00 +0000",
  "Message-ID: <dinner@example.org>",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="b"',
  "",
  "--b",
  'Content-Type: text/plain; charset="utf-8"',
  "",
  "Shall we meet on Thursday?",
  "--b",
  'Content-Type: application/pdf; name="menu.pdf"',
  'Content-Disposition: attachment; filename="menu.pdf"',
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("%PDF-1.4 menu").toString("base64"),
  "--b--",
  "",
].join("\r\n")

const APP_DRAFT = [
  "From: jane@example.com",
  "To: nadia@example.org",
  "Subject: Lunch",
  "Content-Type: text/plain",
  "",
  "Thursday?",
].join("\r\n")

const FORWARDED_ORIGINAL = [
  "From: Nadia Bram <nadia@example.org>",
  "To: jane@example.com",
  "Subject: Fwd: Venue",
  "Date: Mon, 05 Oct 2026 12:00:00 +0000",
  "Message-ID: <venue@example.org>",
  "Content-Type: text/plain",
  "",
  "---------- Forwarded message ---------",
  "From: Bo <bo@example.org>",
  "",
  "The venue is booked.",
].join("\r\n")

const APP_FORWARD = [
  "From: jane@example.com",
  "To: omar@example.org",
  "Subject: Fwd: inner",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="m"',
  "",
  "--m",
  "Content-Type: text/plain",
  "",
  "note",
  "--m",
  "Content-Type: message/rfc822",
  'Content-Disposition: attachment; filename="orig.eml"',
  "",
  "From: carl@example.net",
  "Subject: inner",
  "",
  "inner body",
  "--m--",
  "",
].join("\r\n")

const APP_INLINE_IMAGE = [
  "From: jane@example.com",
  "To: omar@example.org",
  "Subject: Photo",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="m"',
  "",
  "--m",
  "Content-Type: text/html",
  "",
  '<p>Look:</p><img src="cid:img1@example.com">',
  "--m",
  "Content-Type: image/png",
  "Content-Disposition: inline; filename=p.png",
  "Content-ID: <img1@example.com>",
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("PNGDATA").toString("base64"),
  "--m--",
  "",
].join("\r\n")

const ORIGINAL_ID = encodeMessageId({ kind: "stable", emailId: "m1" })

function setup() {
  const inbox: FakeFolder = {
    path: "INBOX",
    uidValidity: 3,
    messages: [
      {
        uid: 1,
        emailId: "m1",
        messageId: "<dinner@example.org>",
        date: "2026-10-05T12:00:00Z",
        subject: "Team dinner",
        from: "nadia@example.org",
        source: ORIGINAL,
      },
    ],
  }
  const drafts: FakeFolder = {
    path: "Drafts",
    flags: ["\\Drafts"],
    uidValidity: 7,
    messages: [],
  }
  const fake = fakeClient([inbox, drafts])
  const stage = async (args: Parameters<typeof createDraft>[1]) => {
    const result = await createDraft(fake.imap, args)
    expect(result.isError).toBeUndefined()
    return /draftId: (.*)/.exec(result.content[0].text)![1]
  }
  const only = async () => {
    expect(drafts.messages).toHaveLength(1)
    return simpleParser(Buffer.from(drafts.messages[0].source ?? ""))
  }
  return { ...fake, inbox, drafts, stage, only }
}

const draftsUid = (uid: number) =>
  encodeMessageId({ kind: "uid", path: "Drafts", uidValidity: "7", uid })

const b64 = (s: string) => Buffer.from(s).toString("base64")

beforeEach(() => {
  vi.stubEnv("IMAP_USERNAME", "jane@example.com")
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe("update_draft", () => {
  test("registers as an account-destructive tool named update_draft", () => {
    const server = { registerTool: vi.fn() }
    registerUpdateDraft(fakeClient([]).imap, server as unknown as McpServer)
    expect(server.registerTool).toHaveBeenCalledWith(
      "update_draft",
      expect.objectContaining({
        title: "Update draft",
        annotations: ACCOUNT_DESTRUCTIVE,
      }),
      expect.any(Function),
    )
    expect(Object.keys(updateDraftShape).sort()).toEqual(
      [
        "attachments",
        "bcc",
        "cc",
        "draftId",
        "html",
        "quoteOriginal",
        "subject",
        "text",
        "to",
      ].sort(),
    )
    expect(JSON.stringify(updateDraftShape.attachments)).toContain("blobId")
  })

  test("changes the field given, keeps the rest, and leaves one copy under the same draftId", async () => {
    const t = setup()
    const draftId = await t.stage({
      to: ["nadia@example.org"],
      cc: ["omar@example.org"],
      bcc: ["archive@example.org"],
      subject: "Dinner",
      text: "See you Thursday",
    })
    t.client.commands.length = 0

    const result = await updateDraft(t.imap, {
      draftId,
      text: "See you Friday",
    })
    expect(result.isError).toBeUndefined()
    expect(result.content[0].text).toMatch(
      new RegExp(
        `^Draft updated and still unsent — the draftId is unchanged\\.\\ndraftId: ${draftId}\\nfrom: jane@example.com\\nto: nadia@example.org\\ncc: omar@example.org\\nbcc: archive@example.org\\nsubject: Dinner\\nbody \\(text\\): See you Friday$`,
      ),
    )
    // The new version first, and the old one expunged only after it.
    expect(t.client.commands).toEqual([
      expect.stringMatching(/^APPEND Drafts \(\\Draft \\Seen \$draftid:/),
      "UID EXPUNGE Drafts",
    ])
    const mail = await t.only()
    expect(mail.text?.trim()).toBe("See you Friday")
    expect(mail.subject).toBe("Dinner")

    const read = await getDraft(t.imap, draftId)
    expect(read.content[0].text).toContain("body (text): See you Friday")
  })

  test("replaces recipients given, clears one given as an empty list", async () => {
    const t = setup()
    const draftId = await t.stage({
      to: ["nadia@example.org"],
      cc: ["omar@example.org"],
      bcc: ["archive@example.org"],
      subject: "Dinner",
      text: "Hi",
    })
    const result = await updateDraft(t.imap, {
      draftId,
      to: ["Lee Park <lee@example.net>"],
      cc: [],
    })
    expect(result.isError).toBeUndefined()
    const text = result.content[0].text
    expect(text).toContain("to: Lee Park <lee@example.net>")
    expect(text).not.toMatch(/^cc:/m)
    expect(text).toContain("bcc: archive@example.org")
    const mail = await t.only()
    expect(mail.cc).toBeUndefined()
  })

  test("keeps the draftId across several edits", async () => {
    const t = setup()
    const draftId = await t.stage({
      to: ["nadia@example.org"],
      subject: "Dinner",
      text: "Hi",
    })
    for (const subject of ["Dinner?", "Dinner Friday", "Dinner Friday 7pm"]) {
      const result = await updateDraft(t.imap, { draftId, subject })
      expect(result.content[0].text).toContain(`draftId: ${draftId}`)
    }
    expect((await t.only()).subject).toBe("Dinner Friday 7pm")
    const read = await getDraft(t.imap, draftId)
    expect(read.content[0].text).toContain("subject: Dinner Friday 7pm")
  })

  test("on a reply, puts the new text above the quote, which stays", async () => {
    const t = setup()
    const draftId = await t.stage({
      inReplyTo: ORIGINAL_ID,
      text: "Thursday works.",
    })
    await updateDraft(t.imap, { draftId, text: "Make it Friday." })
    const mail = await t.only()
    expect(mail.text).toMatch(
      /^Make it Friday\.\n\nOn Mon, 5 Oct 2026 at 12:00 UTC, Nadia Bram <nadia@example.org> wrote:\n\n> Shall we meet on Thursday\?\s*$/,
    )
    expect(mail.inReplyTo).toBe("<dinner@example.org>")

    // Again: the quote is not doubled.
    await updateDraft(t.imap, { draftId, text: "Saturday then." })
    const again = await t.only()
    expect(again.text?.match(/wrote:/g)).toHaveLength(1)
    expect(again.text).toMatch(/^Saturday then\.\n\nOn /)
  })

  test("on a reply with both parts, keeps the quote in each", async () => {
    const t = setup()
    const draftId = await t.stage({
      inReplyTo: ORIGINAL_ID,
      text: "Thursday works.",
      html: "<p>Thursday works.</p>",
    })
    const refused = await updateDraft(t.imap, { draftId, text: "Friday." })
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toContain("Pass both `text` and `html`")

    await updateDraft(t.imap, {
      draftId,
      text: "Friday.",
      html: "<p>Friday.</p>",
    })
    const mail = await t.only()
    expect(mail.text).toMatch(/^Friday\.\n\nOn .* wrote:\n\n> Shall we/)
    expect(mail.html).toMatch(
      /^<p>Friday\.<\/p>\n<div>On .* wrote:<\/div>\n<blockquote type="cite">/,
    )
    expect((mail.html as string).match(/<blockquote/g)).toHaveLength(1)
  })

  test("quoteOriginal: false drops the quote, true brings it back", async () => {
    const t = setup()
    const draftId = await t.stage({ inReplyTo: ORIGINAL_ID, text: "Yes." })
    await updateDraft(t.imap, { draftId, text: "No.", quoteOriginal: false })
    expect((await t.only()).text?.trim()).toBe("No.")

    await updateDraft(t.imap, { draftId, text: "Maybe.", quoteOriginal: true })
    expect((await t.only()).text).toMatch(
      /^Maybe\.\n\nOn .* wrote:\n\n> Shall we meet on Thursday\?/,
    )
  })

  test("leaves the quote off when the edit adds someone the original was not addressed to", async () => {
    const t = setup()
    const draftId = await t.stage({ inReplyTo: ORIGINAL_ID, text: "Yes." })
    const result = await updateDraft(t.imap, {
      draftId,
      to: ["nadia@example.org", "outsider@example.net"],
      text: "Yes, and I asked Sam.",
    })
    expect(result.content[0].text).toContain(
      "The original was not quoted: outsider@example.net was not on it",
    )
    expect((await t.only()).text?.trim()).toBe("Yes, and I asked Sam.")
  })

  test("on a forward, replaces the note and keeps the forwarded message and its files", async () => {
    const t = setup()
    const draftId = await t.stage({
      forwardOf: ORIGINAL_ID,
      to: ["omar@example.org"],
      text: "FYI",
    })
    const refused = await updateDraft(t.imap, {
      draftId,
      text: "x",
      quoteOriginal: true,
    })
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toContain("is a forward")

    const result = await updateDraft(t.imap, {
      draftId,
      text: "Dinner is on Friday now.",
    })
    expect(result.isError).toBeUndefined()
    const mail = await t.only()
    expect(mail.text).toMatch(
      /^Dinner is on Friday now\.\n\n---------- Forwarded message ---------\nFrom: Nadia Bram/,
    )
    expect(mail.text).not.toContain("FYI")
    expect(mail.html).toMatch(
      /^<p>Dinner is on Friday now\.<\/p>\n<br><div>---------- Forwarded message ---------<br>From: Nadia Bram/,
    )
    expect(mail.html).toContain("Shall we meet on Thursday?")
    expect(mail.html).not.toContain("FYI")
    expect(mail.attachments.map((a) => a.filename)).toEqual(["menu.pdf"])
  })

  test("edits a draft from a mail app and gives it a draftId", async () => {
    const t = setup()
    t.drafts.messages.push({
      uid: 5,
      date: "2026-10-07T12:00:00Z",
      subject: "Lunch",
      from: "jane@example.com",
      flags: ["\\Draft"],
      source: APP_DRAFT,
    })
    const result = await updateDraft(t.imap, {
      draftId: draftsUid(5),
      text: "Friday?",
    })
    const draftId = /draftId: (.*)/.exec(result.content[0].text)![1]
    expect(draftId).toMatch(/^[0-9a-f-]{36}$/)
    expect(result.content[0].text).toMatch(
      new RegExp(
        `^Draft updated and still unsent\\. Its draftId is ${draftId}; use that from now on\\.`,
      ),
    )
    expect(t.drafts.messages).toHaveLength(1)
    expect(t.drafts.messages[0].flags).toContain(`$draftid:${draftId}`)
    const read = await getDraft(t.imap, draftId)
    expect(read.content[0].text).toContain("body (text): Friday?")
    expect(read.content[0].text).toContain("subject: Lunch")
  })

  test("keeps files when attachments is left out, replaces them when given", async () => {
    const t = setup()
    const draftId = await t.stage({
      to: ["nadia@example.org"],
      subject: "Menu",
      text: "Attached.",
      attachments: [{ filename: "a.txt", content: b64("first") }],
    })
    await updateDraft(t.imap, { draftId, subject: "The menu" })
    let mail = await t.only()
    expect(
      mail.attachments.map((a) => [a.filename, a.content.toString()]),
    ).toEqual([["a.txt", "first"]])

    await updateDraft(t.imap, {
      draftId,
      attachments: [{ filename: "b.txt", content: b64("second") }],
    })
    mail = await t.only()
    expect(
      mail.attachments.map((a) => [a.filename, a.content.toString()]),
    ).toEqual([["b.txt", "second"]])

    await updateDraft(t.imap, { draftId, attachments: [] })
    mail = await t.only()
    expect(mail.attachments).toEqual([])
  })

  test("attaches an uploaded file by its blobId", async () => {
    const t = setup()
    const draftId = await t.stage({
      to: ["nadia@example.org"],
      subject: "Menu",
      text: "Attached.",
    })
    const scan = Buffer.from([0, 1, 2, 250, 255])
    const links = {
      uploaded: vi.fn(async () => scan),
    } as unknown as Links
    const result = await updateDraft(
      t.imap,
      {
        draftId,
        attachments: [{ blobId: "up.scan", filename: "menu.pdf" }],
      },
      links,
    )
    expect(result.isError).toBeUndefined()
    const mail = await t.only()
    expect(mail.attachments.map((a) => a.filename)).toEqual(["menu.pdf"])
    expect(mail.attachments[0].content.equals(scan)).toBe(true)
  })

  test("a reply to a forwarded message stays a reply", async () => {
    const t = setup()
    t.inbox.messages.push({
      uid: 2,
      emailId: "m2",
      messageId: "<venue@example.org>",
      date: "2026-10-05T12:00:00Z",
      subject: "Fwd: Venue",
      from: "nadia@example.org",
      source: FORWARDED_ORIGINAL,
    })
    const draftId = await t.stage({
      inReplyTo: encodeMessageId({ kind: "stable", emailId: "m2" }),
      text: "Thanks.",
    })
    await updateDraft(t.imap, { draftId, text: "Thanks, see you there." })
    expect((await t.only()).text).toMatch(
      /^Thanks, see you there\.\n\nOn .* wrote:\n\n> ---------- Forwarded message ---------\n> From: Bo/,
    )
    const dropped = await updateDraft(t.imap, {
      draftId,
      text: "Thanks.",
      quoteOriginal: false,
    })
    expect(dropped.isError).toBeUndefined()
  })

  test("refuses a mail app's draft that carries an email as an attachment, unless all of it is replaced", async () => {
    const t = setup()
    t.drafts.messages.push({
      uid: 5,
      date: "2026-10-07T12:00:00Z",
      subject: "Fwd: inner",
      from: "jane@example.com",
      flags: ["\\Draft"],
      source: APP_FORWARD,
      bodyStructure: {
        type: "multipart/mixed",
        childNodes: [
          { type: "text/plain", part: "1" },
          { type: "message/rfc822", part: "2", disposition: "attachment" },
        ],
      },
    })
    const refused = await updateDraft(t.imap, {
      draftId: draftsUid(5),
      subject: "Fwd: inner (2)",
    })
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toContain(
      "carries an email as an attachment",
    )
    expect(t.drafts.messages[0].uid).toBe(5)

    const replaced = await updateDraft(t.imap, {
      draftId: draftsUid(5),
      text: "No attachment after all.",
      attachments: [],
    })
    expect(replaced.isError).toBeUndefined()
    expect((await t.only()).text?.trim()).toBe("No attachment after all.")
  })

  test("keeps an image the HTML shows by cid, also outside multipart/related", async () => {
    const t = setup()
    t.drafts.messages.push({
      uid: 5,
      date: "2026-10-07T12:00:00Z",
      subject: "Photo",
      from: "jane@example.com",
      flags: ["\\Draft"],
      source: APP_INLINE_IMAGE,
      bodyStructure: { type: "text/html", part: "1" },
    })
    await updateDraft(t.imap, { draftId: draftsUid(5), subject: "Our photo" })
    const mail = await simpleParser(
      Buffer.from(t.drafts.messages[0].source ?? ""),
      { keepCidLinks: true },
    )
    expect(mail.html).toContain('src="cid:img1@example.com"')
    expect(mail.attachments.map((a) => a.cid)).toEqual(["img1@example.com"])
  })

  test("refuses an edit that changes nothing, or quoteOriginal alone", async () => {
    const t = setup()
    const draftId = await t.stage({ to: ["nadia@example.org"], text: "Hi" })
    t.client.commands.length = 0
    const none = await updateDraft(t.imap, { draftId })
    expect(none.isError).toBe(true)
    expect(none.content[0].text).toContain("No changes were given")
    const quote = await updateDraft(t.imap, { draftId, quoteOriginal: false })
    expect(quote.isError).toBe(true)
    expect(quote.content[0].text).toMatch(/^`quoteOriginal` only applies/)
    expect(t.client.commands).toEqual([])
  })

  test("refuses unknown ids, received mail and a draft being sent", async () => {
    const t = setup()
    const missing = await updateDraft(t.imap, {
      draftId: "no-such-draft",
      subject: "x",
    })
    expect(missing.content[0].text).toBe(
      "Draft not found: no-such-draft. Nothing was changed. Find it with list_drafts.",
    )

    const received = await updateDraft(t.imap, {
      draftId: ORIGINAL_ID,
      subject: "x",
    })
    expect(received.isError).toBe(true)
    expect(received.content[0].text).toBe(
      `${ORIGINAL_ID} is not a draft — it has already been sent or received, and cannot be edited. Read it with get_email, passing id ${ORIGINAL_ID}.`,
    )

    const draftId = await t.stage({ to: ["nadia@example.org"], text: "Hi" })
    t.drafts.messages[0].flags!.push("$sending")
    const sending = await updateDraft(t.imap, { draftId, subject: "x" })
    expect(sending.isError).toBe(true)
    expect(sending.content[0].text).toContain(
      `Draft ${draftId} was left unchanged.`,
    )
    expect(t.drafts.messages).toHaveLength(1)
  })

  test("leaves the draft as it was when the server refuses the new version", async () => {
    const t = setup()
    const draftId = await t.stage({
      to: ["nadia@example.org"],
      subject: "Dinner",
      text: "Hi",
    })
    t.client.append.mockRejectedValueOnce(new Error("Over quota"))
    const result = await updateDraft(t.imap, { draftId, subject: "New" })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe(
      `The server refused the edited draft: Over quota. Draft ${draftId} was left unchanged.`,
    )
    expect((await t.only()).subject).toBe("Dinner")
  })
})
