import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"

import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { OUTWARD_DESTRUCTIVE, encodeMessageId } from "./imap.js"
import { listDrafts } from "./list-drafts.js"
import {
  SENDING_KEYWORD,
  registerSendDraft,
  sendStamp,
  sendDraftShape,
  withoutHeader,
  type Smtp,
} from "./send-draft.js"

type Result = { content: { type: string; text: string }[]; isError?: boolean }
type Handler = (args: {
  draftId: string
  idempotencyKey?: string
}) => Promise<Result>

const DRAFT = [
  "From: Jane <jane@example.com>",
  "To: Omar Field <omar@example.org>",
  "Cc: lee@example.net",
  "Bcc: boss@example.com,",
  " audit@example.com",
  "Subject: Proposal",
  "Message-ID: <d1@example.com>",
  "In-Reply-To: <q2@example.org>",
  "Date: Mon, 05 Oct 2026 12:00:00 +0000",
  "MIME-Version: 1.0",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Here is the proposal.",
  "Bcc: this line is body, not a header",
  "",
].join("\r\n")

const draft = (overrides: Record<string, unknown> = {}) => ({
  uid: 7,
  date: "2026-10-05T12:00:00Z",
  subject: "Proposal",
  from: "jane@example.com",
  messageId: "<d1@example.com>",
  flags: ["\\Draft", "\\Seen", "$draftid:d1"],
  source: DRAFT,
  ...overrides,
})

function setup(
  opts: {
    drafts?: FakeFolder["messages"]
    sent?: boolean
    capabilities?: string[]
    /** The SMTP server files its own copy in Sent, as Gmail does. */
    filesSent?: boolean
    sendMail?: Smtp["sendMail"]
    verify?: Smtp["verify"]
    /** The server keeps no keywords, `$sending` and `$draftid:` included. */
    keepsNoKeywords?: boolean
  } = {},
) {
  const drafts: FakeFolder = {
    path: "Drafts",
    flags: ["\\Drafts"],
    keepsNoKeywords: opts.keepsNoKeywords,
    messages: opts.drafts ?? [draft()],
  }
  const sent: FakeFolder = {
    path: "Sent",
    flags: ["\\Sent"],
    specialUse: "\\Sent",
    keepsNoKeywords: opts.keepsNoKeywords,
    messages: [],
  }
  const folders = [
    { path: "INBOX", messages: [] },
    drafts,
    ...(opts.sent === false ? [] : [sent]),
  ]
  const fake = fakeClient(folders, opts.capabilities)
  const sendMail = vi.fn(
    opts.sendMail ??
      (async (mail: Parameters<Smtp["sendMail"]>[0]) => {
        if (opts.filesSent) {
          sent.messages.push({
            uid: sent.messages.length + 1,
            date: "2026-10-05T12:00:01Z",
            subject: "Proposal",
            from: "jane@example.com",
            messageId: /^Message-ID: (.*)$/im.exec(mail.raw.toString())?.[1],
            flags: ["\\Seen"],
          })
        }
        return { rejected: [] }
      }),
  )
  let handler: Handler | undefined
  let config: { annotations?: unknown; inputSchema?: unknown } | undefined
  const server = {
    registerTool: vi.fn((name: string, cfg: typeof config, h: Handler) => {
      config = cfg
      handler = h
    }),
  } as unknown as McpServer
  const verify = vi.fn(opts.verify ?? (async () => true))
  registerSendDraft(fake.imap, { verify, sendMail }, server, [0, 0])
  return {
    send: (args: { draftId: string; idempotencyKey?: string }) =>
      handler!(args),
    config: () => config,
    sendMail,
    verify,
    drafts,
    sent,
    imap: fake.imap,
    commands: fake.client.commands,
  }
}

const text = (r: Result) => r.content[0].text

