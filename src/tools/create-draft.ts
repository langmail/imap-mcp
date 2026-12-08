// create_draft: stages a new message, a reply or a forward in the Drafts
// folder, shaped like langmail-mcp's create_draft. The differences are in the
// description: attachments come only as base64 `content` (IMAP has no blob to
// point at), `from` takes any address, and nothing here sends the draft.

import { randomUUID } from "node:crypto"
import type { ImapFlow, ListResponse } from "imapflow"
// A default import: langmail is a CommonJS (napi) module, and Node does not
// find its named exports from ESM.
import langmail from "langmail"
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser"
import addressparser from "nodemailer/lib/addressparser"
import MailComposer, {
  type MailComposerAttachment,
  type MailComposerOptions,
} from "nodemailer/lib/mail-composer"
import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"

import {
  ACCOUNT_WRITE,
  decodeMessageId,
  errorMessage,
  errorResult,
  locateMessage,
  textResult,
  type Imap,
  type ToolResult,
} from "./imap.js"

/**
 * The keyword that carries a draft's id, as langmail-mcp's draft tools set
 * it, so the draft keeps its id while it is edited and a keyword search of
 * the Drafts folder finds it.
 */
export const draftIdKeyword = (draftId: string) => `$draftid:${draftId}`

/** Folders tried in order when the server marks none as `\Drafts`. */
const FALLBACK_DRAFTS_FOLDERS = ["INBOX.Drafts", "Drafts"]

const MAX_RECIPIENTS = 50
const MAX_ATTACHMENTS = 10
const MAX_CONTENT_BYTES = 25 * 1024 * 1024
const MAX_BODY_CHARS = 100_000
// A quoted original longer than this is cut, as a mail client does.
const MAX_QUOTE_CHARS = 20_000
const PREVIEW_CHARS = 500
const IDEMPOTENCY_TTL_MS = 15 * 60 * 1000

const NOTHING_STAGED = "Nothing was staged."

const addressList = (field: string) =>
  z
    .array(z.string())
    .max(MAX_RECIPIENTS)
    .optional()
    .describe(
      `${field}: each a bare address (person@example.com) or "Name <person@example.com>". Up to ${MAX_RECIPIENTS}.`,
    )

export const createDraftShape = {
  to: addressList(
    "Recipients. With inReplyTo they default to the original's sender; an empty list is an explicit nobody",
  ),
  cc: addressList("Carbon-copy recipients"),
  bcc: addressList(
    "Blind-copy recipients, kept on the draft so they receive it when it is sent",
  ),
  subject: z
    .string()
    .max(500)
    .optional()
    .describe(
      'Subject line. Defaults to "Re: <original subject>" with inReplyTo and "Fwd: <original subject>" with forwardOf.',
    ),
  text: z
    .string()
    .max(MAX_BODY_CHARS)
    .optional()
    .describe(
      "Plain-text body. Either text or html (or both) is required, except with forwardOf, where it is an optional note above the forwarded message. With inReplyTo write only the new part: the original is quoted below it.",
    ),
  html: z
    .string()
    .max(MAX_BODY_CHARS)
    .optional()
    .describe(
      "HTML body. Pass text as well when both are wanted; they are staged as alternatives of the same message.",
    ),
  attachments: z
    .array(
      z.object({
        filename: z.string().min(1).describe("The name the recipient sees."),
        content: z
          .string()
          .describe("The file's raw bytes, base64-encoded (not a data: URL)."),
        mimeType: z
          .string()
          .optional()
          .describe(
            "Media type; guessed from the filename's extension when omitted.",
          ),
      }),
    )
    .max(MAX_ATTACHMENTS)
    .optional()
    .describe(
      `Files to attach, up to ${MAX_ATTACHMENTS}, by base64 content: at most 25 MB between them. A forward carries the original's files by itself.`,
    ),
  forwardOf: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Id of a message to forward, as returned by search_emails or get_thread. The draft gets the Fwd: subject, a Forwarded message block with the original's From, Date, Subject, To and Cc, its body and every file it carried. Needs to (or cc/bcc). Cannot be combined with inReplyTo, replyAll or quoteOriginal.",
    ),
  inReplyTo: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Id of the message this draft replies to, as returned by search_emails or get_thread. Sets the threading headers and defaults the subject and recipients from that message.",
    ),
  quoteOriginal: z
    .boolean()
    .optional()
    .describe(
      "With inReplyTo: quote the original below the new text. Defaults to true, unless to, cc or bcc name someone the original was not addressed to: quoting would forward it to them, so it is left off and the result says so. Ignored without inReplyTo.",
    ),
  replyAll: z
    .boolean()
    .optional()
    .describe(
      "With inReplyTo: also Cc everyone the original was addressed to, except the account's own address (IMAP_USERNAME). Cannot be combined with to, cc or bcc. Ignored without inReplyTo.",
    ),
  from: z
    .string()
    .optional()
    .describe(
      'Sending address, bare or "Name <address>". Defaults to the account\'s address (IMAP_USERNAME).',
    ),
  idempotencyKey: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Client-chosen key that makes the call safe to retry: a repeat with the same key within 15 minutes returns the first call's answer instead of staging a second draft.",
    ),
}

