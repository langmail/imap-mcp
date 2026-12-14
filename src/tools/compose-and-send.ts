// What reply_to_message and forward_message share: compose the message with
// create_draft's code into Drafts, then send that draft with send_draft's.
// So a reply or forward is exactly what create_draft stages, and it is
// delivered and filed exactly as send_draft does it. A send that fails
// leaves the draft behind, and the error names it.

import type { ParsedMail } from "mailparser"

import { preview, stageDraft, type CreateDraftArgs } from "./create-draft.js"
import { formatMailbox, mailboxesOf } from "./drafts.js"
import {
  errorMessage,
  errorResult,
  formatAttachmentLine,
  textResult,
  type Imap,
  type ToolResult,
} from "./imap.js"
import {
  CHECK_SENT,
  CHECK_SMTP,
  SENT_SEARCH_DELAYS_MS,
  deliver,
  filingFailedNote,
  type Delivered,
  type Failed,
  type SendState,
  type Smtp,
} from "./send-draft.js"

const NOTHING_SENT = "Nothing was sent."
const EMAIL = /^[^\s@<>]+@[^\s@<>]+$/
export const IDEMPOTENCY_TTL_MS = 15 * 60 * 1000

/** Which of the two tools is sending. */
export interface Kind {
  tool: "reply_to_message" | "forward_message"
  /** "reply" or "forward", as the texts name the message. */
  noun: string
}

/** State that outlives a call, per tool. */
export interface ComposeState {
  /** send_draft's bookkeeping for the drafts this tool stages. */
  send: SendState
  /** Originals a send of this tool is running for. */
  inFlight: Set<string>
  /** Originals whose send may have gone out without an answer. */
  uncertain: Set<string>
}

export const newComposeState = (): ComposeState => ({
  send: { inFlight: new Set(), sent: new Set() },
  inFlight: new Set(),
  uncertain: new Set(),
})

const Noun = (noun: string) => noun[0].toUpperCase() + noun.slice(1)

/** The result's lines about the message: langmail-mcp's shape. */
function messageLines(p: ParsedMail): string[] {
  const list = (field: ParsedMail["to"]) =>
    mailboxesOf(field).map(formatMailbox).join(", ")
  const [from] = mailboxesOf(p.from)
  const to = list(p.to)
  const cc = list(p.cc)
  const bcc = list(p.bcc)
  const hasText = Boolean(p.text?.trim())
  const hasHtml = typeof p.html === "string" && p.html.length > 0
  const text = hasText
    ? p.text!
    : hasHtml
      ? (p.html as string).replace(/<[^>]*>/g, " ")
      : ""
  const kinds = [hasText && "text", hasHtml && "html"].filter(Boolean)
  const files = p.attachments
  return [
    ...(from ? [`from: ${formatMailbox(from)}`] : []),
    ...(to ? [`to: ${to}`] : []),
    ...(cc ? [`cc: ${cc}`] : []),
    ...(bcc ? [`bcc: ${bcc}`] : []),
    `subject: ${p.subject ?? ""}`,
    ...(p.inReplyTo
      ? [
          "threading: In-Reply-To/References set — this message continues an existing conversation",
        ]
      : []),
    `body (${kinds.length ? kinds.join(" + ") : "text"}): ${preview(text)}`,
    ...(files.length
      ? [
          `attachments (${files.length}):`,
          ...files.map(
            (a, i) =>
              `  ${formatAttachmentLine(i + 1, {
                name: a.filename || "(unnamed)",
                type: a.contentType,
                size: a.size,
                inline: Boolean(a.related),
              })}`,
          ),
        ]
      : []),
  ]
}

function sentResult(kind: Kind, d: Delivered, notes: string[]): ToolResult {
  const rejected = d.rejected.length
    ? [`not accepted by the SMTP server: ${d.rejected.join(", ")}`]
    : []
  if (!d.filed) {
    return errorResult(
      [
        `${Noun(kind.noun)} sent.`,
        ...messageLines(d.reserved.parsed),
        ...rejected,
        ...notes,
        filingFailedNote(d.filingError),
      ].join("\n"),
    )
  }
  const { id, inSent, note, kept } = d.filed
  return textResult(
    [
      `${Noun(kind.noun)} sent.`,
      ...(id ? [`messageId: ${id}`] : []),
      ...messageLines(d.reserved.parsed),
      ...rejected,
      ...notes,
      id && inSent
        ? "The message is in Sent — read it back with get_email using the messageId above."
        : note,
      ...(id && inSent && kept ? [kept] : []),
    ].join("\n"),
  )
}

/** A tool's answer, and whether it is final: the message went out, or may have. */
export interface Answer {
  result: ToolResult
  final: boolean
}