describe("send_draft", () => {
  test("is outward and destructive, taking a draftId and an idempotencyKey", () => {
    const t = setup()
    expect(t.config()?.annotations).toEqual(OUTWARD_DESTRUCTIVE)
    expect(Object.keys(sendDraftShape)).toEqual(["draftId", "idempotencyKey"])
  })

  test("delivers the draft, moves it to Sent and leaves none in Drafts", async () => {
    const t = setup()
    const result = await t.send({ draftId: "d1" })

    expect(result.isError).toBeUndefined()
    expect(text(result)).toMatch(/^Sent\.\nfrom: Jane <jane@example.com>/)
    expect(text(result)).toContain("to: Omar Field <omar@example.org>")
    expect(text(result)).toContain("bcc: boss@example.com, audit@example.com")
    expect(text(result)).toContain("subject: Proposal")
    expect(text(result)).toContain("threading: In-Reply-To/References set")
    expect(text(result)).toContain("body (text): Here is the proposal.")
    expect(text(result)).toMatch(/The message is in Sent\.$/)
    expect(text(result)).not.toMatch(/messageId|threadId|blobId/)

    const [[mail]] = t.sendMail.mock.calls
    expect(mail.envelope).toEqual({
      from: "jane@example.com",
      to: [
        "omar@example.org",
        "lee@example.net",
        "boss@example.com",
        "audit@example.com",
      ],
    })
    const raw = mail.raw.toString()
    expect(raw.split("\r\n\r\n")[0]).not.toMatch(/^Bcc:/im)
    expect(raw).not.toContain("audit@example.com")
    expect(raw).toContain("Bcc: this line is body, not a header")

    expect(t.drafts.messages).toHaveLength(0)
    expect(t.sent.messages).toHaveLength(1)
    const [copy] = t.sent.messages
    expect(copy.messageId).toBe("<d1@example.com>")
    expect(copy.flags).not.toContain("\\Draft")
    expect(copy.flags).not.toContain(SENDING_KEYWORD)
  })

  test("on a server that files sent mail itself, keeps its copy and drops the draft", async () => {
    const t = setup({ filesSent: true })
    const result = await t.send({ draftId: "d1" })

    expect(result.isError).toBeUndefined()
    expect(t.drafts.messages).toHaveLength(0)
    expect(t.sent.messages).toHaveLength(1)
    expect(t.sent.messages[0].flags).toContain("$draftid:d1")
    expect(t.commands).not.toContainEqual(expect.stringMatching(/^MOVE/))
  })

  test("moves with COPY and expunge on a server without MOVE", async () => {
    const t = setup({ capabilities: ["UIDPLUS"] })
    const result = await t.send({ draftId: "d1" })

    expect(result.isError).toBeUndefined()
    expect(t.drafts.messages).toHaveLength(0)
    expect(t.sent.messages).toHaveLength(1)
  })

  test("gives a draft without a Message-ID one, and appends what went out", async () => {
    const source = DRAFT.replace("Message-ID: <d1@example.com>\r\n", "")
    const t = setup({ drafts: [draft({ messageId: undefined, source })] })
    const result = await t.send({ draftId: "d1" })

    expect(result.isError).toBeUndefined()
    const raw = t.sendMail.mock.calls[0][0].raw.toString()
    const id = /^Message-ID: (<[^>]+@example\.com>)/.exec(raw)?.[1]
    expect(id).toBeDefined()
    expect(t.drafts.messages).toHaveLength(0)
    expect(t.sent.messages).toHaveLength(1)
    expect(t.sent.messages[0].messageId).toBe(id)
    expect(t.sent.messages[0].flags).toContain("$draftid:d1")
  })

  test("without a Sent folder, leaves the message in Drafts, no longer a draft", async () => {
    const t = setup({ sent: false })
    const result = await t.send({ draftId: "d1" })

    expect(text(result)).toContain("no Sent folder")
    expect(t.drafts.messages[0].flags).not.toContain("\\Draft")
    expect(t.drafts.messages[0].flags).not.toContain(SENDING_KEYWORD)
    const again = await setup({
      sent: false,
      drafts: t.drafts.messages,
    }).send({ draftId: "d1" })
    expect(text(again)).toContain("already been sent")
  })

  test("refuses a second send, also after a restart", async () => {
    const t = setup()
    await t.send({ draftId: "d1" })
    const again = await t.send({ draftId: "d1" })
    expect(again.isError).toBe(true)
    expect(text(again)).toContain("already been sent. Nothing was sent again.")

    // A new server finds the sent copy by its draft id keyword.
    const restarted = setup({ drafts: [] })
    restarted.sent.messages.push(...t.sent.messages)
    const after = await restarted.send({ draftId: "d1" })
    expect(text(after)).toContain("already been sent")
    expect(t.sendMail).toHaveBeenCalledTimes(1)
    expect(restarted.sendMail).not.toHaveBeenCalled()
  })

  test("replays an answer that says filing failed, without sending again", async () => {
    const t = setup()
    t.sent.refuseWrites = true
    const drafts = t.drafts
    drafts.refuseWrites = true
    const first = await t.send({ draftId: "d1", idempotencyKey: "k" })
    expect(first.isError).toBe(true)
    expect(text(first)).toContain("The message went out, but filing it failed")
    const second = await t.send({ draftId: "d1", idempotencyKey: "k" })
    expect(second).toEqual(first)
    expect(t.sendMail).toHaveBeenCalledTimes(1)
  })

  test("replays the first answer for the same idempotencyKey", async () => {
    const t = setup()
    const first = await t.send({ draftId: "d1", idempotencyKey: "k" })
    const second = await t.send({ draftId: "d1", idempotencyKey: "k" })
    expect(second).toEqual(first)
    expect(t.sendMail).toHaveBeenCalledTimes(1)
  })

  test("refuses a send while the first one runs", async () => {
    let release: () => void = () => {}
    const t = setup({
      sendMail: () =>
        new Promise((resolve) => {
          release = () => resolve({ rejected: [] })
        }),
    })
    const first = t.send({ draftId: "d1" })
    await vi.waitFor(() => expect(t.sendMail).toHaveBeenCalled())
    const second = await t.send({ draftId: "d1" })
    expect(text(second)).toContain("already in progress")
    release()
    expect((await first).isError).toBeUndefined()
  })

  test("refuses a draft an earlier send left with an unknown outcome", async () => {
    const t = setup({
      drafts: [draft({ flags: ["\\Draft", "$draftid:d1", SENDING_KEYWORD] })],
    })
    const result = await t.send({ draftId: "d1" })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("NOT sent again")
    expect(t.sendMail).not.toHaveBeenCalled()
  })

  test("keeps the draft when the SMTP server refuses, quoting its reply", async () => {
    const t = setup({
      sendMail: async () => {
        throw Object.assign(new Error("Message failed: 552 Message too big"), {
          code: "EMESSAGE",
          responseCode: 552,
          response: "552 Message too big",
        })
      },
    })
    const result = await t.send({ draftId: "d1" })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("552 Message too big")
    expect(text(result)).toContain("Nothing was sent; it is still a draft")
    expect(t.drafts.messages[0].flags).toContain("\\Draft")
    expect(t.drafts.messages[0].flags).not.toContain(SENDING_KEYWORD)
    expect(t.sent.messages).toHaveLength(0)
  })

  test("leaves the draft untouched when the SMTP server cannot be reached", async () => {
    const t = setup({
      verify: async () => {
        throw Object.assign(new Error("Greeting never received"), {
          code: "ETIMEDOUT",
          command: "CONN",
          timeoutType: "GREETING_TIMEOUT",
        })
      },
    })
    const result = await t.send({ draftId: "d1" })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("Cannot reach the SMTP server")
    expect(text(result)).toContain("Nothing was sent; it is still a draft")
    expect(t.sendMail).not.toHaveBeenCalled()
    expect(t.drafts.messages[0].flags).not.toContain(SENDING_KEYWORD)
    // Once the settings are fixed, the draft goes out.
    t.verify.mockResolvedValue(true)
    expect((await t.send({ draftId: "d1" })).isError).toBeUndefined()
  })

  test("treats a timeout before the session started as nothing sent", async () => {
    const t = setup({
      sendMail: async () => {
        throw Object.assign(new Error("Connection timeout"), {
          code: "ETIMEDOUT",
          command: "CONN",
          timeoutType: "CONNECT_TIMEOUT",
        })
      },
    })
    const result = await t.send({ draftId: "d1" })
    expect(text(result)).toContain("Nothing was sent; it is still a draft")
    expect(t.drafts.messages[0].flags).not.toContain(SENDING_KEYWORD)
  })

  test("says to check Sent, and keeps the guard, when the answer is lost", async () => {
    const t = setup({
      sendMail: async () => {
        throw Object.assign(new Error("Timeout"), {
          code: "ETIMEDOUT",
          command: "CONN",
          timeoutType: "SOCKET_TIMEOUT",
        })
      },
    })
    const result = await t.send({ draftId: "d1" })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("may already have gone out")
    expect(text(result)).toContain("Do NOT send it again")
    expect(t.drafts.messages[0].flags).toContain(SENDING_KEYWORD)
  })

  test("lists recipients the SMTP server did not accept", async () => {
    const t = setup({
      sendMail: async () => ({ rejected: ["lee@example.net"] }),
    })
    const result = await t.send({ draftId: "d1" })
    expect(text(result)).toContain(
      "not accepted by the SMTP server: lee@example.net",
    )
  })

  test.each([
    ["no recipients", /^(To|Cc|Bcc): .*\r\n( .*\r\n)?/gm, "has no recipients"],
    ["no sender", /^From: .*\r\n/m, "has no sender address"],
  ])("refuses a draft with %s", async (_, header, message) => {
    const source = DRAFT.replace(header, "")
    const t = setup({ drafts: [draft({ source })] })
    const result = await t.send({ draftId: "d1" })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain(message)
    expect(text(result)).toContain("Nothing was sent.")
    expect(t.sendMail).not.toHaveBeenCalled()
    expect(t.drafts.messages[0].flags).not.toContain(SENDING_KEYWORD)
  })

  test("refuses an unknown draft id", async () => {
    const t = setup()
    const result = await t.send({ draftId: "nope" })
    expect(text(result)).toMatch(/^Draft not found: nope\. Nothing was sent\./)
  })
})

