// update_draft: edits a staged draft in place. Shaped like langmail-mcp's
// update_draft. An attachment comes by `blobId` or as base64 `content`, as
// create_draft takes it.
//
// IMAP cannot change a stored message, so an edit appends the new version to
// Drafts and only then expunges the old one. The new version carries the
// draft's `$draftid:` keyword, so the draftId create_draft returned keeps
// naming it; a draft written in a mail app gets one on its first edit.
//
// The edit is rebuilt from the staged message: an omitted field keeps its
// staged value, a given one replaces it, and an empty recipient list clears
// that field. On a reply, the new text goes above the quote create_draft
// wrote, which is cut from the staged body and kept; on a forward, the new
// note goes above the forwarded block. The sender and the threading headers
// are kept as they are.

import { randomUUID } from "node:crypto"
import type { ImapFlow, MessageStructureObject } from "imapflow"
import { simpleParser, type ParsedMail } from "mailparser"
import MailComposer, {
  type MailComposerAttachment,
} from "nodemailer/lib/mail-composer"
import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"

import type { Links } from "../links.js"

import {
  attachmentSchema,
  decodeAttachments,
  resolveAttachments,
  FORWARD_TITLE,
  isError,
  parseRecipients,
  quoteBelow,
  readOriginal,
  textAsHtml,
} from "./create-draft.js"
import { elsewhere } from "./delete-draft.js"
import {
  appendKeepingKeywords,
  draftIdKeyword,
  newestWithMessageId,
  draftIdOf,
  draftMessageId,
  formatDraft,
  formatMailbox,
  hasTextPart,
  htmlToText,
  mailboxesOf,
  openDraftsFolder,
  resolveDraft,
  showsCid,
  type Mailbox,
} from "./drafts.js"
import {
  ACCOUNT_DESTRUCTIVE,
  decodeMessageId,
  encodeMessageId,
  errorMessage,
  errorResult,
  examine,
  messageId,
  searchUids,
  selectableFolders,
  textResult,
  type Imap,
  type ToolResult,
} from "./imap.js"
import { SENDING_KEYWORD } from "./send-draft.js"

const MAX_RECIPIENTS = 50
const MAX_ATTACHMENTS = 10
const MAX_BODY_CHARS = 100_000

const addressList = (field: string) =>
  z
    .array(z.string())
    .max(MAX_RECIPIENTS)
    .optional()
    .describe(
      `Replace the ${field} recipients. Omit to keep them; pass an empty array to clear them. Each entry ` +
        'is a bare address (person@example.com) or the "Name <person@example.com>" form.',
    )

export const updateDraftShape = {
  draftId: z
    .string()
    .min(1)
    .describe(
      "The draft id, as returned by create_draft, update_draft or list_drafts — edits do not change it. " +
        "Editing a draft the user wrote in their mail app returns the draftId to use from then on.",
    ),
  to: addressList("To"),
  cc: addressList("Cc"),
  bcc: addressList("Bcc"),
  subject: z
    .string()
    .max(500)
    .optional()
    .describe("Replace the subject. Omit to keep it."),
  text: z
    .string()
    .max(MAX_BODY_CHARS)
    .optional()
    .describe(
      "Replace the plain-text body. On a reply, write only the new part: the quoted original is " +
        "re-attached below it, so do not paste the quote from get_draft back in. Omit to keep the body.",
    ),
  html: z
    .string()
    .max(MAX_BODY_CHARS)
    .optional()
    .describe(
      "Replace the HTML body. On a reply, write only the new part: the quoted original is re-attached below " +
        "it, so do not paste the quote from get_draft back in. Omit to keep the body.",
    ),
  quoteOriginal: z
    .boolean()
    .optional()
    .describe(
      "On a reply, with `text` or `html`: whether the original is quoted below the new text. Defaults to " +
        "whatever the staged draft does — unless the same call adds a `to`/`cc`/`bcc` recipient the " +
        "original was not addressed to, where quoting would forward it to them, so the quote is left off. " +
        "Pass false to drop the quote, true to add it to a bare reply or to quote it for a new recipient.",
    ),
  attachments: z
    .array(attachmentSchema)
    .max(MAX_ATTACHMENTS)
    .optional()
    .describe(
      `Files to attach, up to ${MAX_ATTACHMENTS}, each by \`blobId\` (already in the mailbox, or uploaded with ` +
        "upload_attachments) or by base64 `content` (at most 25 MB between them), as create_draft takes them. Omit to keep " +
        "the files already attached; pass an empty array to remove them all. Supplying the field replaces " +
        "the whole list, so pass every file the draft should carry: to keep a file already attached, pass " +
        "the blobId get_draft or list_drafts lists for it. Images shown inside the HTML body stay.",
    ),
}

