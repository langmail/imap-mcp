// Filing a sent draft must not take other messages the user's mail app only
// marked \Deleted in Drafts: on a server without UIDPLUS, imapflow's expunge
// is a plain EXPUNGE that removes every one of them for good (issue #142).

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { z } from "zod"
import type { McpServer } from "@modelcontextprotocol/server"

import { fakeClient, type FakeFolder, type FakeMessage } from "./fake-imap.js"
import { encodeMessageId } from "./imap.js"
import { listDrafts, listDraftsShape } from "./list-drafts.js"
import { registerForwardMessage } from "./forward-message.js"
import { registerReplyToMessage } from "./reply-to-message.js"
import { registerSendDraft, type Smtp } from "./send-draft.js"

type Result = { content: { type: string; text: string }[]; isError?: boolean }
type Handler = (args: Record<string, unknown>) => Promise<Result>

const NO_UIDPLUS = ["OBJECTID"]
const KEPT =
  "The draft is marked deleted in Drafts instead of removed, because removing it would also have removed the other messages marked deleted there."

const source = (withId: boolean) =>
  [
    "From: Jane <jane@example.com>",
    "To: Omar Field <omar@example.org>",
    "Subject: Proposal",
    ...(withId ? ["Message-ID: <d1@example.com>"] : []),
    "Date: Mon, 05 Oct 2026 12:00:00 +0000",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Here is the proposal.",
    "",
  ].join("\r\n")

// The user deleted this message in a mail app that only marks messages
// \Deleted until it compacts the folder.
const oldLetter = (): FakeMessage => ({
  uid: 3,
  date: "2026-10-01T12:00:00Z",
  subject: "Old letter",
  from: "jane@example.com",
  flags: ["\\Seen", "\\Deleted"],
  source: "Subject: Old letter\r\n\r\nkeep me\r\n",
})

const ORIGINAL = [
  "From: Nadia Bram <nadia@example.org>",
  "To: jane@example.com",
  "Subject: Quarterly numbers",
  "Date: Mon, 05 Oct 2026 12:00:00 +0000",
  "Message-ID: <q2@example.org>",
  "MIME-Version: 1.0",
  'Content-Type: text/plain; charset="utf-8"',
  "",
  "Can you send the Q2 figures?",
  "",
].join("\r\n")
const ORIGINAL_ID = encodeMessageId({ kind: "stable", emailId: "m1" })

type Path = "move" | "rewritten" | "server-filed"

function setup(
  capabilities: string[],
  opts: { path?: Path; otherDeleted?: boolean; draft?: boolean } = {},
) {
  const { path = "move", otherDeleted = true, draft = true } = opts
  const withId = path !== "rewritten"
  const drafts: FakeFolder = {
    path: "Drafts",
    flags: ["\\Drafts"],
    messages: [
      ...(draft
        ? [
            {
              uid: 7,
              date: "2026-10-05T12:00:00Z",
              subject: "Proposal",
              from: "jane@example.com",
              ...(withId ? { messageId: "<d1@example.com>" } : {}),
              flags: ["\\Draft", "\\Seen", "$draftid:d1"],
              source: source(withId),
            },
          ]
        : []),
      ...(otherDeleted ? [oldLetter()] : []),
    ],
  }
  const sent: FakeFolder = {
    path: "Sent",
    flags: ["\\Sent"],
    specialUse: "\\Sent",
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
      },
    ],
  }
  const fake = fakeClient([inbox, drafts, sent], capabilities)
  const handlers: Record<string, Handler> = {}
  const server = {
    registerTool: vi.fn((name: string, _cfg: unknown, h: Handler) => {
      handlers[name] = h
    }),
  } as unknown as McpServer
  const sendMail = vi.fn(async (mail: { raw: Buffer }) => {
    // A server that files sent mail itself, as Gmail does.
    if (path === "server-filed") {
      sent.messages.push({
        uid: sent.messages.length + 1,
        date: "2026-10-05T12:01:00Z",
        subject: "Proposal",
        from: "jane@example.com",
        messageId: "<d1@example.com>",
        flags: ["\\Seen"],
        source: mail.raw.toString(),
      })
    }
    return { rejected: [] }
  })
  const smtp = { verify: vi.fn(async () => true), sendMail } as Smtp
  registerSendDraft(fake.imap, smtp, server, [0])
  registerReplyToMessage(fake.imap, smtp, server, [0])
  registerForwardMessage(fake.imap, smtp, server, [0])
  return {
    send: (draftId: string) => handlers.send_draft({ draftId }),
    /** send_draft as a restarted server has it: no memory of earlier sends. */
    sendAfterRestart: (draftId: string) => {
      registerSendDraft(fake.imap, smtp, server, [0])
      return handlers.send_draft({ draftId })
    },
    reply: () =>
      handlers.reply_to_message({ messageId: ORIGINAL_ID, text: "Yes." }),
    forward: () =>
      handlers.forward_message({
        messageId: ORIGINAL_ID,
        to: ["accountant@example.com"],
      }),
    list: () => listDrafts(fake.imap, z.object(listDraftsShape).parse({})),
    drafts,
    sent,
    sendMail,
    commands: fake.client.commands,
  }
}

