// send_draft: sends a draft create_draft staged, over SMTP, and leaves one
// copy in Sent. Shaped like langmail-mcp's send_draft. The differences are in
// the description: on IMAP, delivery (SMTP) and filing (IMAP) are two steps,
// and the result carries no threadId, blobId or messageId.
//
// Three phases, so the shared IMAP connection is free while SMTP runs:
//   1. reserve: find the draft, mark it `$sending`, read its bytes;
//   2. deliver: hand the bytes to the SMTP server, without the Bcc header;
//   3. file: keep exactly one copy in Sent and none in Drafts.

import { randomUUID } from "node:crypto"
import type { ImapFlow } from "imapflow"
import { simpleParser, type ParsedMail } from "mailparser"
import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"

import { preview } from "./create-draft.js"
import {
  draftIdKeyword,
  formatMailbox,
  mailboxesOf,
  openDraftsFolder,
  resolveDraft,
  type Mailbox,
} from "./drafts.js"
import {
  OUTWARD_DESTRUCTIVE,
  errorMessage,
  errorResult,
  examine,
  findPlace,
  selectableFolders,
  textResult,
  type Imap,
  type ToolResult,
} from "./imap.js"

/** Set on a draft while it is being sent; kept when the outcome is unknown. */
export const SENDING_KEYWORD = "$sending"

const IDEMPOTENCY_TTL_MS = 15 * 60 * 1000

/**
 * Waits before each search of Sent for a copy the server filed itself
 * (Gmail does): about three seconds in all.
 */
const SENT_SEARCH_DELAYS_MS = [0, 500, 1000, 1500]

const NOTHING_SENT = "Nothing was sent."
const CHECK_SENT =
  'Check whether it arrived with search_emails (mailbox: "Sent") or ask the user'

/** The SMTP transport, as much of nodemailer's as send_draft uses. */
export interface Smtp {
  /** Connects and logs in, then hangs up; rejects when either fails. */
  verify(): Promise<unknown>
  sendMail(mail: {
    envelope: { from: string; to: string[] }
    raw: Buffer
  }): Promise<{ rejected?: unknown[] }>
}

export const sendDraftShape = {
  draftId: z
    .string()
    .min(1)
    .describe(
      "The draft to send: the draftId create_draft or list_drafts returned.",
    ),
  idempotencyKey: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Client-chosen key that makes the call safe to retry: a repeat with the same key within 15 minutes returns the first call's answer instead of sending again. Keys are this tool's own: reusing a create_draft key here is not a retry.",
    ),
}

type SendDraftArgs = z.infer<z.ZodObject<typeof sendDraftShape>>

export const SEND_DRAFT_DESCRIPTION =
  "Send a draft from the user's Drafts folder: this delivers it to its recipients and cannot be undone. " +
  "Use it only once the user has reviewed this draft and asked for it to be sent; to write a message without sending it, use create_draft. " +
  "It takes the draftId create_draft returned, or one from list_drafts for any draft in the Drafts folder, the user's own included; before sending a draft the agent did not write, read it with get_draft. " +
  "On IMAP, sending is two steps: the SMTP server delivers the message, then this server leaves one copy in Sent and removes the draft from Drafts. If the second step fails, the result says the message went out anyway and must not be sent again. " +
  "A second send of the same draft is refused, and a repeat with the same idempotencyKey returns the first answer. Recipients on Bcc get the message without seeing each other. " +
  "Returns the sender, recipients, subject and a preview of the body."

/** What phase 1 hands on. */
interface Reserved {
  draftsPath: string
  uid: number
  /** The bytes as they go out and into Sent, Bcc header included. */
  raw: Buffer
  /** Whether `raw` differs from the draft (a Message-ID was added). */
  rewritten: boolean
  messageId: string
  parsed: ParsedMail
  from: Mailbox
  recipients: string[]
}

/** Removes a header, with its folded lines, from the message's header block. */
export function withoutHeader(raw: Buffer, name: string): Buffer {
  const text = raw.toString("latin1")
  // The header block ends with the line break before the first empty line.
  const split = text.search(/\n(?=\r?\n)/) + 1
  const head = split ? text.slice(0, split) : text
  const pattern = new RegExp(`^${name}:`, "i")
  let dropping = false
  const kept = head.split(/(?<=\n)/).filter((line) => {
    if (!/^[ \t]/.test(line)) dropping = pattern.test(line)
    return !dropping
  })
  return Buffer.from(kept.join("") + (split ? text.slice(split) : ""), "latin1")
}