export type UpdateDraftArgs = z.infer<z.ZodObject<typeof updateDraftShape>>

export const UPDATE_DRAFT_DESCRIPTION =
  "Edit a staged draft that has not been sent. Omitted fields keep their staged values; an empty " +
  "recipient or `attachments` array clears that field. Files already attached are carried across " +
  "untouched unless `attachments` is given, in which case the list is replaced wholesale: to keep a file, " +
  "pass the blobId get_draft lists for it (a file of another draft is attached the same way). Every edit gives " +
  "the files new blobIds, and the result lists them. The " +
  "draftId stays the same across edits, so keep using the one create_draft returned. On a reply, " +
  "`text`/`html` is the new part only: the quoted original is kept below it (`quoteOriginal: false` " +
  "drops it, `true` adds one to a bare reply). On a forward staged with create_draft(`forwardOf`), " +
  "`text`/`html` is the note only: the forwarded message is kept below it. The previous version is not " +
  "recoverable. If the draft has both a plain-text and an HTML body, pass both `text` and `html` or " +
  "neither; replacing one would leave the other saying the old thing. The sender and the reply threading " +
  "cannot be changed here; stage a new draft with create_draft instead, then retire this one with " +
  "delete_draft. Returns the edited draft with its draftId."

const unchanged = (draftId: string) => `Draft ${draftId} was left unchanged.`

/** Why the arguments alone describe no edit, if they don't. */
function argumentRefusal(args: UpdateDraftArgs): ToolResult | undefined {
  const body = args.text !== undefined || args.html !== undefined
  if (args.quoteOriginal !== undefined && !body) {
    return errorResult(
      "`quoteOriginal` only applies together with a new `text` or `html`: pass the new wording as well. " +
        unchanged(args.draftId),
    )
  }
  const edits = [
    args.to,
    args.cc,
    args.bcc,
    args.subject,
    args.text,
    args.html,
    args.attachments,
  ]
  if (edits.every((field) => field === undefined)) {
    return errorResult(
      `No changes were given, so draft ${args.draftId} was left exactly as it is. Pass at least one of ` +
        "to/cc/bcc/subject/text/html/attachments to edit it.",
    )
  }
  return undefined
}

/** The body as staged: a part is there only when the message has it. */
interface Body {
  text?: string
  html?: string
}

// Where create_draft's quote starts: the attribution line, then `>` lines in
// the text part, and the attribution div and blockquote in the HTML part. The
// first match is the draft's own quote; a quoted create_draft reply nests
// inside it.
const TEXT_QUOTE = /(?:\r?\n){2}(On [^\r\n]* wrote:(?:\r?\n){2}>)/
const HTML_QUOTE = /\n?(<div>On [^<]* wrote:<\/div>\n?<blockquote type="cite">)/

/** Quoted history in another mail client's format. */
const FOREIGN_QUOTE = /^>|<blockquote\b/im

/** The part of a staged body from `pattern`'s capture on, or undefined. */
function tailOf(part: string | undefined, pattern: RegExp) {
  const match = part === undefined ? null : pattern.exec(part)
  if (!match) return undefined
  return part!.slice(match.index + match[0].length - match[1].length).trimEnd()
}

const quoteTails = (staged: Body): Body => ({
  text: tailOf(staged.text, TEXT_QUOTE),
  html: tailOf(staged.html, HTML_QUOTE),
})

/** The staged forward block in each part, from create_draft's title on. */
function forwardTails(staged: Body): Body | undefined {
  // The text title at a line's start, so a quoted one ("> ----…") does not
  // count; the HTML block anywhere, as create_draft puts it after `<br>`.
  const text = staged.text
  const t = text?.startsWith(FORWARD_TITLE)
    ? 0
    : (text?.indexOf(`\n${FORWARD_TITLE}`) ?? -1) + 1
  const h = staged.html?.indexOf(`<div>${FORWARD_TITLE}`) ?? -1
  const tails = {
    text:
      text !== undefined && (t > 0 || text.startsWith(FORWARD_TITLE))
        ? text.slice(t).trimEnd()
        : undefined,
    html: h < 0 ? undefined : staged.html!.slice(h).trimEnd(),
  }
  return tails.text !== undefined || tails.html !== undefined
    ? tails
    : undefined
}