type Setup = ReturnType<typeof setup>

const expunges = (t: Setup) => t.commands.filter((c) => /EXPUNGE/.test(c))
const other = (t: Setup) => t.drafts.messages.find((m) => m.uid === 3)
const sentDraft = (t: Setup) => t.drafts.messages.find((m) => m.uid !== 3)

function expectKept(t: Setup) {
  expect(expunges(t)).toEqual([])
  expect(other(t)?.flags).toEqual(["\\Seen", "\\Deleted"])
  expect(t.sendMail).toHaveBeenCalledTimes(1)
  expect(t.sent.messages).toHaveLength(1)
  const flags = sentDraft(t)?.flags ?? []
  expect(flags).toContain("\\Deleted")
  expect(flags).not.toContain("\\Draft")
  expect(flags).not.toContain("$sending")
}

beforeEach(() => {
  vi.stubEnv("IMAP_USERNAME", "jane@example.com")
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe("send_draft on a server without UIDPLUS or MOVE", () => {
  test.each<[string, Path]>([
    ["moved to Sent", "move"],
    ["rewritten (no Message-ID), appended to Sent", "rewritten"],
    ["filed in Sent by the server", "server-filed"],
  ])(
    "%s: leaves other \\Deleted messages in Drafts alone",
    async (_label, path) => {
      const t = setup(NO_UIDPLUS, { path })
      const result = await t.send("d1")

      expect(result.isError).toBeUndefined()
      expect(result.content[0].text).toContain(
        `The message is in Sent. ${KEPT}`,
      )
      expectKept(t)
      expect(t.sent.messages[0].flags).not.toContain("\\Deleted")
      expect(t.sent.messages[0].flags).not.toContain("$sending")

      // The draft is gone from list_drafts, and a repeat is refused.
      expect((await t.list()).content[0].text).not.toContain("Proposal")
      for (const again of [
        await t.send("d1"),
        await t.sendAfterRestart("d1"),
      ]) {
        expect(again.isError).toBe(true)
        expect(again.content[0].text).toContain("already been sent")
      }
      expect(t.sendMail).toHaveBeenCalledTimes(1)
    },
  )
})

describe("reply_to_message and forward_message without UIDPLUS or MOVE", () => {
  test.each([
    ["reply_to_message", (t: Setup) => t.reply()],
    ["forward_message", (t: Setup) => t.forward()],
  ])("%s keeps other \\Deleted messages in Drafts", async (_name, run) => {
    const t = setup(NO_UIDPLUS, { draft: false })
    const result = await run(t)

    expect(result.isError).toBeUndefined()
    const text = result.content[0].text
    expect(text).toContain("messageId: ")
    expect(text).toContain(KEPT)
    expectKept(t)
  })
})

describe("filing as before where an expunge takes only the draft", () => {
  test.each<[string, string[], Path, boolean, string]>([
    ["UIDPLUS", ["MOVE", "UIDPLUS", "OBJECTID"], "move", true, "MOVE"],
    [
      "UIDPLUS without MOVE",
      ["UIDPLUS", "OBJECTID"],
      "move",
      true,
      "UID EXPUNGE",
    ],
    [
      "UIDPLUS, rewritten",
      ["UIDPLUS", "OBJECTID"],
      "rewritten",
      true,
      "UID EXPUNGE",
    ],
    ["MOVE without UIDPLUS", ["MOVE", "OBJECTID"], "move", true, "MOVE"],
    ["no other \\Deleted message", NO_UIDPLUS, "move", false, "EXPUNGE"],
    [
      "no other \\Deleted message, server-filed",
      NO_UIDPLUS,
      "server-filed",
      false,
      "EXPUNGE",
    ],
  ])(
    "%s: the draft is removed",
    async (_label, caps, path, otherDeleted, cmd) => {
      const t = setup(caps, { path, otherDeleted })
      const result = await t.send("d1")

      expect(result.isError).toBeUndefined()
      expect(result.content[0].text).not.toContain(KEPT)
      expect(t.commands.some((c) => c.startsWith(`${cmd} Drafts`))).toBe(true)
      expect(sentDraft(t)).toBeUndefined()
      if (otherDeleted) expect(other(t)?.flags).toEqual(["\\Seen", "\\Deleted"])
      expect(t.sent.messages).toHaveLength(1)
    },
  )
})
