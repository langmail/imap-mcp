import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { simpleParser } from "mailparser"
import type { McpServer } from "@modelcontextprotocol/server"

import { createDraft } from "./create-draft.js"
import { fakeClient, type FakeFolder } from "./fake-imap.js"
import {
  OUTWARD_DESTRUCTIVE,
  decodeMessageId,
  encodeMessageId,
} from "./imap.js"
import {
  registerReplyToMessage,
  replyToMessageShape,
} from "./reply-to-message.js"
import type { Smtp } from "./send-draft.js"

type Args = Partial<Record<keyof typeof replyToMessageShape, unknown>>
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
  'Content-Type: text/plain; charset="utf-8"',
  "",
  "Can you send the Q2 figures?",
  "",
].join("\r\n")

const ORIGINAL_ID = encodeMessageId({ kind: "stable", emailId: "m1" })

function folders() {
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
      },
    ],
  }
  const drafts: FakeFolder = {
    path: "Drafts",
    flags: ["\\Drafts"],
    messages: [],
  }
  const sent: FakeFolder = {
    path: "Sent",
    flags: ["\\Sent"],
    specialUse: "\\Sent",
    uidValidity: 9,
    messages: [],
  }
  return { inbox, drafts, sent }
}

function setup(
  opts: { sendMail?: Smtp["sendMail"]; verify?: Smtp["verify"] } = {},
) {
  const { inbox, drafts, sent } = folders()
  const fake = fakeClient([inbox, drafts, sent])
  const sendMail = vi.fn(opts.sendMail ?? (async () => ({ rejected: [] })))
  const verify = vi.fn(opts.verify ?? (async () => true))
  let handler: ((args: Args) => Promise<Result>) | undefined
  const server = {
    registerTool: vi.fn((...args: unknown[]) => {
      handler = args[args.length - 1] as typeof handler
    }),
  }
  registerReplyToMessage(
    fake.imap,
    { verify, sendMail },
    server as unknown as McpServer,
    [0],
  )
  return {
    run: (args: Args) => handler!(args),
    server,
    sendMail,
    verify,
    drafts,
    sent,
  }
}

/** What create_draft stages for the same reply. */
async function staged(args: Record<string, unknown>) {
  const { inbox, drafts } = folders()
  const fake = fakeClient([inbox, drafts])
  const result = await createDraft(fake.imap, args)
  expect(result.isError).toBeUndefined()
  return simpleParser(Buffer.from(drafts.messages[0].source ?? ""))
}

const addresses = (field: unknown) =>
  ((field as { value: { address: string }[] } | undefined)?.value ?? []).map(
    (v) => v.address,
  )

const raw = (sendMail: ReturnType<typeof vi.fn>, i = 0) =>
  (sendMail.mock.calls[i][0] as { raw: Buffer }).raw

