import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { simpleParser } from "mailparser"
import type { McpServer } from "@modelcontextprotocol/server"

import type { Links } from "../links.js"
import {
  createDraft,
  createDraftShape,
  registerCreateDraft,
} from "./create-draft.js"
import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { ACCOUNT_WRITE, attachmentBlobId, encodeMessageId } from "./imap.js"

type Args = Partial<Record<keyof typeof createDraftShape, unknown>>
type Result = { content: { type: string; text: string }[]; isError?: boolean }

const ORIGINAL = [
  "From: Nadia Bram <nadia@example.org>",
  "To: jane@example.com, Omar Field <omar@example.org>",
  "Cc: lee@example.net",
  "Subject: Quarterly numbers",
  "Date: Mon, 05 Oct 2026 12:00:00 +0000",
  "Message-ID: <q2@example.org>",
  "References: <q1@example.org>",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="b"',
  "",
  "--b",
  'Content-Type: text/plain; charset="utf-8"',
  "",
  "Can you send the Q2 figures?",
  "--b",
  'Content-Type: application/pdf; name="q2.pdf"',
  'Content-Disposition: attachment; filename="q2.pdf"',
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("%PDF-1.4 figures").toString("base64"),
  "--b--",
  "",
].join("\r\n")

const ORIGINAL_ID = encodeMessageId({ kind: "stable", emailId: "m1" })

const HTML_ORIGINAL = [
  "From: Shop <news@example.org>",
  "Reply-To: Support <help@example.org>",
  "To: jane@example.com",
  "Subject: Your order",
  "Date: Mon, 05 Oct 2026 12:00:00 +0000",
  "Message-ID: <order@example.org>",
  "MIME-Version: 1.0",
  'Content-Type: multipart/related; boundary="r"',
  "",
  "--r",
  'Content-Type: text/html; charset="utf-8"',
  "",
  '<p>Your order <b>has shipped</b>.</p><img src="cid:logo@example.org">',
  "--r",
  "Content-Type: image/png",
  "Content-ID: <logo@example.org>",
  "Content-Disposition: inline",
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("PNGDATA").toString("base64"),
  "--r--",
  "",
].join("\r\n")

const SENT = [
  "From: Jane <jane@example.com>",
  "To: Omar Field <omar@example.org>",
  "Subject: Proposal",
  "Date: Mon, 05 Oct 2026 12:00:00 +0000",
  "Message-ID: <sent@example.com>",
  "",
  "Here is the proposal.",
].join("\r\n")

const HTML_ID = encodeMessageId({ kind: "stable", emailId: "m2" })
const SENT_ID = encodeMessageId({ kind: "stable", emailId: "m3" })

function setup(extra: FakeFolder[] = []) {
  const drafts: FakeFolder = {
    path: "Drafts",
    flags: ["\\Drafts"],
    messages: [],
  }
  const inbox: FakeFolder = {
    path: "INBOX",
    messages: [
      {
        uid: 1,
        emailId: "m1",
        date: "2026-10-05T12:00:00Z",
        subject: "Quarterly numbers",
        from: "nadia@example.org",
        source: ORIGINAL,
        parts: { "2": "%PDF-1.4 figures" },
      },
      {
        uid: 2,
        emailId: "m2",
        date: "2026-10-05T12:00:00Z",
        subject: "Your order",
        from: "news@example.org",
        source: HTML_ORIGINAL,
      },
      {
        uid: 3,
        emailId: "m3",
        date: "2026-10-05T12:00:00Z",
        subject: "Proposal",
        from: "jane@example.com",
        source: SENT,
      },
    ],
  }
  const fake = fakeClient(extra.length ? extra : [inbox, drafts])
  let handler: ((args: Args) => Promise<Result>) | undefined
  const server = {
    registerTool: vi.fn((...args: unknown[]) => {
      handler = args[args.length - 1] as typeof handler
    }),
  }
  registerCreateDraft(fake.imap, server as unknown as McpServer)
  const run = (args: Args) => handler!(args)
  const staged = async (i = 0) =>
    simpleParser(Buffer.from(drafts.messages[i].source ?? ""), {
      keepCidLinks: true,
    })
  return { ...fake, server, run, drafts, staged }
}