type CreateDraftArgs = z.infer<z.ZodObject<typeof createDraftShape>>

/** The description; `canSend` when send_draft is offered beside it. */
export const createDraftDescription = (canSend: boolean) =>
  "Compose a message and stage it in the user's Drafts folder without sending it: a new message, a reply (inReplyTo) or a forward (forwardOf). " +
  (canSend
    ? "Use it whenever the user wants an email written, answered or passed on; the draft waits for the user to review it, then send it from their mail app or have it sent with send_draft. "
    : "Use it whenever the user wants an email written, answered or passed on; the draft waits for the user to review, edit and send from their mail app, and this server never sends mail. ") +
  "For a reply, the recipients, the Re: subject and the In-Reply-To/References headers come from the original, so the draft lands in the same conversation in every mail client, and the original is quoted below the new text. " +
  "A forward carries the original's body and files. Files of your own go in attachments as base64 content; there is no file path. " +
  "Returns the draftId, the sender, recipients, subject and a preview of the body. " +
  "Find the message to reply to or forward with search_emails or get_thread, and read it with get_email."

/** One address from a `to`, `cc`, `bcc` or `from` entry. */
export interface Mailbox {
  name: string
  address: string
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+$/

/** A bare address or `Name <address>`, or undefined when it is neither. */
function parseMailbox(input: string): Mailbox | undefined {
  const parsed = addressparser(input.trim())
  if (parsed.length !== 1) return undefined
  const [entry] = parsed
  if (entry.group || !EMAIL.test(entry.address)) return undefined
  return { name: entry.name, address: entry.address }
}

export const formatMailbox = (m: Mailbox) =>
  m.name ? `${m.name} <${m.address}>` : m.address

const sameAddress = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase()

/** The addresses of a parsed header, which mailparser may split in several. */
export function mailboxesOf(
  field?: AddressObject | AddressObject[],
): Mailbox[] {
  const objects = Array.isArray(field) ? field : field ? [field] : []
  const flat = (
    entries: AddressObject["value"],
  ): { name: string; address?: string }[] =>
    entries.flatMap((e) => (e.group ? flat(e.group) : [e]))
  return objects
    .flatMap((o) => flat(o.value))
    .filter((e): e is Mailbox => Boolean(e.address))
    .map((e) => ({ name: e.name, address: e.address }))
}

/** Drops duplicates and every address in `without`. */
function dedupe(list: Mailbox[], without: string[] = []): Mailbox[] {
  const seen = new Set(without.map((a) => a.toLowerCase()))
  return list.filter((m) => {
    const key = m.address.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

const textAsHtml = (s: string) =>
  `<p>${escapeHtml(s).replace(/\r?\n/g, "<br>")}</p>`

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")
const DAYS = "Sun Mon Tue Wed Thu Fri Sat".split(" ")

/** "Mon, 5 Oct 2026 at 12:00 UTC", as the quote's attribution line has it. */
function attributionDate(date?: Date): string {
  if (!date || Number.isNaN(date.getTime())) return "an earlier date"
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${DAYS[date.getUTCDay()]}, ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()} at ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`
}

const SHORTENED = "[… quoted message shortened]"

/** The original's text, cut to the quote limit. */
function originalText(original: ParsedMail): { text: string; cut: boolean } {
  const text = (original.text ?? "").trim()
  return text.length > MAX_QUOTE_CHARS
    ? { text: text.slice(0, MAX_QUOTE_CHARS), cut: true }
    : { text, cut: false }
}

/**
 * The original's HTML, or its text as HTML when it has none or is too long.
 * Inline images go: the reply does not carry the parts they point at.
 */
function originalHtml(original: ParsedMail): string {
  const html =
    typeof original.html === "string"
      ? original.html.replace(/<img\b[^>]*\bsrc=["']?cid:[^>]*>/gi, "")
      : ""
  if (html && html.length <= MAX_QUOTE_CHARS) return html
  const { text, cut } = originalText(original)
  return textAsHtml(cut ? `${text}\n${SHORTENED}` : text)
}

function quoteBelow(
  body: { text?: string; html?: string },
  original: ParsedMail,
): { text?: string; html?: string } {
  const sender = mailboxesOf(original.from).map(formatMailbox).join(", ")
  const attribution = `On ${attributionDate(original.date)}, ${sender || "the sender"} wrote:`
  const { text, cut } = originalText(original)
  const quoted = [...text.split(/\r?\n/), ...(cut ? [SHORTENED] : [])]
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n")
  return {
    text:
      body.text !== undefined
        ? `${body.text}\n\n${attribution}\n\n${quoted}`
        : undefined,
    html:
      body.html !== undefined
        ? `${body.html}\n<div>${escapeHtml(attribution)}</div>\n<blockquote type="cite">${originalHtml(original)}</blockquote>`
        : undefined,
  }
}

function forwardBlock(original: ParsedMail): { text: string; html: string } {
  const header: [string, string][] = [
    ["From", mailboxesOf(original.from).map(formatMailbox).join(", ")],
    ["Date", original.date ? original.date.toUTCString() : ""],
    ["Subject", original.subject ?? ""],
    ["To", mailboxesOf(original.to).map(formatMailbox).join(", ")],
    ["Cc", mailboxesOf(original.cc).map(formatMailbox).join(", ")],
  ]
  const lines = header.filter(([, value]) => value)
  const title = "---------- Forwarded message ---------"
  const text = (original.text ?? "").trim()
  const html =
    typeof original.html === "string" && original.html
      ? original.html
      : textAsHtml(text)
  return {
    text: [title, ...lines.map(([k, v]) => `${k}: ${v}`), "", text].join("\n"),
    html: `<div>${escapeHtml(title)}<br>${lines.map(([k, v]) => `${k}: ${escapeHtml(v)}`).join("<br>")}</div><br>${html}`,
  }
}

const prefixed = (prefix: string, pattern: RegExp, subject?: string) => {
  const s = (subject ?? "").trim()
  return pattern.test(s) ? s : `${prefix} ${s}`.trim()
}

/** The base64 attachments, decoded, or an error naming the bad one. */
function decodeAttachments(
  attachments: CreateDraftArgs["attachments"],
): MailComposerAttachment[] | ToolResult {
  const decoded: MailComposerAttachment[] = []
  let total = 0
  for (const a of attachments ?? []) {
    const clean = a.content.replace(/\s/g, "")
    if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean) || clean.length % 4 === 1) {
      return errorResult(
        `The \`content\` of ${a.filename} is not valid base64, so nothing was staged. Encode the file's raw bytes, not its text and not a data: URL.`,
      )
    }
    const content = Buffer.from(clean, "base64")
    if (content.length === 0) {
      return errorResult(
        `The \`content\` of ${a.filename} is empty, so nothing was staged. Read the file again and pass its bytes.`,
      )
    }
    total += content.length
    decoded.push({
      filename: a.filename,
      content,
      ...(a.mimeType ? { contentType: a.mimeType } : {}),
    })
  }
  if (total > MAX_CONTENT_BYTES) {
    return errorResult(
      `These attachments come to more than the 25 MB of new files a message can carry. ${NOTHING_STAGED} Link to the large file instead.`,
    )
  }
  return decoded
}