/** Phase 1: the draft, marked `$sending`, or a refusal. */
async function reserve(
  client: ImapFlow,
  draftId: string,
): Promise<Reserved | ToolResult> {
  const folder = await openDraftsFolder(client)
  if (!folder) {
    return errorResult(
      `This account has no Drafts folder, so the draft cannot be sent. ${NOTHING_SENT}`,
    )
  }
  const draftsPath = folder.path
  const keyword = draftIdKeyword(draftId)
  const uid = await resolveDraft(client, folder, draftId)
  if (uid === undefined) {
    if (await inSent(client, keyword)) return alreadySent(draftId)
    return errorResult(
      `Draft not found: ${draftId}. ${NOTHING_SENT} Find it with list_drafts.`,
    )
  }
  const msg = await client.fetchOne(
    String(uid),
    { source: true, flags: true },
    { uid: true },
  )
  if (!msg || !msg.source) {
    return errorResult(
      `Draft not found: ${draftId}. ${NOTHING_SENT} Find it with list_drafts.`,
    )
  }
  const flags = msg.flags ?? new Set<string>()
  if (flags.has(SENDING_KEYWORD)) {
    return errorResult(
      `An earlier send of ${draftId} failed without saying whether the message went out, or is still running elsewhere, so it was NOT sent again. ${CHECK_SENT}; if it never went out, the user can send the draft from their mail app.`,
    )
  }
  // create_draft marks its drafts \Draft and a send clears it; a mail app
  // may not mark its own drafts at all.
  if (flags.has(keyword) && !flags.has("\\Draft")) return alreadySent(draftId)

  const parsed = await simpleParser(msg.source)
  const [from] = mailboxesOf(parsed.from)
  if (!from) {
    return errorResult(
      `Draft ${draftId} has no sender address, so it cannot be sent. ${NOTHING_SENT} Stage it again with create_draft, which sets the sender.`,
    )
  }
  const recipients = [
    ...mailboxesOf(parsed.to),
    ...mailboxesOf(parsed.cc),
    ...mailboxesOf(parsed.bcc),
  ].map((m) => m.address)
  if (recipients.length === 0) {
    return errorResult(
      `Draft ${draftId} has no recipients, so it cannot be sent. ${NOTHING_SENT} Stage it again with create_draft and pass to, cc or bcc.`,
    )
  }

  // A draft from a mail app may have no Message-ID, without which its copy
  // in Sent cannot be found: it gets one, and these bytes are then appended
  // to Sent instead of the draft being moved there.
  let raw: Buffer = msg.source
  let messageId = parsed.messageId
  const rewritten = !messageId
  if (!messageId) {
    const domain = from.address.split("@")[1] ?? "localhost"
    messageId = `<${randomUUID()}@${domain}>`
    raw = Buffer.concat([Buffer.from(`Message-ID: ${messageId}\r\n`), raw])
  }

  await client.messageFlagsAdd(String(uid), [SENDING_KEYWORD], { uid: true })
  return {
    draftsPath,
    uid,
    raw,
    rewritten,
    messageId,
    parsed,
    from,
    recipients,
  }
}

/** Whether Sent holds a message with this keyword: a draft sent before. */
async function inSent(client: ImapFlow, keyword: string): Promise<boolean> {
  const sent = findPlace(await selectableFolders(client), "Sent")
  if (!sent || !(await examine(client, sent.path))) return false
  const uids = await client.search({ keyword }, { uid: true })
  return Boolean(uids && uids.length)
}

const alreadySent = (draftId: string) =>
  errorResult(
    `${draftId} is no longer a draft: it has already been sent. Nothing was sent again. Find it with search_emails (mailbox: "Sent").`,
  )

/**
 * Whether a failed send certainly did not hand the message over: the server
 * answered with a refusal, or the connection timed out before the session
 * started. A dropped connection or a timeout later on may have come after
 * the server took the message. Connection and login problems show up
 * earlier, in the check before the send (`verify`).
 */
function nothingDelivered(err: unknown): boolean {
  const e = err as { responseCode?: unknown; timeoutType?: unknown }
  if (typeof e.responseCode === "number") return true
  return ["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT"].includes(
    String(e.timeoutType),
  )
}