/** The given body, in the parts given. */
const supplied = (args: UpdateDraftArgs): Body => ({
  ...(args.text === undefined ? {} : { text: args.text }),
  ...(args.html === undefined ? {} : { html: args.html }),
})

/** The new note above a forward's staged block, in both parts. */
function forwardBody(args: UpdateDraftArgs, tails: Body): Body {
  const note = args.text ?? htmlToText(args.html ?? "")
  const htmlNote = args.html ?? (args.text ? textAsHtml(args.text) : "")
  return {
    text:
      tails.text === undefined
        ? note
        : note
          ? `${note}\n\n${tails.text}`
          : tails.text,
    html:
      tails.html === undefined
        ? htmlNote
        : htmlNote
          ? `${htmlNote}\n<br>${tails.html}`
          : tails.html,
  }
}

/** The message a reply answers, found by its Message-ID in any folder. */
async function findOriginal(
  client: ImapFlow,
  id: string,
): Promise<ParsedMail | undefined> {
  for (const folder of await selectableFolders(client)) {
    const opened = await examine(client, folder.path)
    if (!opened || opened.exists === 0) continue
    const uids = await searchUids(
      client,
      { header: { "message-id": id } },
      folder.path,
    ).catch(() => [])
    if (uids.length === 0) continue
    const ref = encodeMessageId({
      kind: "uid",
      path: folder.path,
      uidValidity: opened.uidValidity.toString(),
      uid: uids[0],
    })
    const original = await readOriginal(client, ref)
    if (original?.messageId === id) return original
  }
  return undefined
}

const sameAddress = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase()

const notOn = (list: string[]) => (m: Mailbox) =>
  !list.some((a) => sameAddress(a, m.address))

const quoteLeftOffNote = (outsider: string) =>
  `The original was not quoted: ${outsider} was not on it, and quoting would forward it to them. Pass quoteOriginal: true to quote it anyway.`

const quotedTextNote = (outsider: string) =>
  `The draft carries quoted text from the original, and ${outsider} was not on it, so that now goes to them ` +
  "too. To take it off, drop that recipient again, or pass your own wording again — without the quoted " +
  "part — with `quoteOriginal: false`."

/** The staged draft read for an edit. */
interface Staged {
  uid: number
  parsed: ParsedMail
  body: Body
  flags: Set<string>
  attachedEmail: boolean
}

/** The body a reply's edit stages, and what the result says about its quote. */
async function replyBody(
  client: ImapFlow,
  args: UpdateDraftArgs,
  staged: Staged,
  added: Mailbox[],
): Promise<{ body: Body; note?: string }> {
  const given = supplied(args)
  const tails = quoteTails(staged.body)
  const quoted = tails.text !== undefined || tails.html !== undefined
  const answers = staged.parsed.inReplyTo
  let original: ParsedMail | null | undefined
  const theOriginal = async () =>
    original === undefined
      ? (original = answers
          ? ((await findOriginal(client, answers)) ?? null)
          : null)
      : original

  // Someone this edit adds who was on neither the draft nor the original.
  // Without the original, everyone added counts.
  const outsider = async () => {
    if (added.length === 0) return undefined
    const o = await theOriginal()
    const on = o
      ? [o.from, o.replyTo, o.to, o.cc].flatMap((f) =>
          mailboxesOf(f).map((m) => m.address),
        )
      : []
    const own = process.env.IMAP_USERNAME?.includes("@")
      ? [process.env.IMAP_USERNAME]
      : []
    return added.find(notOn([...on, ...own]))?.address
  }

  if (args.text === undefined && args.html === undefined) {
    const someone =
      quoted ||
      FOREIGN_QUOTE.test(`${staged.body.text ?? ""}\n${staged.body.html ?? ""}`)
        ? await outsider()
        : undefined
    return {
      body: staged.body,
      ...(someone ? { note: quotedTextNote(someone) } : {}),
    }
  }
  if (args.quoteOriginal === false) return { body: given }
  if (args.quoteOriginal === undefined) {
    if (!quoted) {
      const foreign = FOREIGN_QUOTE.test(
        `${staged.body.text ?? ""}\n${staged.body.html ?? ""}`,
      )
      return {
        body: given,
        ...(foreign
          ? {
              note:
                "The staged body held quoted text in a format this tool did not write, and it was replaced along " +
                "with the old wording. Pass `quoteOriginal: true` with the text to quote the original below it.",
            }
          : {}),
      }
    }
    const someone = await outsider()
    if (someone) return { body: given, note: quoteLeftOffNote(someone) }
  }

  // The staged quote, below the new text in each part given; the original
  // is read only when a part given has no staged quote to keep.
  const fromTails =
    quoted &&
    (args.text === undefined || tails.text !== undefined) &&
    (args.html === undefined || tails.html !== undefined)
  if (fromTails) {
    return {
      body: {
        ...(args.text === undefined
          ? {}
          : { text: `${args.text}\n\n${tails.text}` }),
        ...(args.html === undefined
          ? {}
          : { html: `${args.html}\n${tails.html}` }),
      },
    }
  }
  const o = await theOriginal()
  if (!o) {
    return {
      body: given,
      note: "The message this draft replies to could not be found, so no quote was re-attached: the body is exactly the text given.",
    }
  }
  return { body: quoteBelow(given, o) }
}