/**
 * The message an id points to, parsed, or undefined when it is gone. Inline
 * images keep their cid: links, so a forward carries them as parts. An
 * HTML-only message gets its text from langmail, as get_email shows it.
 */
async function readOriginal(
  client: ImapFlow,
  id: string,
): Promise<ParsedMail | undefined> {
  const ref = decodeMessageId(id)
  if (!ref) return undefined
  const located = await locateMessage(client, ref)
  if (!located) return undefined
  await client.mailboxOpen(located.path, { readOnly: true })
  const msg = await client.fetchOne(
    String(located.uid),
    { source: true },
    { uid: true },
  )
  if (!msg || !msg.source) return undefined
  const parsed = await simpleParser(msg.source, { keepCidLinks: true })
  if (!parsed.text?.trim() && parsed.html) parsed.text = htmlText(msg.source)
  return parsed
}

/** A message's body as readable text, through langmail. */
function htmlText(source: Buffer): string {
  try {
    return langmail
      .preprocessWithOptions(source, {
        maxBodyLength: MAX_BODY_CHARS,
        stripQuotes: false,
        stripSignature: false,
      })
      .body.trim()
  } catch {
    return ""
  }
}

/** An HTML note as plain text, for the text part of a forward. */
const noteText = (html: string) =>
  html
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim()