const refusedText = (draftId: string, err: unknown, cleared: boolean) =>
  cleared
    ? `The SMTP server refused to send ${draftId} (${errorMessage(err)}). Nothing was sent; it is still a draft. Ask the user to check the SMTP settings or the recipients, then call send_draft again.`
    : `The SMTP server refused to send ${draftId} (${errorMessage(err)}). Nothing was sent, but the draft could not be unlocked, so send_draft will not send it: the user can send it from their mail app.`

/** Phase 3: one copy in Sent, none in Drafts. Returns the note for the result. */
async function file(
  imap: Imap,
  r: Reserved,
  draftId: string,
  delays: number[],
): Promise<string> {
  const keyword = draftIdKeyword(draftId)
  const uid = String(r.uid)
  const sent = await imap(async (client) =>
    findPlace(await selectableFolders(client), "Sent"),
  )
  if (!sent) {
    return imap(async (client) => {
      await client.mailboxOpen(r.draftsPath)
      await markSent(client, uid, keyword)
      return "This account has no Sent folder, so the message stays in Drafts, no longer marked as a draft."
    })
  }

  // A server that files sent mail itself (Gmail) has its copy in Sent by now,
  // or within a few seconds. The waits run outside the shared connection,
  // so other tool calls go ahead meanwhile.
  let filed: number | undefined
  for (const delay of delays) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    filed = await imap(async (client) => {
      await client.mailboxOpen(sent.path, { readOnly: true })
      await client.noop()
      const uids = await client.search(
        { header: { "message-id": r.messageId } },
        { uid: true },
      )
      return uids && uids.length ? uids[0] : undefined
    })
    if (filed !== undefined) break
  }
  return imap((client) => moveOrDrop(client, r, sent.path, keyword, filed))
}

/**
 * Marks the draft at `uid` in the open folder as sent: no longer `\Draft`
 * or `$sending`, and tagged with its id, so a repeat call finds it sent,
 * also for a draft from a mail app that had no `$draftid:` keyword.
 */
async function markSent(client: ImapFlow, uid: string, keyword: string) {
  await client.messageFlagsAdd(uid, [keyword], { uid: true })
  await client.messageFlagsRemove(uid, ["\\Draft", SENDING_KEYWORD], {
    uid: true,
  })
}

/**
 * Keeps the server's own copy `filed` and drops the draft, or else puts
 * the draft (or the rewritten bytes) into Sent.
 */
async function moveOrDrop(
  client: ImapFlow,
  r: Reserved,
  sentPath: string,
  keyword: string,
  filed: number | undefined,
): Promise<string> {
  const uid = String(r.uid)
  if (filed !== undefined) {
    // Tag the server's copy, so a repeat call finds the draft already sent.
    try {
      await client.mailboxOpen(sentPath)
      await client.messageFlagsAdd(String(filed), [keyword], { uid: true })
    } catch {
      // A server that keeps no keywords: the in-process record still holds.
    }
    await client.mailboxOpen(r.draftsPath)
    await client.messageDelete(uid, { uid: true })
    return "The message is in Sent."
  }

  await client.mailboxOpen(r.draftsPath)
  if (r.rewritten) {
    await client.append(sentPath, r.raw, ["\\Seen", keyword])
    await client.messageDelete(uid, { uid: true })
  } else {
    await markSent(client, uid, keyword)
    const moved = await client.messageMove(uid, sentPath, { uid: true })
    if (!moved) throw new Error(`the server refused to move it to ${sentPath}`)
  }
  return "The message is in Sent."
}

function summary(r: Reserved, notes: string[], rejected: string[]): string {
  const p = r.parsed
  const list = (field: ParsedMail["to"]) =>
    mailboxesOf(field).map(formatMailbox).join(", ")
  const to = list(p.to)
  const cc = list(p.cc)
  const bcc = list(p.bcc)
  const files = p.attachments
    .filter((a) => !a.related)
    .map((a) => a.filename || "(unnamed)")
  const text = p.text?.trim()
    ? p.text
    : typeof p.html === "string"
      ? p.html.replace(/<[^>]*>/g, " ")
      : ""
  return [
    "Sent.",
    `from: ${formatMailbox(r.from)}`,
    ...(to ? [`to: ${to}`] : []),
    ...(cc ? [`cc: ${cc}`] : []),
    ...(bcc ? [`bcc: ${bcc}`] : []),
    `subject: ${p.subject ?? ""}`,
    ...(p.inReplyTo
      ? [
          "threading: In-Reply-To/References set — this message continues an existing conversation",
        ]
      : []),
    ...(files.length ? [`attachments: ${files.join(", ")}`] : []),
    `body (${p.text?.trim() ? "text" : "html"}): ${preview(text)}`,
    ...(rejected.length
      ? [`not accepted by the SMTP server: ${rejected.join(", ")}`]
      : []),
    ...notes,
  ].join("\n")
}