/** Reads the draft `args.draftId` names, or the refusal to edit it. */
async function readStaged(
  client: ImapFlow,
  folder: { path: string; uidValidity: bigint },
  draftId: string,
): Promise<Staged | ToolResult> {
  const notFound = errorResult(
    `Draft not found: ${draftId}. Nothing was changed. Find it with list_drafts.`,
  )
  const uid = await resolveDraft(client, folder, draftId)
  if (uid === undefined) {
    return (await elsewhere(client, draftId, notADraft)) ?? notFound
  }
  const msg = await client.fetchOne(
    String(uid),
    {
      uid: true,
      flags: true,
      emailId: true,
      source: true,
      bodyStructure: true,
    },
    { uid: true },
  )
  if (!msg || !msg.source) return notFound
  const flags = msg.flags ?? new Set<string>()
  if (!flags.has("\\Draft")) {
    return notADraft(
      draftId,
      messageId({ uid, emailId: msg.emailId }, folder.path, folder.uidValidity),
    )
  }
  if (flags.has(SENDING_KEYWORD)) {
    return errorResult(
      `An earlier send of ${draftId} failed without saying whether the message went out, or is still ` +
        `running. ${unchanged(draftId)} Check the user's Sent folder with search_emails (mailbox: "Sent") ` +
        "before deciding.",
    )
  }
  // Inline images keep their cid: links, so they stay parts of the edit.
  const parsed = await simpleParser(msg.source, { keepCidLinks: true })
  const body: Body = {
    ...(hasTextPart(msg.bodyStructure) ? { text: parsed.text ?? "" } : {}),
    ...(typeof parsed.html === "string" ? { html: parsed.html } : {}),
  }
  return {
    uid,
    parsed,
    body,
    flags,
    attachedEmail: hasAttachedEmail(msg.bodyStructure),
  }
}

/**
 * Whether the message carries an email as a message/rfc822 part, as a mail
 * app's "forward as attachment" does. mailparser reads such a part into the
 * body, so a rebuild cannot carry it across.
 */
function hasAttachedEmail(node?: MessageStructureObject): boolean {
  if (!node) return false
  if (node.type.toLowerCase() === "message/rfc822") return true
  return (node.childNodes ?? []).some(hasAttachedEmail)
}

const notADraft = (draftId: string, id: string) =>
  errorResult(
    `${draftId} is not a draft — it has already been sent or received, and cannot be edited. ` +
      `Read it with get_email, passing id ${id}.`,
  )

/** Why the body given cannot be staged on this draft, if it can't. */
function bodyRefusal(
  args: UpdateDraftArgs,
  staged: Body,
  forward: boolean,
): ToolResult | undefined {
  if (forward && args.quoteOriginal !== undefined) {
    return errorResult(
      `\`quoteOriginal\` applies to replies, and draft ${args.draftId} is a forward: the forwarded message is ` +
        "always kept below the note. The draft was left unchanged. Pass only the new `text`/`html` note.",
    )
  }
  if (forward) return undefined
  const hasText = args.text !== undefined || staged.text !== undefined
  const hasHtml = args.html !== undefined || staged.html !== undefined
  if (!(hasText && hasHtml)) return undefined
  const [given, stale] =
    args.text !== undefined && args.html === undefined
      ? ["text", "html"]
      : args.html !== undefined && args.text === undefined
        ? ["html", "text"]
        : []
  if (!given) return undefined
  return errorResult(
    `Only \`${given}\` was given, but the edited draft would have both a plain-text and an HTML body — the ` +
      `\`${stale}\` version would not say the same, and that is the one most mail clients ` +
      "show. Pass both `text` and `html`, or stage a fresh draft with create_draft. Nothing was changed.",
  )
}

