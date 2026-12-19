// send_draft: sends a draft, staged by create_draft or written in a mail app,
// over SMTP, and leaves one copy in Sent. Shaped like langmail-mcp's
// send_draft. The differences are in the description: on IMAP, delivery (SMTP) and filing (IMAP) are two steps,
// and the result carries no threadId, blobId or messageId.
//
// Three phases, so the shared IMAP connection is free while SMTP runs:
//   1. reserve: find the draft, mark it `$sending`, read its bytes;
//   2. deliver: hand the bytes to the SMTP server, without the Bcc header;
//   3. file: keep exactly one copy in Sent and none in Drafts, or the draft
//      marked deleted where removing it would take other messages too.

import { createHash, randomUUID } from "node:crypto"
import type { ImapFlow } from "imapflow"
import { simpleParser, type ParsedMail } from "mailparser"
import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"

import { preview } from "./create-draft.js"
import {
  appendKeepingKeywords,
  draftIdKeyword,
  draftIdOf,
  formatMailbox,
  mailboxesOf,
  openDraftsFolder,
  resolveDraft,
  type Mailbox,
} from "./drafts.js"
import {
  OUTWARD_DESTRUCTIVE,
  decodeMessageId,
  encodeMessageId,
  errorMessage,
  errorResult,
  examine,
  findPlace,
  messageId,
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
export const SENT_SEARCH_DELAYS_MS = [0, 500, 1000, 1500]

const NOTHING_SENT = "Nothing was sent."
export const CHECK_SMTP =
  "Ask the user to check the SMTP settings (SMTP_HOST, SMTP_PORT, SMTP_USE_SSL, SMTP_USERNAME, SMTP_PASSWORD)"
export const CHECK_SENT =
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
      "The draft to send: the draftId create_draft or update_draft returned — edits do not change it — or one list_drafts or get_draft shows. A draft the user wrote in their mail app gets a new draftId each time the app saves it again.",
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
  "It takes the draftId create_draft returned, or the one list_drafts or get_draft shows, also for a draft the user wrote in their mail app; that draft gets a new draftId each time the app saves it again, so take its id from list_drafts just before sending. " +
  "Use it only once the user has reviewed this draft and asked for it to be sent; to write a message without sending it, use create_draft. " +
  "On IMAP, sending is two steps: the SMTP server delivers the message, then this server leaves one copy in Sent and removes the draft from Drafts, or marks it deleted where removing it would also remove other messages marked deleted there. If the second step fails, the result says the message went out anyway and must not be sent again. " +
  "A second send of the same draft is refused, and a repeat with the same idempotencyKey returns the first answer. Recipients on Bcc get the message without seeing each other. " +
  "Returns the sender, recipients, subject and a preview of the body."

/** What phase 1 hands on. */
export interface Reserved {
  draftsPath: string
  uid: number
  /** The `$draftid:` keyword that marks the draft and its copy in Sent. */
  keyword: string
  /** Whether this call added `keyword` to the draft (a mail-app draft). */
  stamped: boolean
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

/**
 * The id that marks a draft written in a mail app, and its copy in Sent,
 * once send_draft took it: derived from its `u.` id, so a repeat call after
 * a restart finds it, and a token as a keyword needs. The id is spelled as
 * list_drafts spells it, so another spelling of it gets the same stamp.
 */
export function sendStamp(draftId: string): string {
  const ref = decodeMessageId(draftId)
  const id = ref ? encodeMessageId(ref) : draftId
  return `u-${createHash("sha256").update(id).digest("base64url").slice(0, 32)}`
}

const isDraftIdKeyword = (flag: string) =>
  flag.toLowerCase().startsWith("$draftid:")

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
  // A draft a mail app wrote has a `u.` id (its folder, UIDVALIDITY and UID).
  const byUid = decodeMessageId(draftId)?.kind === "uid"
  const uid = await resolveDraft(client, folder, draftId)
  if (uid === undefined) {
    const keyword = draftIdKeyword(byUid ? sendStamp(draftId) : draftId)
    if (await inSent(client, keyword)) return alreadySent(draftId)
    return errorResult(
      byUid
        ? `${draftId} is no longer in Drafts: the mail app may have saved the draft again, which gives it a new draftId, or it was sent or deleted. ${NOTHING_SENT} Call list_drafts for the draft's current draftId.`
        : `Draft not found: ${draftId}. ${NOTHING_SENT} Pass the draftId create_draft returned, or find the draft with list_drafts.`,
    )
  }
  const msg = await client.fetchOne(
    String(uid),
    { source: true, flags: true },
    { uid: true },
  )
  if (!msg || !msg.source) {
    return errorResult(
      `Draft not found: ${draftId}. ${NOTHING_SENT} Find the draft with list_drafts.`,
    )
  }
  const flags = msg.flags ?? new Set<string>()
  if (flags.has(SENDING_KEYWORD)) {
    return errorResult(
      `An earlier send of ${draftId} failed without saying whether the message went out, or is still running elsewhere, so it was NOT sent again. ${CHECK_SENT}; if it never went out, the user can send the draft from their mail app.`,
    )
  }
  // Some mail apps save drafts without \Draft, so only a draft that carried
  // a draft id before this call counts as sent without it.
  if (!flags.has("\\Draft") && [...flags].some(isDraftIdKeyword)) {
    return alreadySent(draftId)
  }
  // The keyword the draft carries, or else the stamp this call adds.
  let keyword = draftIdKeyword(draftId)
  let stamped = false
  if (byUid) {
    const ownId = draftIdOf({ uid, flags }, folder)
    stamped = decodeMessageId(ownId)?.kind === "uid"
    keyword = draftIdKeyword(stamped ? sendStamp(draftId) : ownId)
  }

  const parsed = await simpleParser(msg.source)
  const [from] = mailboxesOf(parsed.from)
  if (!from) {
    return errorResult(
      `Draft ${draftId} has no sender address, so it cannot be sent. ${NOTHING_SENT} Ask the user to add a sender to the draft in their mail app, or stage a new message with create_draft, which sets the sender.`,
    )
  }
  const recipients = [
    ...mailboxesOf(parsed.to),
    ...mailboxesOf(parsed.cc),
    ...mailboxesOf(parsed.bcc),
  ].map((m) => m.address)
  if (recipients.length === 0) {
    return errorResult(
      `Draft ${draftId} has no recipients, so it cannot be sent. ${NOTHING_SENT} Ask the user to add recipients to the draft in their mail app, or stage a new message with create_draft and pass to, cc or bcc.`,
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

  // The stamp goes into the same store as `$sending`, so a repeat finds it.
  // A server that refuses the stamp (iCloud refuses its colon) refuses the
  // whole store: `$sending` alone, and the in-process record holds.
  const stored = await client.messageFlagsAdd(
    String(uid),
    stamped ? [SENDING_KEYWORD, keyword] : [SENDING_KEYWORD],
    { uid: true },
  )
  if (!stored && stamped) {
    stamped = false
    await client.messageFlagsAdd(String(uid), [SENDING_KEYWORD], { uid: true })
  }
  return {
    draftsPath,
    uid,
    keyword,
    stamped,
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

/** Phase 3's outcome: the note for the result, and where the message now is. */
interface Filed {
  note: string
  /** The id of the copy in Sent, or in Drafts without a Sent folder. */
  id?: string
  /** Whether that copy is in Sent. */
  inSent: boolean
  /** Why the draft is still in Drafts, marked deleted, when it is. */
  kept?: string
}

const KEPT_NOTE =
  "The draft is marked deleted in Drafts instead of removed, because removing it would also have removed the other messages marked deleted there."

/**
 * Whether removing this draft would take other messages with it: without
 * UIDPLUS imapflow's expunge is a plain EXPUNGE, which removes every message
 * marked \Deleted in the open folder (Drafts, here).
 */
async function othersDeleted(client: ImapFlow, uid: number): Promise<boolean> {
  if (client.capabilities.has("UIDPLUS")) return false
  const deleted = await client.search({ deleted: true }, { uid: true })
  return Boolean(deleted && deleted.some((other) => other !== uid))
}

/**
 * Takes a sent draft out of Drafts without an expunge: it is no longer a
 * draft, and the mail app removes it when it next compacts the folder.
 */
async function markSent(client: ImapFlow, uid: string): Promise<void> {
  await client.messageFlagsRemove(uid, ["\\Draft", SENDING_KEYWORD], {
    uid: true,
  })
  await client.messageFlagsAdd(uid, ["\\Deleted"], { uid: true })
}

/**
 * The message id of the copy in `path` with this Message-ID (or UID), or
 * undefined when it cannot be found: the id is a convenience, never a
 * reason to report a sent message as failed.
 */
async function copyId(
  client: ImapFlow,
  path: string,
  headerId: string,
  uid?: number,
): Promise<string | undefined> {
  try {
    const opened = await client.mailboxOpen(path, { readOnly: true })
    const [found] =
      uid !== undefined
        ? [uid]
        : (await client.search(
            { header: { "message-id": headerId } },
            { uid: true },
          )) || []
    if (found === undefined) return undefined
    const msg = await client.fetchOne(
      String(found),
      { uid: true, emailId: true },
      { uid: true },
    )
    if (!msg) return undefined
    return messageId(
      { uid: msg.uid, emailId: msg.emailId },
      path,
      opened.uidValidity,
    )
  } catch {
    return undefined
  }
}

/** Phase 3: one copy in Sent, none in Drafts. */
async function file(
  client: ImapFlow,
  r: Reserved,
  draftId: string,
  delays: number[],
): Promise<Filed> {
  const { keyword } = r
  const uid = String(r.uid)
  const sent = findPlace(await selectableFolders(client), "Sent")
  if (!sent) {
    await client.mailboxOpen(r.draftsPath)
    await client.messageFlagsRemove(uid, ["\\Draft", SENDING_KEYWORD], {
      uid: true,
    })
    return {
      note: "This account has no Sent folder, so the message stays in Drafts, no longer marked as a draft.",
      id: await copyId(client, r.draftsPath, r.messageId, r.uid),
      inSent: false,
    }
  }

  // A server that files sent mail itself (Gmail) has its copy in Sent by now,
  // or within a few seconds.
  let filed: number | undefined
  let kept: boolean
  for (const delay of delays) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    await client.mailboxOpen(sent.path, { readOnly: true })
    await client.noop()
    const uids = await client.search(
      { header: { "message-id": r.messageId } },
      { uid: true },
    )
    if (uids && uids.length) {
      filed = uids[0]
      break
    }
  }

  if (filed !== undefined) {
    // Tag the server's copy, so a repeat call finds the draft already sent.
    try {
      await client.mailboxOpen(sent.path)
      await client.messageFlagsAdd(String(filed), [keyword], { uid: true })
    } catch {
      // A server that keeps no keywords: the in-process record still holds.
    }
    await client.mailboxOpen(r.draftsPath)
    kept = await othersDeleted(client, r.uid)
    if (kept) await markSent(client, uid)
    else await client.messageDelete(uid, { uid: true })
  } else {
    await client.mailboxOpen(r.draftsPath)
    kept = await othersDeleted(client, r.uid)
    if (r.rewritten) {
      await appendKeepingKeywords(client, sent.path, r.raw, ["\\Seen", keyword])
      if (kept) await markSent(client, uid)
      else await client.messageDelete(uid, { uid: true })
    } else {
      await client.messageFlagsRemove(uid, ["\\Draft", SENDING_KEYWORD], {
        uid: true,
      })
      // Without MOVE, imapflow moves by COPY and an expunge; copy here and
      // leave out the expunge.
      kept &&= !client.capabilities.has("MOVE")
      if (kept) {
        const copied = await client.messageCopy(uid, sent.path, { uid: true })
        if (!copied)
          throw new Error(`the server refused to copy it to ${sent.path}`)
        await client.messageFlagsAdd(uid, ["\\Deleted"], { uid: true })
      } else {
        const moved = await client.messageMove(uid, sent.path, { uid: true })
        if (!moved)
          throw new Error(`the server refused to move it to ${sent.path}`)
      }
    }
  }
  return {
    note: kept
      ? `The message is in Sent. ${KEPT_NOTE}`
      : "The message is in Sent.",
    id: await copyId(client, sent.path, r.messageId, filed),
    inSent: true,
    ...(kept ? { kept: KEPT_NOTE } : {}),
  }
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

/** How a failed send is worded: send_draft's own, or a composing tool's. */
export interface Wording {
  /** The SMTP server refused; `cleared` when the draft can be sent again. */
  refused: (draftId: string, err: unknown, cleared: boolean) => string
  /** The answer was lost after the hand-over: it may have gone out. */
  lost: (draftId: string, err: unknown) => string
}

const DRAFT_WORDING: Wording = {
  refused: refusedText,
  lost: (draftId, err) =>
    `${draftId} was handed to the SMTP server, but the answer was lost (${errorMessage(err)}), so it may already have gone out. Do NOT send it again: ${CHECK_SENT}. send_draft will not send this draft again.`,
}

/** A send that went out: what was sent, and where it was filed. */
export interface Delivered {
  reserved: Reserved
  rejected: string[]
  /** Where the message is, or undefined when filing it failed. */
  filed?: Filed
  /** Why filing failed, when it did. */
  filingError?: unknown
}

/** A send that did not go out, or may have. */
export interface Failed {
  failed: ToolResult
  /** The message may have gone out: it must not be sent again. */
  maybeSent: boolean
}

export interface DeliverOptions {
  delays?: number[]
  wording?: Wording
  /** The SMTP server was checked just before: skip the check. */
  verified?: boolean
}

export type SendState = { inFlight: Set<string>; sent: Set<string> }

/**
 * Sends one staged draft and files it. State that outlives a call lives in
 * `state`.
 */
export async function deliver(
  imap: Imap,
  smtp: Smtp,
  draftId: string,
  state: SendState,
  {
    delays = SENT_SEARCH_DELAYS_MS,
    wording = DRAFT_WORDING,
    verified = false,
  }: DeliverOptions = {},
): Promise<Delivered | Failed> {
  const fail = (failed: ToolResult, maybeSent = false): Failed => ({
    failed,
    maybeSent,
  })
  if (state.sent.has(draftId)) return fail(alreadySent(draftId))
  if (state.inFlight.has(draftId)) {
    return fail(
      errorResult(
        `A send of ${draftId} is already in progress. Nothing was sent by this call. Wait for its answer; it says whether the message went out.`,
      ),
    )
  }
  state.inFlight.add(draftId)
  try {
    // Connection and login problems, such as a wrong port or password, are
    // found here, before the draft is marked, so they never lock it.
    if (!verified) {
      try {
        await smtp.verify()
      } catch (err) {
        return fail(
          errorResult(
            `Cannot reach the SMTP server to send ${draftId} (${errorMessage(err)}). Nothing was sent; it is still a draft. ${CHECK_SMTP}, then call send_draft again.`,
          ),
        )
      }
    }

    const reserved = await imap((client) => reserve(client, draftId))
    if (isResult(reserved)) return fail(reserved)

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
          // Without the stamp, the draft keeps the draftId it was sent by.
          return client.messageFlagsRemove(
            String(reserved.uid),
            reserved.stamped
              ? [SENDING_KEYWORD, reserved.keyword]
              : [SENDING_KEYWORD],
            { uid: true },
          )
        }).catch(() => false)
        return fail(errorResult(wording.refused(draftId, err, cleared)))
      }
      return fail(errorResult(wording.lost(draftId, err)), true)
    }

    state.sent.add(draftId)
    try {
      const filed = await imap((client) =>
        file(client, reserved, draftId, delays),
      )
      return { reserved, rejected, filed }
    } catch (filingError) {
      return { reserved, rejected, filingError }
    }
  } finally {
    state.inFlight.delete(draftId)
  }
}

/** The line a result carries when the message went out but filing failed. */
export const filingFailedNote = (err: unknown) =>
  `The message went out, but filing it failed (${errorMessage(err)}): it may still look like an unsent draft in Drafts. Do NOT send it again.`

/** Sends one draft. State that outlives a call lives in `state`. */
export async function sendDraft(
  imap: Imap,
  smtp: Smtp,
  args: SendDraftArgs,
  state: SendState,
  delays: number[] = SENT_SEARCH_DELAYS_MS,
): Promise<ToolResult> {
  const outcome = await deliver(imap, smtp, args.draftId, state, { delays })
  if ("failed" in outcome) return outcome.failed
  const { reserved, rejected, filed, filingError } = outcome
  if (!filed) {
    return errorResult(
      summary(reserved, [filingFailedNote(filingError)], rejected),
    )
  }
  return textResult(summary(reserved, [filed.note], rejected))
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