const isResult = (x: unknown): x is ToolResult =>
  typeof x === "object" && x !== null && "content" in x

/** Sends one draft. State that outlives a call lives in `state`. */
export async function sendDraft(
  imap: Imap,
  smtp: Smtp,
  args: SendDraftArgs,
  state: { inFlight: Set<string>; sent: Set<string> },
  delays: number[] = SENT_SEARCH_DELAYS_MS,
): Promise<ToolResult> {
  const { draftId } = args
  if (state.sent.has(draftId)) return alreadySent(draftId)
  if (state.inFlight.has(draftId)) {
    return errorResult(
      `A send of ${draftId} is already in progress. Nothing was sent by this call. Wait for its answer; it says whether the message went out.`,
    )
  }
  state.inFlight.add(draftId)
  try {
    // Connection and login problems, such as a wrong port or password, are
    // found here, before the draft is marked, so they never lock it.
    try {
      await smtp.verify()
    } catch (err) {
      return errorResult(
        `Cannot reach the SMTP server to send ${draftId} (${errorMessage(err)}). Nothing was sent; it is still a draft. Ask the user to check the SMTP settings (SMTP_HOST, SMTP_PORT, SMTP_USE_SSL, SMTP_USERNAME, SMTP_PASSWORD), then call send_draft again.`,
      )
    }

    const reserved = await imap((client) => reserve(client, draftId))
    if (isResult(reserved)) return reserved

    let rejected: string[] = []
    try {
      const info = await smtp.sendMail({
        envelope: { from: reserved.from.address, to: reserved.recipients },
        raw: withoutHeader(reserved.raw, "Bcc"),
      })
      rejected = (info.rejected ?? []).map((a) =>
        typeof a === "string"
          ? a
          : String((a as { address?: unknown }).address),
      )
    } catch (err) {
      if (nothingDelivered(err)) {
        const cleared = await imap(async (client) => {
          await client.mailboxOpen(reserved.draftsPath)
          return client.messageFlagsRemove(
            String(reserved.uid),
            [SENDING_KEYWORD],
            { uid: true },
          )
        }).catch(() => false)
        return errorResult(refusedText(draftId, err, cleared))
      }
      return errorResult(
        `${draftId} was handed to the SMTP server, but the answer was lost (${errorMessage(err)}), so it may already have gone out. Do NOT send it again: ${CHECK_SENT}. send_draft will not send this draft again.`,
      )
    }

    state.sent.add(draftId)
    try {
      const note = await file(imap, reserved, draftId, delays)
      return textResult(summary(reserved, [note], rejected))
    } catch (err) {
      return errorResult(
        summary(
          reserved,
          [
            `The message went out, but filing it failed (${errorMessage(err)}): it may still look like an unsent draft in Drafts. Do NOT send it again.`,
          ],
          rejected,
        ),
      )
    }
  } finally {
    state.inFlight.delete(draftId)
  }
}

/** Registers send_draft, delivering through `smtp`. */
export function registerSendDraft(
  imap: Imap,
  smtp: Smtp,
  server: McpServer,
  delays: number[] = SENT_SEARCH_DELAYS_MS,
) {
  const answered = new Map<string, { at: number; result: ToolResult }>()
  const state = { inFlight: new Set<string>(), sent: new Set<string>() }
  server.registerTool(
    "send_draft",
    {
      title: "Send draft",
      description: SEND_DRAFT_DESCRIPTION,
      inputSchema: z.object(sendDraftShape),
      annotations: OUTWARD_DESTRUCTIVE,
    },
    async (args) => {
      const now = Date.now()
      for (const [key, entry] of answered) {
        if (now - entry.at > IDEMPOTENCY_TTL_MS) answered.delete(key)
      }
      const key = args.idempotencyKey
      const earlier = key === undefined ? undefined : answered.get(key)
      if (earlier) return earlier.result
      const result = await sendDraft(imap, smtp, args, state, delays)
      // Once the message went out, the answer is final, even an error that
      // says filing it failed: a retry gets that answer again.
      if (
        key !== undefined &&
        (!result.isError || state.sent.has(args.draftId))
      ) {
        answered.set(key, { at: now, result })
      }
      return result
    },
  )
}
