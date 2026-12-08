import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { simpleParser } from "mailparser"
import { z } from "zod"
import type { McpServer } from "@modelcontextprotocol/server"

import { createDraft } from "./create-draft.js"
import { fakeClient, type FakeFolder } from "./fake-imap.js"
import {
  forwardMessageShape,
  registerForwardMessage,
} from "./forward-message.js"
import { OUTWARD_DESTRUCTIVE, encodeMessageId } from "./imap.js"
import type { Smtp } from "./send-draft.js"

type Args = Partial<Record<keyof typeof forwardMessageShape, unknown>>
type Result = { content: { type: string; text: string }[]; isError?: boolean }

const ORIGINAL = [
  "From: Ola Landlord <landlord@example.org>",
  "To: jane@example.com",
  "Subject: Invoice March",
  "Date: Mon, 05 Oct 2026 12:00:00 +0000",
  "Message-ID: <inv@example.org>",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="b"',
  "",
  "--b",
  'Content-Type: text/plain; charset="utf-8"',
  "",
  "The March invoice is attached.",
  "--b",
  'Content-Type: application/pdf; name="invoice.pdf"',
  'Content-Disposition: attachment; filename="invoice.pdf"',
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("%PDF-1.4 invoice").toString("base64"),
  "--b--",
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
        subject: "Invoice March",
        from: "landlord@example.org",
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
    messages: [],
  }
  return { inbox, drafts, sent }
}

function setup(opts: { sendMail?: Smtp["sendMail"] } = {}) {
  const { inbox, drafts, sent } = folders()
  const fake = fakeClient([inbox, drafts, sent])
  const sendMail = vi.fn(opts.sendMail ?? (async () => ({ rejected: [] })))
  let handler: ((args: Args) => Promise<Result>) | undefined
  const server = {
    registerTool: vi.fn((...args: unknown[]) => {
      handler = args[args.length - 1] as typeof handler
    }),
  }
  registerForwardMessage(
    fake.imap,
    { verify: async () => true, sendMail },
    server as unknown as McpServer,
    [0],
  )
  return {
    run: (args: Args) => handler!(args),
    server,
    sendMail,
    drafts,
    sent,
  }
}

const raw = (sendMail: ReturnType<typeof vi.fn>) =>
  (sendMail.mock.calls[0][0] as { raw: Buffer }).raw

beforeEach(() => {
  vi.stubEnv("IMAP_USERNAME", "jane@example.com")
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe("forward_message", () => {
  test("is outward and destructive, and needs a recipient in to", () => {
    const { server } = setup()
    expect(server.registerTool).toHaveBeenCalledWith(
      "forward_message",
      expect.objectContaining({ annotations: OUTWARD_DESTRUCTIVE }),
      expect.any(Function),
    )
    const schema = z.object(forwardMessageShape)
    expect(schema.safeParse({ messageId: ORIGINAL_ID, to: [] }).success).toBe(
      false,
    )
    expect(
      schema.safeParse({ messageId: ORIGINAL_ID, cc: ["a@example.com"] })
        .success,
    ).toBe(false)
  })

  test("sends what create_draft with forwardOf stages, files included", async () => {
    const { run, sendMail, drafts, sent } = setup()

    const result = await run({
      messageId: ORIGINAL_ID,
      to: ["accountant@example.com"],
      text: "For the tax return.",
    })

    expect(result.isError).toBeUndefined()
    const out = await simpleParser(raw(sendMail))
    const { inbox, drafts: stagedIn } = folders()
    const fake = fakeClient([inbox, stagedIn])
    await createDraft(fake.imap, {
      forwardOf: ORIGINAL_ID,
      to: ["accountant@example.com"],
      text: "For the tax return.",
    })
    const want = await simpleParser(Buffer.from(stagedIn.messages[0].source!))

    expect(out.subject).toBe("Fwd: Invoice March")
    expect(out.text).toBe(want.text)
    expect(out.html).toBe(want.html)
    expect(out.text).toContain("---------- Forwarded message ---------")
    expect(out.text).toContain("From: Ola Landlord <landlord@example.org>")
    expect(out.text).toContain("The March invoice is attached.")
    expect(out.attachments.map((a) => a.filename)).toEqual(["invoice.pdf"])
    expect(out.attachments[0].content.toString()).toBe("%PDF-1.4 invoice")
    expect(sendMail.mock.calls[0][0].envelope).toEqual({
      from: "jane@example.com",
      to: ["accountant@example.com"],
    })

    expect(drafts.messages).toHaveLength(0)
    expect(sent.messages).toHaveLength(1)
    const text = result.content[0].text
    expect(text).toMatch(/^Forward sent\.\nmessageId: u\./)
    expect(text).toContain("to: accountant@example.com")
    expect(text).toContain("subject: Fwd: Invoice March")
    expect(text).toContain("body (text + html): For the tax return.")
    expect(text).toMatch(
      /attachments \(1\):\n {2}1\. invoice\.pdf — application\/pdf, \d+ B\n/,
    )
    expect(text).toMatch(/The message is in Sent — read it back with get_email/)
  })

  test("refuses a message that is gone, sending nothing", async () => {
    const { run, sendMail, drafts } = setup()

    const result = await run({
      messageId: encodeMessageId({ kind: "stable", emailId: "gone" }),
      to: ["accountant@example.com"],
    })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(
      /^Cannot forward: message not found: .*\. Nothing was sent\. Find it with search_emails\.$/,
    )
    expect(sendMail).not.toHaveBeenCalled()
    expect(drafts.messages).toHaveLength(0)
  })

  test("refuses an invalid address, sending nothing", async () => {
    const { run, sendMail } = setup()

    const result = await run({ messageId: ORIGINAL_ID, to: ["not an address"] })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(
      /^Not a valid email address: not an address\..*Nothing was sent\.$/,
    )
    expect(sendMail).not.toHaveBeenCalled()
  })

  test("returns the first answer for a repeated idempotencyKey", async () => {
    const { run, sendMail } = setup()
    const args = {
      messageId: ORIGINAL_ID,
      to: ["accountant@example.com"],
      idempotencyKey: "k",
    }

    const first = await run(args)
    const second = await run(args)

    expect(second).toBe(first)
    expect(sendMail).toHaveBeenCalledOnce()
  })
})