/** The parsed address fields, or an error naming the first invalid entry. */
function parseRecipients(
  args: CreateDraftArgs,
): Record<"to" | "cc" | "bcc", Mailbox[] | undefined> | ToolResult {
  const out: Record<string, Mailbox[] | undefined> = {}
  for (const field of ["to", "cc", "bcc"] as const) {
    const list = args[field]
    if (list === undefined) continue
    const parsed: Mailbox[] = []
    for (const entry of list) {
      const m = parseMailbox(entry)
      if (!m) {
        return errorResult(
          `Not a valid email address: ${entry}. Pass a bare address (person@example.com) or "Name <person@example.com>". ${NOTHING_STAGED}`,
        )
      }
      parsed.push(m)
    }
    out[field] = parsed
  }
  return out as Record<"to" | "cc" | "bcc", Mailbox[] | undefined>
}

const isError = (x: unknown): x is ToolResult =>
  typeof x === "object" && x !== null && "content" in x && "isError" in x

/** Stages the draft; every refusal is a tool error that names what to do. */
export async function createDraft(
  imap: Imap,
  args: CreateDraftArgs,
  canSend = false,
): Promise<ToolResult> {
  const replying = args.inReplyTo !== undefined
  const forwarding = args.forwardOf !== undefined
  const explicit = [args.to, args.cc, args.bcc].some((l) => l !== undefined)

  if (
    forwarding &&
    (replying ||
      args.replyAll !== undefined ||
      args.quoteOriginal !== undefined)
  ) {
    return errorResult(
      `\`forwardOf\` cannot be combined with \`inReplyTo\`, \`replyAll\` or \`quoteOriginal\`: a draft forwards a message or replies to one. ${NOTHING_STAGED}`,
    )
  }
  if (replying && args.replyAll && explicit) {
    return errorResult(
      `replyAll cannot be combined with to/cc/bcc. Pass replyAll alone to answer everyone, or list the recipients yourself. ${NOTHING_STAGED}`,
    )
  }
  if (!forwarding && args.text === undefined && args.html === undefined) {
    return errorResult("Provide a body: `text`, `html`, or both.")
  }

  const recipients = parseRecipients(args)
  if (isError(recipients)) return recipients
  const total = (lists: (Mailbox[] | undefined)[]) =>
    lists.reduce((n, l) => n + (l?.length ?? 0), 0)
  if (
    forwarding &&
    total([recipients.to, recipients.cc, recipients.bcc]) === 0
  ) {
    return errorResult(
      `Provide recipients: \`to\` (or \`cc\`/\`bcc\`). A forward never takes them from the original. ${NOTHING_STAGED}`,
    )
  }
  if (
    !forwarding &&
    !replying &&
    total([recipients.to, recipients.cc, recipients.bcc]) === 0
  ) {
    return errorResult(
      `Provide recipients: \`to\` (or \`cc\`/\`bcc\`), or \`inReplyTo\` to derive them from the message being answered. ${NOTHING_STAGED}`,
    )
  }

  const fromInput = args.from ?? process.env.IMAP_USERNAME ?? ""
  const from = fromInput ? parseMailbox(fromInput) : undefined
  if (args.from !== undefined && !from) {
    return errorResult(
      `Not a valid email address: ${args.from}. Pass a bare address or "Name <address>". ${NOTHING_STAGED}`,
    )
  }

  const attachments = decodeAttachments(args.attachments)
  if (isError(attachments)) return attachments

  const own = process.env.IMAP_USERNAME?.includes("@")
    ? [process.env.IMAP_USERNAME]
    : []

  return imap(async (client) => {
    let to = recipients.to ?? []
    let cc = recipients.cc ?? []
    const bcc = recipients.bcc ?? []
    let subject = args.subject
    let text = args.text
    let html = args.html
    let inReplyTo: string | undefined
    let references: string[] | undefined
    const notes: string[] = []

    if (replying) {
      const original = await readOriginal(client, args.inReplyTo!)
      if (!original) {
        return errorResult(
          `Cannot reply: message not found: ${args.inReplyTo}. ${NOTHING_STAGED} Find it with search_emails.`,
        )
      }
      const sender = mailboxesOf(
        original.replyTo?.value.length ? original.replyTo : original.from,
      )
      if (!explicit) {
        to = dedupe(sender, own)
        // A follow-up to the account's own message goes to whom it went to,
        // as mail clients do.
        if (to.length === 0) to = dedupe(mailboxesOf(original.to), own)
        cc = args.replyAll
          ? dedupe(
              [...mailboxesOf(original.to), ...mailboxesOf(original.cc)],
              [...own, ...to.map((m) => m.address)],
            )
          : []
        if (to.length === 0 && cc.length > 0) [to, cc] = [cc, []]
        if (to.length === 0) {
          return errorResult(
            `Cannot stage a reply to ${args.inReplyTo}: it leaves no recipient, since the account sent it to itself. Pass \`to\` for a follow-up. ${NOTHING_STAGED}`,
          )
        }
      }
      subject ??= prefixed("Re:", /^re:/i, original.subject)
      if (original.messageId) {
        inReplyTo = original.messageId
        const earlier = original.references
        references = [
          ...(Array.isArray(earlier) ? earlier : earlier ? [earlier] : []),
          original.messageId,
        ]
      }

      const onOriginal = [
        ...mailboxesOf(original.from),
        ...mailboxesOf(original.replyTo),
        ...mailboxesOf(original.to),
        ...mailboxesOf(original.cc),
      ].map((m) => m.address)
      const outsider = [...to, ...cc, ...bcc].find(
        (m) => !onOriginal.some((a) => sameAddress(a, m.address)),
      )
      let quote = args.quoteOriginal
      if (quote === undefined) {
        quote = !outsider
        if (outsider) {
          notes.push(
            `The original was not quoted: ${outsider.address} was not on it, and quoting would forward it to them. Pass quoteOriginal: true to quote it anyway.`,
          )
        }
      }
      if (quote) ({ text, html } = quoteBelow({ text, html }, original))
    }

    if (forwarding) {
      const original = await readOriginal(client, args.forwardOf!)
      if (!original) {
        return errorResult(
          `Cannot forward: message not found: ${args.forwardOf}. ${NOTHING_STAGED} Find it with search_emails.`,
        )
      }
      subject ??= prefixed("Fwd:", /^(fwd?|fw):/i, original.subject)
      const block = forwardBlock(original)
      const textNote = text ?? (html !== undefined ? noteText(html) : "")
      text = textNote ? `${textNote}\n\n${block.text}` : block.text
      const note =
        html ?? (args.text !== undefined ? textAsHtml(args.text) : "")
      html = note ? `${note}\n<br>${block.html}` : block.html
      for (const a of original.attachments) {
        attachments.push({
          filename: a.filename,
          content: a.content,
          contentType: a.contentType,
          ...(a.related && a.cid ? { cid: a.cid } : {}),
        })
      }
    }

    const draftsPath = await openDraftsFolder(client)
    if (!draftsPath) {
      return errorResult(
        "This account has no Drafts folder, so a draft cannot be staged.",
      )
    }

    const options: MailComposerOptions = {
      from: from ? formatMailbox(from) : undefined,
      to: to.map(formatMailbox),
      cc: cc.map(formatMailbox),
      bcc: bcc.map(formatMailbox),
      subject: subject ?? "",
      text,
      html,
      inReplyTo,
      references,
      attachments,
      // Only the bytes given here go into the draft: never a file or URL.
      disableFileAccess: true,
      disableUrlAccess: true,
    }
    const node = new MailComposer(options).compile()
    // A draft keeps its Bcc, so the mail app sends to them as well.
    node.keepBcc = true
    const message = await node.build()

    const draftId = randomUUID()
    try {
      await client.append(draftsPath, message, [
        "\\Draft",
        "\\Seen",
        draftIdKeyword(draftId),
      ])
    } catch (err) {
      return errorResult(
        `The server refused this draft: ${errorMessage(err)}. ${NOTHING_STAGED}`,
      )
    }

    const list = (l: Mailbox[]) => l.map(formatMailbox).join(", ")
    const lines = [
      canSend
        ? "Draft staged in Drafts. Nothing has been sent: it waits in the Drafts folder for the user to review, then send from their mail app or with send_draft once they approve."
        : "Draft staged in Drafts. Nothing has been sent: it waits in the Drafts folder for the user to review and send from their mail app.",
      `draftId: ${draftId}`,
      ...(from ? [`from: ${formatMailbox(from)}`] : []),
      ...(to.length ? [`to: ${list(to)}`] : []),
      ...(cc.length ? [`cc: ${list(cc)}`] : []),
      ...(bcc.length ? [`bcc: ${list(bcc)}`] : []),
      `subject: ${subject ?? ""}`,
      ...(inReplyTo
        ? [
            "threading: In-Reply-To/References set — this message continues an existing conversation",
          ]
        : []),
      ...(attachments.length
        ? [
            `attachments: ${attachments.map((a) => a.filename || "(unnamed)").join(", ")}`,
          ]
        : []),
      text !== undefined
        ? `body (text): ${preview(text)}`
        : `body (html): ${preview((html ?? "").replace(/<[^>]*>/g, " "))}`,
      ...notes,
    ]
    return textResult(lines.join("\n"))
  })
}