/**
 * Composes the message `args` describe into Drafts and sends it. `original`
 * is the id of the message replied to or forwarded.
 */
export async function composeAndSend(
  imap: Imap,
  smtp: Smtp,
  kind: Kind,
  original: string,
  args: CreateDraftArgs,
  state: ComposeState,
  delays: number[] = SENT_SEARCH_DELAYS_MS,
): Promise<Answer> {
  let final = false
  const result = await send()
  return { result, final }

  async function send(): Promise<ToolResult> {
    const { noun, tool } = kind
    if (state.uncertain.has(original)) {
      return errorResult(
        `An earlier ${noun} ${noun === "reply" ? "to" : "of"} ${original} went out or may have, without a clean answer, so this one was NOT sent, to keep it from going out twice. ${CHECK_SENT}.`,
      )
    }
    if (state.inFlight.has(original)) {
      return errorResult(
        `A ${noun} ${noun === "reply" ? "to" : "of"} ${original} is already in progress. Nothing was sent by this call. Wait for its answer; it says whether the message went out.`,
      )
    }
    // Neither tool takes `from`: without an address in IMAP_USERNAME, the
    // draft would have no sender and could never be sent.
    if (!EMAIL.test((process.env.IMAP_USERNAME ?? "").trim())) {
      return errorResult(
        `IMAP_USERNAME is not an email address, so ${tool} has no sender to send as. ${NOTHING_SENT} Stage the ${noun} with create_draft and pass from, then send it with send_draft.`,
      )
    }
    state.inFlight.add(original)
    try {
      // A wrong SMTP setting is found before anything is staged.
      try {
        await smtp.verify()
      } catch (err) {
        return errorResult(
          `Cannot reach the SMTP server (${errorMessage(err)}). ${NOTHING_SENT} ${CHECK_SMTP}, then call ${tool} again.`,
        )
      }

      const staged = await stageDraft(imap, args, {
        canSend: true,
        nothing: NOTHING_SENT,
        noun,
      })
      if ("content" in staged) return staged

      // Until SMTP has the message, a failure that throws (such as a lost
      // IMAP connection) leaves the draft unsent: the error names it.
      const outcome = await deliver(imap, smtp, staged.draftId, state.send, {
        delays,
        verified: true,
        wording: {
          refused: (draftId, err, cleared) =>
            cleared
              ? `The ${noun} was composed but the server refused to send it (${errorMessage(err)}). Nothing was sent. It is staged as draft ${draftId}: send it with send_draft once the cause is resolved, or the user can delete it from Drafts.`
              : `The ${noun} was composed but the server refused to send it (${errorMessage(err)}). Nothing was sent. It is staged as draft ${draftId}, but could not be unlocked, so send_draft will not send it: the user can send or delete it in their mail app.`,
          lost: (draftId, err) =>
            `The ${noun} was staged as draft ${draftId} and handed to the server, but the answer was lost (${errorMessage(err)}), so it may already have gone out. Do NOT send it again yet: ${CHECK_SENT}.`,
        },
      }).catch((err: unknown): Failed => ({
        failed: errorResult(
          `The ${noun} was composed, but sending it failed (${errorMessage(err)}). Nothing was sent. It is staged as draft ${staged.draftId}: send it with send_draft, or the user can delete it from Drafts.`,
        ),
        maybeSent: false,
      }))
      if ("failed" in outcome) {
        if (outcome.maybeSent) {
          state.uncertain.add(original)
          final = true
        }
        return outcome.failed
      }
      final = true
      // Filing failed after the message went out: a retry must not send it
      // again.
      if (!outcome.filed) state.uncertain.add(original)
      return sentResult(kind, outcome, staged.notes)
    } finally {
      state.inFlight.delete(original)
    }
  }
}

/**
 * Wraps a tool's handler with idempotencyKey: a repeat with the same key
 * within 15 minutes returns the first answer. An answer is kept once the
 * message went out or may have, so a retry never sends twice.
 */
export function withIdempotency<A extends { idempotencyKey?: string }>(
  handler: (args: A) => Promise<Answer>,
) {
  const answered = new Map<string, { at: number; result: ToolResult }>()
  return async (args: A): Promise<ToolResult> => {
    const now = Date.now()
    for (const [key, entry] of answered) {
      if (now - entry.at > IDEMPOTENCY_TTL_MS) answered.delete(key)
    }
    const key = args.idempotencyKey
    const earlier = key === undefined ? undefined : answered.get(key)
    if (earlier) return earlier.result
    const { result, final } = await handler(args)
    if (key !== undefined && final) {
      answered.set(key, { at: now, result })
    }
    return result
  }
}