const addresses = (field: unknown) =>
  ((field as { value: { address: string }[] } | undefined)?.value ?? []).map(
    (v) => v.address,
  )

beforeEach(() => {
  vi.stubEnv("IMAP_USERNAME", "jane@example.com")
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe("create_draft", () => {
  test("registers create_draft as an account write", () => {
    const { server } = setup()
    expect(server.registerTool).toHaveBeenCalledWith(
      "create_draft",
      expect.objectContaining({ annotations: ACCOUNT_WRITE }),
      expect.any(Function),
    )
  })

  test("stages a new message with cc, bcc, html, text and an attachment", async () => {
    const { run, drafts, staged } = setup()

    const result = await run({
      to: ["Omar Field <omar@example.org>", "lee@example.net"],
      cc: ["kim@example.com"],
      bcc: ["boss@example.com"],
      subject: "Plan",
      text: "See attached.",
      html: "<p>See <b>attached</b>.</p>",
      attachments: [
        {
          filename: "plan.txt",
          content: Buffer.from("step 1").toString("base64"),
        },
      ],
    })

    expect(result.isError).toBeUndefined()
    const text = result.content[0].text
    expect(text).toMatch(/^Draft staged in Drafts\. Nothing has been sent/)
    expect(text).toContain("to: Omar Field <omar@example.org>, lee@example.net")
    expect(text).toContain("bcc: boss@example.com")
    const blobId = attachmentBlobId(
      encodeMessageId({
        kind: "uid",
        path: "Drafts",
        uidValidity: "1",
        uid: 1,
      }),
      "2",
    )
    expect(text).toContain(
      `attachments (1):\n  1. plan.txt — text/plain — 6 B — blobId: ${blobId}`,
    )
    expect(drafts.messages[0].flags).toEqual([
      "\\Draft",
      "\\Seen",
      expect.stringMatching(/^\$draftid:/),
    ])
    const mail = await staged()
    expect(addresses(mail.from)).toEqual(["jane@example.com"])
    expect(addresses(mail.to)).toEqual(["omar@example.org", "lee@example.net"])
    expect(addresses(mail.cc)).toEqual(["kim@example.com"])
    expect(addresses(mail.bcc)).toEqual(["boss@example.com"])
    expect(mail.text?.trim()).toBe("See attached.")
    expect(mail.html).toContain("<b>attached</b>")
    expect(mail.messageId).toBeTruthy()
    expect(mail.date).toBeInstanceOf(Date)
    expect(mail.attachments.map((a) => a.content.toString())).toEqual([
      "step 1",
    ])
  })

  test("non-ASCII subjects, names and bodies arrive intact", async () => {
    const { run, drafts, staged } = setup()

    await run({
      to: ["Jürgen Müller <juergen@example.org>"],
      from: "Zoë Ångström <jane@example.com>",
      subject: "Grüße aus Köln — 東京",
      text: "Schöne Grüße, 你好 👋",
    })

    expect(drafts.messages[0].source).not.toContain("Köln")
    const mail = await staged()
    expect(mail.subject).toBe("Grüße aus Köln — 東京")
    expect(mail.to).toMatchObject({ value: [{ name: "Jürgen Müller" }] })
    expect(mail.from).toMatchObject({ value: [{ name: "Zoë Ångström" }] })
    expect(mail.text?.trim()).toBe("Schöne Grüße, 你好 👋")
  })

  test("a reply threads, answers the sender and quotes the original", async () => {
    const { run, staged } = setup()

    const result = await run({
      inReplyTo: ORIGINAL_ID,
      text: "Confirmed, the figures are final.",
    })

    expect(result.content[0].text).toContain(
      "threading: In-Reply-To/References set",
    )
    const mail = await staged()
    expect(addresses(mail.to)).toEqual(["nadia@example.org"])
    expect(mail.cc).toBeUndefined()
    expect(mail.subject).toBe("Re: Quarterly numbers")
    expect(mail.inReplyTo).toBe("<q2@example.org>")
    expect(mail.references).toEqual(["<q1@example.org>", "<q2@example.org>"])
    expect(mail.text).toContain(
      "Confirmed, the figures are final.\n\nOn Mon, 5 Oct 2026 at 12:00 UTC, Nadia Bram <nadia@example.org> wrote:\n\n> Can you send the Q2 figures?",
    )
  })

  test("replyAll copies everyone on the original except the account", async () => {
    const { run, staged } = setup()

    await run({ inReplyTo: ORIGINAL_ID, text: "Thanks all.", replyAll: true })

    const mail = await staged()
    expect(addresses(mail.to)).toEqual(["nadia@example.org"])
    expect(addresses(mail.cc)).toEqual(["omar@example.org", "lee@example.net"])
  })

  test("replyAll with to is refused, and nothing is staged", async () => {
    const { run, drafts } = setup()

    const result = await run({
      inReplyTo: ORIGINAL_ID,
      text: "x",
      replyAll: true,
      to: ["omar@example.org"],
    })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(/^replyAll cannot be combined/)
    expect(drafts.messages).toEqual([])
  })

  test("a recipient who was not on the original leaves the quote off and says so", async () => {
    const { run, staged } = setup()

    const result = await run({
      inReplyTo: ORIGINAL_ID,
      text: "Looping in Kim.",
      to: ["nadia@example.org", "kim@example.com"],
    })

    expect(result.content[0].text).toContain(
      "The original was not quoted: kim@example.com was not on it",
    )
    const mail = await staged()
    expect(mail.text?.trim()).toBe("Looping in Kim.")
    expect(mail.inReplyTo).toBe("<q2@example.org>")
  })

  test("a forward carries the original's block and files below the note", async () => {
    const { run, staged } = setup()

    const result = await run({
      forwardOf: ORIGINAL_ID,
      to: ["kim@example.com"],
      text: "FYI",
    })

    expect(result.isError).toBeUndefined()
    const mail = await staged()
    expect(mail.subject).toBe("Fwd: Quarterly numbers")
    expect(mail.inReplyTo).toBeUndefined()
    expect(mail.text).toContain(
      "FYI\n\n---------- Forwarded message ---------\nFrom: Nadia Bram <nadia@example.org>",
    )
    expect(mail.text).toContain("Subject: Quarterly numbers")
    expect(mail.text).toContain("Can you send the Q2 figures?")
    expect(mail.html).toContain("Forwarded message")
    expect(mail.attachments.map((a) => a.filename)).toEqual(["q2.pdf"])
    expect(mail.attachments[0].content.toString()).toBe("%PDF-1.4 figures")
  })

  test("a forward needs recipients and refuses inReplyTo", async () => {
    const { run, drafts } = setup()

    const noOne = await run({ forwardOf: ORIGINAL_ID })
    const both = await run({
      forwardOf: ORIGINAL_ID,
      inReplyTo: ORIGINAL_ID,
      to: ["kim@example.com"],
    })

    expect(noOne.content[0].text).toMatch(/^Provide recipients/)
    expect(both.content[0].text).toMatch(/^`forwardOf` cannot be combined/)
    expect(drafts.messages).toEqual([])
  })

  test("refuses a missing body, missing recipients and an invalid address", async () => {
    const { run, drafts } = setup()

    const noBody = await run({ to: ["kim@example.com"] })
    const noOne = await run({ text: "Hi" })
    const bad = await run({ to: ["not an address"], text: "Hi" })

    expect(noBody.content[0].text).toBe(
      "Provide a body: `text`, `html`, or both.",
    )
    expect(noOne.content[0].text).toMatch(/^Provide recipients/)
    expect(bad.content[0].text).toMatch(
      /^Not a valid email address: not an address\./,
    )
    expect(drafts.messages).toEqual([])
  })

  test("refuses an attachment whose content is not base64", async () => {
    const { run, drafts } = setup()

    const result = await run({
      to: ["kim@example.com"],
      text: "Hi",
      attachments: [{ filename: "a.txt", content: "data:text/plain,hello" }],
    })

    expect(result.content[0].text).toMatch(
      /^The `content` of a\.txt is not valid base64/,
    )
    expect(drafts.messages).toEqual([])
  })

  test("attaches a mailbox attachment and an uploaded file by blobId", async () => {
    const { imap, drafts, staged, client } = setup()
    const scan = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256))
    const links = {
      uploaded: vi.fn(async (id: string) =>
        id === "up.scan" ? scan : undefined,
      ),
    } as unknown as Links

    const result = await createDraft(
      imap,
      {
        to: ["kim@example.com"],
        text: "Both files.",
        attachments: [
          { blobId: attachmentBlobId(ORIGINAL_ID, "2"), filename: "q2.pdf" },
          { blobId: "up.scan", filename: "scan.tiff", mimeType: "image/tiff" },
        ],
      },
      false,
      links,
    )

    expect(result.isError).toBeUndefined()
    expect(drafts.messages).toHaveLength(1)
    const mail = await staged()
    expect(mail.attachments.map((a) => [a.filename, a.contentType])).toEqual([
      ["q2.pdf", "application/pdf"],
      ["scan.tiff", "image/tiff"],
    ])
    expect(mail.attachments[0].content.toString()).toBe("%PDF-1.4 figures")
    expect(mail.attachments[1].content.equals(scan)).toBe(true)
    expect(client.download).toHaveBeenCalledWith("1", "2", {
      uid: true,
      decodeText: false,
    })
  })

  test("refuses a blobId that names no file, both blobId and content, or neither", async () => {
    const { run, drafts } = setup()
    const base = { to: ["kim@example.com"], text: "Hi" }

    const unknown = await run({
      ...base,
      attachments: [{ blobId: "up.gone", filename: "scan.pdf" }],
    })
    expect(unknown.content[0].text).toMatch(
      /^The blobId of scan\.pdf names no file: up\.gone\. Nothing was staged\./,
    )
    const both = await run({
      ...base,
      attachments: [{ blobId: "up.x", content: "aGk=", filename: "a.txt" }],
    })
    expect(both.content[0].text).toMatch(
      /^"a\.txt" gives both `blobId` and `content`/,
    )
    const neither = await run({
      ...base,
      attachments: [{ filename: "a.txt" }],
    })
    expect(neither.content[0].text).toMatch(/^Attachment 1 names no file\./)
    expect(drafts.messages).toEqual([])
  })

  test("an unknown inReplyTo id is refused", async () => {
    const { run } = setup()

    const result = await run({
      inReplyTo: encodeMessageId({ kind: "stable", emailId: "gone" }),
      text: "Hi",
    })

    expect(result.content[0].text).toMatch(
      /^Cannot reply: message not found: e\.gone\./,
    )
  })

  test("a reply goes to Reply-To and quotes an HTML-only original as text and HTML", async () => {
    const { run, staged } = setup()

    await run({ inReplyTo: HTML_ID, text: "Thanks!", html: "<p>Thanks!</p>" })

    const mail = await staged()
    expect(addresses(mail.to)).toEqual(["help@example.org"])
    expect(mail.text).toMatch(/wrote:\n\n> Your order \**has shipped\**\./)
    expect(mail.html).toContain(
      '<blockquote type="cite"><p>Your order <b>has shipped</b>.</p></blockquote>',
    )
  })

  test("a follow-up to the account's own message goes to whom it went to", async () => {
    const { run, staged } = setup()

    await run({ inReplyTo: SENT_ID, text: "Any thoughts?" })

    const mail = await staged()
    expect(addresses(mail.to)).toEqual(["omar@example.org"])
    expect(mail.subject).toBe("Re: Proposal")
  })

  test("quoteOriginal overrides the outsider rule either way", async () => {
    const { run, staged } = setup()

    await run({
      inReplyTo: ORIGINAL_ID,
      text: "For Kim.",
      to: ["kim@example.com"],
      quoteOriginal: true,
    })
    await run({ inReplyTo: ORIGINAL_ID, text: "Bare.", quoteOriginal: false })

    expect((await staged(0)).text).toContain("> Can you send the Q2 figures?")
    expect((await staged(1)).text?.trim()).toBe("Bare.")
  })

  test("a forward of an HTML-only original keeps its text, its html note and its inline image", async () => {
    const { run, staged } = setup()

    const result = await run({
      forwardOf: HTML_ID,
      to: ["kim@example.com"],
      html: "<p>See <b>below</b></p>",
    })

    expect(result.content[0].text).toContain("body (text): See below")
    const mail = await staged()
    expect(mail.text).toMatch(/^See below\n\n---------- Forwarded message/)
    expect(mail.text).toContain("has shipped")
    expect(mail.html).toContain('src="cid:logo@example.org"')
    expect(mail.html).not.toContain("data:image")
    expect(mail.attachments).toMatchObject([
      { cid: "logo@example.org", related: true },
    ])
  })

  test("a repeat with the same idempotencyKey stages no second draft", async () => {
    const { run, drafts } = setup()
    const args = { to: ["kim@example.com"], text: "Hi", idempotencyKey: "k1" }

    const first = await run(args)
    const second = await run(args)
    await run({ ...args, idempotencyKey: "k2" })

    expect(second).toEqual(first)
    expect(drafts.messages).toHaveLength(2)

    const refused = { to: ["bad"], text: "Hi", idempotencyKey: "k3" }
    expect((await run(refused)).isError).toBe(true)
    expect((await run({ ...refused, to: ["kim@example.com"] })).isError).toBe(
      undefined,
    )
  })

  test("returns a draftId that a keyword search of Drafts finds the draft by", async () => {
    const { client, run, drafts } = setup()

    const text = (await run({ to: ["kim@example.com"], text: "Hi" })).content[0]
      .text
    const id = /\ndraftId: ([0-9a-f-]{36})\n/.exec(text)?.[1]

    expect(id).toBeDefined()
    await client.mailboxOpen("Drafts")
    expect(await client.search({ keyword: `$draftid:${id}` })).toEqual([
      drafts.messages[0].uid,
    ])
  })

  test("saves to the folder marked \\Drafts, whatever its name and nesting", async () => {
    const marked: FakeFolder = {
      path: "[Gmail]/Entwürfe",
      flags: ["\\HasNoChildren", "\\Drafts"],
      messages: [],
    }
    const plain: FakeFolder = { path: "Drafts", messages: [] }
    const { run } = setup([
      { path: "INBOX", messages: [] },
      { path: "[Gmail]", flags: ["\\Noselect"], messages: [] },
      marked,
      plain,
    ])

    await run({ to: ["kim@example.com"], text: "Hi" })

    expect(plain.messages).toEqual([])
    expect(marked.messages).toHaveLength(1)
  })

  test("falls back to INBOX.Drafts or Drafts when no folder is marked \\Drafts", async () => {
    const plain: FakeFolder = { path: "Drafts", messages: [] }
    const { client, run } = setup([{ path: "INBOX", messages: [] }, plain])

    await run({ to: ["kim@example.com"], text: "Hi" })

    expect(client.mailboxOpen.mock.calls.map((c) => c[0])).toEqual([
      "INBOX.Drafts",
      "Drafts",
    ])
    expect(plain.messages).toHaveLength(1)
  })

  test("says so when the account has no Drafts folder", async () => {
    const { client, run } = setup([{ path: "INBOX", messages: [] }])

    const result = await run({ to: ["kim@example.com"], text: "Hi" })

    expect(result.content[0].text).toBe(
      "This account has no Drafts folder, so a draft cannot be staged.",
    )
    expect(client.append).not.toHaveBeenCalled()
  })

  test("reports a connection or login failure as a tool error", async () => {
    const connectError = Object.assign(new Error("Command failed"), {
      responseText: "[AUTHENTICATIONFAILED] Invalid credentials",
    })
    const { client, run } = setup()
    client.connect.mockRejectedValueOnce(connectError)

    await expect(run({ to: ["kim@example.com"], text: "Hi" })).rejects.toThrow(
      "IMAP connection error: [AUTHENTICATIONFAILED] Invalid credentials",
    )
  })
})