beforeEach(() => {
  vi.stubEnv("IMAP_USERNAME", "jane@example.com")
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe("reply_to_message", () => {
  test("is outward and destructive", () => {
    const { server } = setup()
    expect(server.registerTool).toHaveBeenCalledWith(
      "reply_to_message",
      expect.objectContaining({ annotations: OUTWARD_DESTRUCTIVE }),
      expect.any(Function),
    )
  })

  test("sends what create_draft with inReplyTo stages and keeps one copy in Sent", async () => {
    const { run, sendMail, drafts, sent } = setup()

    const result = await run({
      messageId: ORIGINAL_ID,
      replyAll: true,
      text: "Confirmed.",
    })

    expect(result.isError).toBeUndefined()
    const out = await simpleParser(raw(sendMail))
    const want = await staged({
      inReplyTo: ORIGINAL_ID,
      replyAll: true,
      text: "Confirmed.",
    })
    expect(addresses(out.to)).toEqual(addresses(want.to))
    expect(addresses(out.cc)).toEqual(addresses(want.cc))
    expect(addresses(out.to)).toEqual(["nadia@example.org"])
    expect(addresses(out.cc)).toEqual(["omar@example.org", "lee@example.net"])
    expect(out.subject).toBe("Re: Quarterly numbers")
    expect(out.inReplyTo).toBe("<q2@example.org>")
    expect(out.references).toEqual(["<q1@example.org>", "<q2@example.org>"])
    expect(out.references).toEqual(want.references)
    expect(out.text).toBe(want.text)
    expect(out.text).toContain("> Can you send the Q2 figures?")
    expect(sendMail.mock.calls[0][0].envelope).toEqual({
      from: "jane@example.com",
      to: ["nadia@example.org", "omar@example.org", "lee@example.net"],
    })

    expect(drafts.messages).toHaveLength(0)
    expect(sent.messages).toHaveLength(1)
    const text = result.content[0].text
    expect(text).toMatch(/^Reply sent\.\nmessageId: /)
    const id = /^messageId: (.*)$/m.exec(text)![1]
    expect(decodeMessageId(id)).toEqual({
      kind: "uid",
      path: "Sent",
      uidValidity: "9",
      uid: sent.messages[0].uid,
    })
    expect(text).toContain("to: Nadia Bram <nadia@example.org>")
    expect(text).toContain("subject: Re: Quarterly numbers")
    expect(text).toContain("threading: In-Reply-To/References set")
    expect(text).toMatch(
      /The message is in Sent — read it back with get_email using the messageId above\.$/,
    )
  })

  test("keeps the copy a server filed itself, and returns its id", async () => {
    const t = setup({
      sendMail: async (mail) => {
        t.sent.messages.push({
          uid: 41,
          date: "2026-10-05T12:00:01Z",
          subject: "Re: Quarterly numbers",
          from: "jane@example.com",
          messageId: /^Message-ID: (.*)$/im.exec(mail.raw.toString())?.[1],
          flags: ["\\Seen"],
        })
        return { rejected: [] }
      },
    })

    const result = await t.run({ messageId: ORIGINAL_ID, text: "Yes." })

    expect(result.isError).toBeUndefined()
    expect(t.sent.messages.map((m) => m.uid)).toEqual([41])
    expect(t.drafts.messages).toHaveLength(0)
    const id = /^messageId: (.*)$/m.exec(result.content[0].text)![1]
    expect(decodeMessageId(id)).toMatchObject({ path: "Sent", uid: 41 })
  })

  test("says when the quote was left off for an outsider", async () => {
    const { run, sendMail } = setup()

    const result = await run({
      messageId: ORIGINAL_ID,
      to: ["kim@example.com"],
      text: "FYI.",
    })

    expect(result.isError).toBeUndefined()
    expect((await simpleParser(raw(sendMail))).text?.trim()).toBe("FYI.")
    expect(result.content[0].text).toContain(
      "The original was not quoted: kim@example.com was not on it",
    )
  })

  test("refuses replyAll with recipients, sending and staging nothing", async () => {
    const { run, sendMail, drafts } = setup()

    const result = await run({
      messageId: ORIGINAL_ID,
      replyAll: true,
      to: ["kim@example.com"],
      text: "Hi.",
    })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(
      /^replyAll cannot be combined with to\/cc\/bcc\..*Nothing was sent\.$/,
    )
    expect(sendMail).not.toHaveBeenCalled()
    expect(drafts.messages).toHaveLength(0)
  })

  test("stages nothing when the SMTP server cannot be reached", async () => {
    const { run, sendMail, drafts } = setup({
      verify: async () => {
        throw new Error("Invalid login")
      },
    })

    const result = await run({ messageId: ORIGINAL_ID, text: "Yes." })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(
      /^Cannot reach the SMTP server \(Invalid login\)\. Nothing was sent\..*call reply_to_message again\.$/,
    )
    expect(sendMail).not.toHaveBeenCalled()
    expect(drafts.messages).toHaveLength(0)
  })

  test("leaves a draft that send_draft can send when the server refuses", async () => {
    const { run, drafts, sent } = setup({
      sendMail: async () => {
        throw Object.assign(new Error("550 relay denied"), {
          responseCode: 550,
        })
      },
    })

    const result = await run({ messageId: ORIGINAL_ID, text: "Yes." })

    expect(result.isError).toBe(true)
    const draftId = /draft ([\w-]+):/.exec(result.content[0].text)![1]
    expect(result.content[0].text).toBe(
      `The reply was composed but the server refused to send it (550 relay denied). Nothing was sent. It is staged as draft ${draftId}: send it with send_draft once the cause is resolved, or the user can delete it from Drafts.`,
    )
    expect(drafts.messages).toHaveLength(1)
    expect(drafts.messages[0].flags).toContain(`$draftid:${draftId}`)
    expect(drafts.messages[0].flags).not.toContain("$sending")
    expect(sent.messages).toHaveLength(0)
  })

  test("never replies again after an answer was lost", async () => {
    const { run, sendMail } = setup({
      sendMail: async () => {
        throw new Error("Connection closed")
      },
    })

    const first = await run({ messageId: ORIGINAL_ID, text: "Yes." })
    expect(first.isError).toBe(true)
    expect(first.content[0].text).toMatch(
      /^The reply was staged as draft [\w-]+ and handed to the server, but the answer was lost \(Connection closed\), so it may already have gone out\. Do NOT send it again yet/,
    )

    const second = await run({ messageId: ORIGINAL_ID, text: "Yes." })
    expect(second.content[0].text).toMatch(
      /^An earlier reply to .* went out or may have, without a clean answer, so this one was NOT sent/,
    )
    expect(sendMail).toHaveBeenCalledOnce()
  })

  test("sends to Bcc without showing it to the other recipients", async () => {
    const { run, sendMail } = setup()

    await run({
      messageId: ORIGINAL_ID,
      to: ["nadia@example.org"],
      bcc: ["audit@example.com"],
      text: "Yes.",
    })

    expect(sendMail.mock.calls[0][0].envelope.to).toEqual([
      "nadia@example.org",
      "audit@example.com",
    ])
    expect(raw(sendMail).toString()).not.toMatch(/^Bcc:/im)
  })

  test("never replies again after a reply went out but was not filed", async () => {
    const t = setup()
    // Drafts refuses the move to Sent.
    t.drafts.refuseWrites = true

    const first = await t.run({ messageId: ORIGINAL_ID, text: "Yes." })
    expect(first.isError).toBe(true)
    expect(first.content[0].text).toMatch(/^Reply sent\.\n/)
    expect(first.content[0].text).toContain(
      "The message went out, but filing it failed",
    )

    const second = await t.run({ messageId: ORIGINAL_ID, text: "Yes." })
    expect(second.content[0].text).toMatch(
      /^An earlier reply to .* went out or may have.*was NOT sent/,
    )
    expect(t.sendMail).toHaveBeenCalledOnce()
  })

  test("stages and sends nothing when IMAP_USERNAME is not an address", async () => {
    vi.stubEnv("IMAP_USERNAME", "jdoe")
    const { run, sendMail, drafts } = setup()

    const result = await run({ messageId: ORIGINAL_ID, text: "Yes." })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(
      /^IMAP_USERNAME is not an email address.*Nothing was sent\..*create_draft and pass from/,
    )
    expect(sendMail).not.toHaveBeenCalled()
    expect(drafts.messages).toHaveLength(0)
  })

  test("returns the first answer for a repeated idempotencyKey", async () => {
    const { run, sendMail } = setup()
    const args = { messageId: ORIGINAL_ID, text: "Yes.", idempotencyKey: "k" }

    const first = await run(args)
    const second = await run(args)

    expect(second).toBe(first)
    expect(sendMail).toHaveBeenCalledOnce()
  })

  test("refuses a message that is gone", async () => {
    const { run, sendMail } = setup()

    const result = await run({
      messageId: encodeMessageId({ kind: "stable", emailId: "gone" }),
      text: "Yes.",
    })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(
      /^Cannot reply: message not found: .*\. Nothing was sent\. Find it with search_emails\.$/,
    )
    expect(sendMail).not.toHaveBeenCalled()
  })
})