describe("send_draft with a draft written in a mail app", () => {
  // No $draftid: keyword: list_drafts shows its folder, UIDVALIDITY and UID.
  const appDraft = (overrides: Record<string, unknown> = {}) =>
    draft({ flags: ["\\Draft", "\\Seen"], ...overrides })
  const idOf = (uid = 7, uidValidity = "1", path = "Drafts") =>
    encodeMessageId({ kind: "uid", path, uidValidity, uid })
  const stamp = `$draftid:${sendStamp(idOf())}`

  const expectSentOnce = (t: ReturnType<typeof setup>) => {
    expect(t.sendMail).toHaveBeenCalledOnce()
    const raw = t.sendMail.mock.calls[0][0].raw.toString()
    expect(raw.split("\r\n\r\n")[0]).not.toMatch(/^Bcc:/im)
    expect(t.drafts.messages).toHaveLength(0)
    expect(t.sent.messages).toHaveLength(1)
    expect(t.sent.messages[0].flags).toContain(stamp)
    expect(t.sent.messages[0].flags).not.toContain(SENDING_KEYWORD)
  }

  test("sends it by the id list_drafts shows and moves it to Sent", async () => {
    const t = setup({ drafts: [appDraft()] })
    const listed = await listDrafts(t.imap, { limit: 20 })
    expect(listed.content[0].text).toContain(`draftId: ${idOf()}`)

    const result = await t.send({ draftId: idOf() })
    expect(result.isError).toBeUndefined()
    expect(text(result)).toMatch(/^Sent\./)
    expectSentOnce(t)
  })

  test("keeps the copy a server files itself", async () => {
    const t = setup({ drafts: [appDraft()], filesSent: true })
    expect((await t.send({ draftId: idOf() })).isError).toBeUndefined()
    expectSentOnce(t)
  })

  test("appends a draft without a Message-ID with the one it got", async () => {
    const source = DRAFT.replace("Message-ID: <d1@example.com>\r\n", "")
    const t = setup({ drafts: [appDraft({ messageId: undefined, source })] })
    expect((await t.send({ draftId: idOf() })).isError).toBeUndefined()
    expectSentOnce(t)
    const raw = t.sendMail.mock.calls[0][0].raw.toString()
    const id = /^Message-ID: (<[^>]+>)/.exec(raw)?.[1]
    expect(t.sent.messages[0].messageId).toBe(id)
  })

  test("sends a draft the app saved without the \\Draft flag", async () => {
    const t = setup({ drafts: [appDraft({ flags: ["\\Seen"] })] })
    expect((await t.send({ draftId: idOf() })).isError).toBeUndefined()
    expectSentOnce(t)
  })

  test("without a Sent folder, refuses a repeat after a restart", async () => {
    const t = setup({ drafts: [appDraft()], sent: false })
    expect((await t.send({ draftId: idOf() })).isError).toBeUndefined()
    const restarted = setup({ drafts: t.drafts.messages, sent: false })
    expect(text(await restarted.send({ draftId: idOf() }))).toContain(
      "already been sent",
    )
    expect(restarted.sendMail).not.toHaveBeenCalled()
  })

  test("refuses a repeat, in the same process and after a restart", async () => {
    const t = setup({ drafts: [appDraft()] })
    await t.send({ draftId: idOf() })
    expect(text(await t.send({ draftId: idOf() }))).toContain(
      "already been sent",
    )

    const restarted = setup({ drafts: [] })
    restarted.sent.messages.push(...t.sent.messages)
    expect(text(await restarted.send({ draftId: idOf() }))).toContain(
      "already been sent",
    )
    expect(t.sendMail).toHaveBeenCalledOnce()
    expect(restarted.sendMail).not.toHaveBeenCalled()
  })

  test("after a restart on a server without keywords, refuses it as gone from Drafts", async () => {
    const t = setup({ drafts: [appDraft()], keepsNoKeywords: true })
    expect((await t.send({ draftId: idOf() })).isError).toBeUndefined()
    expect(t.sent.messages).toHaveLength(1)
    expect(t.drafts.messages).toHaveLength(0)

    const restarted = setup({ drafts: [], keepsNoKeywords: true })
    restarted.sent.messages.push(...t.sent.messages)
    const after = await restarted.send({ draftId: idOf() })
    expect(after.isError).toBe(true)
    expect(text(after)).toContain("no longer in Drafts")
    expect(text(after)).toContain("Call list_drafts")
    expect(restarted.sendMail).not.toHaveBeenCalled()
  })

  test.each([
    ["a stale UID", idOf(8)],
    ["another UIDVALIDITY", idOf(7, "2")],
    ["another folder", idOf(7, "1", "INBOX")],
  ])("refuses an id with %s and points to list_drafts", async (_, id) => {
    const t = setup({ drafts: [appDraft()] })
    const result = await t.send({ draftId: id })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("no longer in Drafts")
    expect(text(result)).toContain("Nothing was sent.")
    expect(text(result)).toContain("Call list_drafts")
    expect(t.sendMail).not.toHaveBeenCalled()
  })

  test("keeps its id when the SMTP server refuses the message", async () => {
    const t = setup({
      drafts: [appDraft()],
      sendMail: async () => {
        throw Object.assign(new Error("550 Mailbox unavailable"), {
          responseCode: 550,
        })
      },
    })
    const result = await t.send({ draftId: idOf() })
    expect(text(result)).toContain("Nothing was sent; it is still a draft")
    expect(t.drafts.messages[0].flags).not.toContain(SENDING_KEYWORD)
    expect(t.drafts.messages[0].flags).not.toContain(stamp)
    const listed = await listDrafts(t.imap, { limit: 20 })
    expect(listed.content[0].text).toContain(`draftId: ${idOf()}`)
  })

  test("uses the keyword a draft already has, also by its message id", async () => {
    const t = setup()
    expect((await t.send({ draftId: idOf() })).isError).toBeUndefined()
    expect(t.sent.messages[0].flags).toContain("$draftid:d1")
    expect(t.sent.messages[0].flags).not.toContain(stamp)
    expect(text(await t.send({ draftId: "d1" }))).toContain("already been sent")
  })

  test.each([
    ["no recipients", /^(To|Cc|Bcc): .*\r\n( .*\r\n)?/gm],
    ["no sender", /^From: .*\r\n/m],
  ])("asks for a fix in the mail app when it has %s", async (_, header) => {
    const source = DRAFT.replace(header, "")
    const t = setup({ drafts: [appDraft({ source })] })
    const result = await t.send({ draftId: idOf() })
    expect(text(result)).toContain("in their mail app")
    expect(text(result)).not.toMatch(/stage it again/i)
    expect(t.drafts.messages[0].flags).not.toContain(stamp)
  })
})

describe("withoutHeader", () => {
  test("drops a folded header and keeps the body", () => {
    const out = withoutHeader(
      Buffer.from("A: 1\r\nBcc: x,\r\n y\r\nB: 2\r\n\r\nBcc: body\r\n"),
      "Bcc",
    ).toString()
    expect(out).toBe("A: 1\r\nB: 2\r\n\r\nBcc: body\r\n")
  })

  test("drops a header that comes last", () => {
    const out = withoutHeader(
      Buffer.from("A: 1\nbcc: x\n\nbody"),
      "Bcc",
    ).toString()
    expect(out).toBe("A: 1\n\nbody")
  })
})