export const preview = (s: string) => {
  const flat = s.replace(/\s+/g, " ").trim()
  return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS)}…` : flat
}

export function registerCreateDraft(
  imap: Imap,
  server: McpServer,
  canSend = false,
) {
  // Answers by idempotencyKey, kept while the server runs.
  const answered = new Map<string, { at: number; result: ToolResult }>()
  server.registerTool(
    "create_draft",
    {
      title: "Create draft",
      description: createDraftDescription(canSend),
      inputSchema: z.object(createDraftShape),
      annotations: ACCOUNT_WRITE,
    },
    async (args) => {
      const now = Date.now()
      for (const [key, entry] of answered) {
        if (now - entry.at > IDEMPOTENCY_TTL_MS) answered.delete(key)
      }
      const key = args.idempotencyKey
      const earlier = key === undefined ? undefined : answered.get(key)
      if (earlier) return earlier.result
      const result = await createDraft(imap, args, canSend)
      if (key !== undefined && !result.isError) {
        answered.set(key, { at: now, result })
      }
      return result
    },
  )
}

/**
 * Opens the folder marked `\Drafts`, or else the first fallback folder that
 * exists, and returns its path, or undefined when there is none.
 */
export async function openDraftsFolder(
  client: ImapFlow,
): Promise<string | undefined> {
  const folders = await client.list().catch(() => [])
  const marked = findDraftsFolder(folders)
  const candidates = marked ? [marked] : FALLBACK_DRAFTS_FOLDERS
  for (const path of candidates) {
    try {
      await client.mailboxOpen(path)
      return path
    } catch {
      // try the next one
    }
  }
  return undefined
}

/**
 * Returns the path of the folder the server marks with the `\Drafts`
 * special-use attribute (RFC 6154), or undefined if none is marked.
 */
export function findDraftsFolder(folders: ListResponse[]): string | undefined {
  return folders.find((folder) =>
    [...folder.flags].some((flag) => flag.toLowerCase() === "\\drafts"),
  )?.path
}