/**
 * The staged files as MailComposer takes them. An image the HTML shows by
 * its cid keeps it, inside multipart/related or not (Apple Mail puts them
 * beside the HTML); `inlineOnly` keeps only those.
 */
function stagedFiles(
  parsed: ParsedMail,
  html: string | undefined,
  inlineOnly: boolean,
): MailComposerAttachment[] {
  const shown = (cid?: string) => showsCid(html, cid)
  return parsed.attachments
    .filter((a) => !inlineOnly || shown(a.cid))
    .map((a) => ({
      filename: a.filename,
      content: a.content,
      contentType: a.contentType,
      ...(shown(a.cid) ? { cid: a.cid } : {}),
    }))
}

/** The flags the new version carries: the staged ones, with its id. */
const revisionFlags = (staged: Set<string>, draftId: string) => [
  ...new Set([
    ...[...staged].filter((f) => {
      const lower = f.toLowerCase()
      return (
        lower !== "\\deleted" &&
        lower !== "\\recent" &&
        !lower.startsWith("$draftid:")
      )
    }),
    "\\Draft",
    draftIdKeyword(draftId),
  ]),
]

export async function updateDraft(
  imap: Imap,
  args: UpdateDraftArgs,
  links?: Links,
): Promise<ToolResult> {
  const refused = argumentRefusal(args)
  if (refused) return refused
  const nothing = unchanged(args.draftId)
  const recipients = parseRecipients(args, nothing)
  if (isError(recipients)) return recipients
  const pending =
    args.attachments === undefined
      ? undefined
      : decodeAttachments(args.attachments, nothing)
  if (pending && isError(pending)) return pending

  return imap(async (client) => {
    // Before Drafts is opened: a mailbox attachment selects its own folder.
    const files =
      pending && (await resolveAttachments(client, pending, links, nothing))
    if (files && isError(files)) return files
    const folder = await openDraftsFolder(client)
    if (!folder) {
      return errorResult(
        `This account has no Drafts folder, so there is no draft ${args.draftId} to edit.`,
      )
    }
    const staged = await readStaged(client, folder, args.draftId)
    if (isError(staged)) return staged

    // Without UIDPLUS the expunge of the old version is a plain EXPUNGE,
    // which would take every message marked \Deleted in Drafts.
    if (!client.capabilities.has("UIDPLUS")) {
      const deleted = await client.search({ deleted: true }, { uid: true })
      if (deleted && deleted.some((other) => other !== staged.uid)) {
        return errorResult(
          `The server cannot replace ${args.draftId} without also removing the other messages marked deleted in ` +
            `${folder.path}. ${nothing} The user can edit the draft in their mail app.`,
        )
      }
    }

    // Rebuilt, it would lose the attached email and carry its text in the
    // body, unless this edit replaces both.
    const bodyGiven = args.text !== undefined || args.html !== undefined
    if (
      staged.attachedEmail &&
      !(bodyGiven && args.attachments !== undefined)
    ) {
      return errorResult(
        `Draft ${args.draftId} carries an email as an attachment, which this tool cannot carry across an edit. ` +
          `${nothing} Ask the user to edit it in their mail app, or pass both the body (text/html) and ` +
          "attachments to replace everything but the recipients and subject.",
      )
    }

    const { parsed } = staged
    // A reply quoting a forward is still a reply: create_draft's forwards
    // never set In-Reply-To.
    const forward = parsed.inReplyTo ? undefined : forwardTails(staged.body)
    const bodyRefused = bodyRefusal(args, staged.body, forward !== undefined)
    if (bodyRefused) return bodyRefused

    const before = {
      to: mailboxesOf(parsed.to),
      cc: mailboxesOf(parsed.cc),
      bcc: mailboxesOf(parsed.bcc),
    }
    const to = recipients.to ?? before.to
    const cc = recipients.cc ?? before.cc
    const bcc = recipients.bcc ?? before.bcc
    const added = [...to, ...cc, ...bcc].filter(
      notOn([...before.to, ...before.cc, ...before.bcc].map((m) => m.address)),
    )

    let body: Body
    let note: string | undefined
    if (forward) {
      body =
        args.text === undefined && args.html === undefined
          ? staged.body
          : forwardBody(args, forward)
    } else if (parsed.inReplyTo) {
      ;({ body, note } = await replyBody(client, args, staged, added))
    } else {
      body =
        args.text === undefined && args.html === undefined
          ? staged.body
          : supplied(args)
    }

    const attachments = files
      ? [...files, ...stagedFiles(parsed, body.html, true)]
      : stagedFiles(parsed, body.html, false)
    const node = new MailComposer({
      from: mailboxesOf(parsed.from).map(formatMailbox).join(", ") || undefined,
      replyTo:
        mailboxesOf(parsed.replyTo).map(formatMailbox).join(", ") || undefined,
      to: to.map(formatMailbox),
      cc: cc.map(formatMailbox),
      bcc: bcc.map(formatMailbox),
      subject: args.subject ?? parsed.subject ?? "",
      text: body.text ?? (body.html === undefined ? "" : undefined),
      html: body.html,
      inReplyTo: parsed.inReplyTo,
      references: parsed.references,
      messageId: parsed.messageId,
      attachments,
      disableFileAccess: true,
      disableUrlAccess: true,
    }).compile()
    // A draft keeps its Bcc, so the mail app sends to them as well.
    node.keepBcc = true
    const message = await node.build().catch((err: unknown) => err as Error)
    if (message instanceof Error) {
      return errorResult(
        `The edited draft could not be composed: ${errorMessage(message)}. ${nothing}`,
      )
    }

    // The id the draft keeps, or a new one for a draft from a mail app.
    const ownId = draftIdOf({ uid: staged.uid, flags: staged.flags }, folder)
    const token = decodeMessageId(ownId)?.kind === "uid" ? randomUUID() : ownId

    let saved: Awaited<ReturnType<typeof appendKeepingKeywords>>
    try {
      saved = await appendKeepingKeywords(
        client,
        folder.path,
        message,
        revisionFlags(staged.flags, token),
      )
    } catch (err) {
      return errorResult(
        `The server refused the edited draft: ${errorMessage(err)}. ${nothing}`,
      )
    }
    const { appended, keywordsDropped } = saved
    if (!appended) {
      return errorResult(`The server refused the edited draft. ${nothing}`)
    }

    // Back to Drafts: finding the original may have opened other folders.
    await client.mailboxOpen(folder.path)
    const newUid =
      appended.uid ??
      (keywordsDropped
        ? ((await newestWithMessageId(client, node.messageId())) ?? 0)
        : Math.max(
            0,
            ...((await client.search(
              { keyword: draftIdKeyword(token), deleted: false },
              { uid: true },
            )) || []),
          ))
    if (keywordsDropped && newUid === 0) {
      return errorResult(
        `The server did not say where it saved the edited draft, so it has no draftId. The pre-edit copy (${draftMessageId(folder, staged.uid)}) is still in Drafts. Find both with list_drafts before editing again.`,
      )
    }
    let draftId = token
    if (newUid > 0) {
      const fresh = await client.fetchOne(
        String(newUid),
        { uid: true, flags: true },
        { uid: true },
      )
      // A server that keeps no keywords names the draft by its UID.
      if (fresh)
        draftId = draftIdOf({ uid: newUid, flags: fresh.flags }, folder)
    }

    // Only now that the new version exists does the old one go.
    const removed = await client
      .messageDelete(String(staged.uid), { uid: true })
      .catch(() => false)
    const oldId = draftMessageId(folder, staged.uid)
    const leftover = removed
      ? []
      : [
          `Note: the pre-edit copy (${oldId}) could not be removed and is still in Drafts. draftId ${draftId} ` +
            `names the edited version. With the user's OK, remove the old copy with delete_draft, passing ${oldId}.`,
        ]

    const heading =
      args.draftId === draftId
        ? "Draft updated and still unsent — the draftId is unchanged."
        : `Draft updated and still unsent. Its draftId is ${draftId}; use that from now on.`
    const shown = formatDraft({
      parsed: await simpleParser(message, { keepCidLinks: true }),
      hasText: body.text !== undefined || body.html === undefined,
      ...(newUid > 0 ? { messageId: draftMessageId(folder, newUid) } : {}),
    })
    return textResult(
      [
        heading,
        `draftId: ${draftId}`,
        shown,
        ...(note ? [note] : []),
        ...leftover,
      ].join("\n"),
    )
  })
}

export function registerUpdateDraft(
  imap: Imap,
  server: McpServer,
  links?: Links,
) {
  server.registerTool(
    "update_draft",
    {
      title: "Update draft",
      description: UPDATE_DRAFT_DESCRIPTION,
      inputSchema: z.object(updateDraftShape),
      annotations: ACCOUNT_DESTRUCTIVE,
    },
    async (args) => updateDraft(imap, args, links),
  )
}
