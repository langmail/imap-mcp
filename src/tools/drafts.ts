// The Drafts folder and the drafts in it, shared by the draft tools: where
// the folder is, the id a draft keeps across edits, finding a draft by that
// id, and the draft's lines as langmail-mcp's draft tools print them.

import type { ImapFlow, ListResponse, MessageStructureObject } from "imapflow"
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser"

import {
  attachmentBlobId,
  decodeMessageId,
  encodeMessageId,
  formatSize,
} from "./imap.js"

/**
 * The keyword that carries a draft's id, as langmail-mcp's draft tools set
 * it, so the draft keeps its id while it is edited and a keyword search of
 * the Drafts folder finds it.
 */
export const draftIdKeyword = (draftId: string) => `$draftid:${draftId}`

const KEYWORD_PREFIX = "$draftid:"

// A draftId that can sit in a keyword: an atom, as create_draft's UUIDs are.
const TOKEN = /^[\w-]{1,255}$/

/** Whether the server answered with NO or BAD, not a lost connection. */
export const refusedByServer = (err: unknown) => {
  const status = (err as { responseStatus?: unknown } | null)?.responseStatus
  return status === "NO" || status === "BAD"
}

const hasColon = (flag: string) => !flag.startsWith("\\") && flag.includes(":")

/**
 * Appends a message with `flags`. A server that refuses it outright while
 * the flags hold a keyword with a colon, as iCloud refuses `$draftid:`, gets
 * it again without those keywords; `keywordsDropped` says so, and the draft
 * is then named by its UID, like a draft from a mail app.
 */
export async function appendKeepingKeywords(
  client: ImapFlow,
  path: string,
  raw: string | Buffer,
  flags: string[],
): Promise<{
  appended: Awaited<ReturnType<ImapFlow["append"]>>
  keywordsDropped: boolean
}> {
  try {
    return {
      appended: await client.append(path, raw, flags),
      keywordsDropped: false,
    }
  } catch (err) {
    if (!refusedByServer(err) || !flags.some(hasColon)) throw err
    const kept = flags.filter((f) => !hasColon(f))
    return {
      appended: await client.append(path, raw, kept),
      keywordsDropped: true,
    }
  }
}

/**
 * The UID of the newest message in the open folder with this Message-ID
 * header, for a server that reported no UID for an append.
 */
export async function newestWithMessageId(
  client: ImapFlow,
  messageId: string | undefined,
): Promise<number | undefined> {
  if (!messageId) return undefined
  const uids = await client.search(
    { header: { "message-id": messageId }, deleted: false },
    { uid: true },
  )
  return uids && uids.length ? Math.max(...uids) : undefined
}

/** Folders tried in order when the server marks none as `\Drafts`. */
const FALLBACK_DRAFTS_FOLDERS = ["INBOX.Drafts", "Drafts"]

const PREVIEW_CHARS = 500

/**
 * Returns the path of the folder the server marks with the `\Drafts`
 * special-use attribute (RFC 6154), or undefined if none is marked.
 */
function findDraftsFolder(folders: ListResponse[]): string | undefined {
  return folders.find((folder) =>
    [...folder.flags].some((flag) => flag.toLowerCase() === "\\drafts"),
  )?.path
}

/**
 * Opens the folder marked `\Drafts`, or else the first fallback folder that
 * exists, and returns its path and UIDVALIDITY, or undefined when there is
 * none. Read-only opens it with EXAMINE, so nothing in it changes.
 */
export async function openDraftsFolder(
  client: ImapFlow,
  opts: { readOnly?: boolean } = {},
): Promise<{ path: string; uidValidity: bigint } | undefined> {
  const folders = await client.list().catch(() => [])
  const marked = findDraftsFolder(folders)
  const candidates = marked ? [marked] : FALLBACK_DRAFTS_FOLDERS
  for (const path of candidates) {
    try {
      const opened = await client.mailboxOpen(path, {
        readOnly: opts.readOnly ?? false,
      })
      return { path, uidValidity: opened.uidValidity }
    } catch {
      // try the next one
    }
  }
  return undefined
}

/**
 * A draft's id: the token of its `$draftid:` keyword, or, for a draft
 * written in a mail app without one, its folder, UIDVALIDITY and UID as a
 * message id, which never looks like a token. Reading writes nothing.
 */
export function draftIdOf(
  msg: { uid: number; flags?: Set<string> },
  folder: { path: string; uidValidity: bigint },
): string {
  const keyword = [...(msg.flags ?? [])].find((f) =>
    f.toLowerCase().startsWith(KEYWORD_PREFIX),
  )
  const token = keyword?.slice(KEYWORD_PREFIX.length)
  if (token && TOKEN.test(token)) return token
  return encodeMessageId({
    kind: "uid",
    path: folder.path,
    uidValidity: folder.uidValidity.toString(),
    uid: msg.uid,
  })
}

/**
 * The UID of the draft `draftId` names in the open Drafts folder, or
 * undefined when it names none. A message marked \Deleted is gone.
 */
export async function resolveDraft(
  client: ImapFlow,
  folder: { path: string; uidValidity: bigint },
  draftId: string,
): Promise<number | undefined> {
  const ref = decodeMessageId(draftId)
  if (ref?.kind === "uid") {
    if (
      ref.path !== folder.path ||
      ref.uidValidity !== folder.uidValidity.toString()
    ) {
      return undefined
    }
    const uids = await client.search(
      { uid: String(ref.uid), deleted: false },
      { uid: true },
    )
    return uids && uids.includes(ref.uid) ? ref.uid : undefined
  }
  if (!TOKEN.test(draftId)) return undefined
  const uids = await client.search(
    { keyword: draftIdKeyword(draftId), deleted: false },
    { uid: true },
  )
  // Two copies share the id only after a copy by hand: the newest wins.
  return uids && uids.length > 0 ? Math.max(...uids) : undefined
}

/**
 * A draft as staged: the parsed message, whether it has a text part, and
 * the message id its files' blobIds are built on, when it is known.
 */
export interface StagedDraft {
  parsed: ParsedMail
  hasText: boolean
  flags?: Set<string>
  messageId?: string
}

/** The message id of the draft at `uid`, which no other message ever gets. */
export const draftMessageId = (
  folder: { path: string; uidValidity: bigint },
  uid: number,
) =>
  encodeMessageId({
    kind: "uid",
    path: folder.path,
    uidValidity: folder.uidValidity.toString(),
    uid,
  })

/** Whether the HTML body shows the image with this Content-ID. */
export const showsCid = (html: string | undefined, cid?: string) =>
  Boolean(cid && html?.includes(`cid:${cid}`))

/** Whether the message has a text/plain part of its own, not an attachment. */
export function hasTextPart(node?: MessageStructureObject): boolean {
  if (!node) return false
  if (node.type.toLowerCase() === "message/rfc822") return false
  if (node.childNodes?.length) return node.childNodes.some(hasTextPart)
  return (
    node.type.toLowerCase() === "text/plain" &&
    node.disposition?.toLowerCase() !== "attachment"
  )
}

/**
 * Fetches and parses the draft at `uid` in the open `folder`. Inline images
 * keep their cid: links, so the listing can tell them from attached files.
 */
export async function readDraft(
  client: ImapFlow,
  folder: { path: string; uidValidity: bigint },
  uid: number,
): Promise<StagedDraft | undefined> {
  const msg = await client.fetchOne(
    String(uid),
    { uid: true, source: true, bodyStructure: true, flags: true },
    { uid: true },
  )
  if (!msg || !msg.source) return undefined
  return {
    parsed: await simpleParser(msg.source, { keepCidLinks: true }),
    hasText: hasTextPart(msg.bodyStructure),
    flags: msg.flags,
    messageId: draftMessageId(folder, uid),
  }
}

/** One address of a header. */
export interface Mailbox {
  name: string
  address: string
}

export const formatMailbox = (m: Mailbox) =>
  m.name ? `${m.name} <${m.address}>` : m.address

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

const formatAddressList = (field?: AddressObject | AddressObject[]) =>
  mailboxesOf(field).map(formatMailbox).join(", ")

/** HTML as plain text: line breaks kept, tags dropped, common entities decoded. */
export const htmlToText = (html: string) =>
  html
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim()

/**
 * The draft's lines as langmail-mcp's draft tools print them, without the
 * threadId IMAP has no equal for.
 */
export function formatDraft(staged: StagedDraft): string {
  const { parsed, hasText } = staged
  const lines = [
    `from: ${formatAddressList(parsed.from)}`,
    `to: ${formatAddressList(parsed.to) || "(none)"}`,
  ]
  const cc = formatAddressList(parsed.cc)
  if (cc) lines.push(`cc: ${cc}`)
  const bcc = formatAddressList(parsed.bcc)
  if (bcc) lines.push(`bcc: ${bcc}`)
  lines.push(`subject: ${parsed.subject || "(no subject)"}`)
  if (parsed.inReplyTo || parsed.references) {
    lines.push(
      "threading: In-Reply-To/References set — this message continues an existing conversation",
    )
  }
  lines.push(bodyLine(parsed, hasText), ...formatDraftFiles(staged))
  return lines.join("\n")
}

/**
 * The draft's files, each with the blobId update_draft and create_draft take
 * to attach it again. The blobId names this version of the draft, so an edit
 * gives every file a new one. An image the HTML body shows stays with the
 * body through edits and gets none.
 */
export function formatDraftFiles({
  parsed,
  messageId,
}: Pick<StagedDraft, "parsed" | "messageId">): string[] {
  const files = parsed.attachments
  if (files.length === 0) return []
  const html = typeof parsed.html === "string" ? parsed.html : undefined
  return [
    `attachments (${files.length}):`,
    ...files.map((a, i) => {
      const fields = [
        a.filename ?? "(unnamed)",
        a.contentType || "application/octet-stream",
        formatSize(a.size),
      ]
      if (showsCid(html, a.cid)) fields.push("inline, stays with the body")
      else if (messageId) {
        fields.push(`blobId: ${attachmentBlobId(messageId, a.partId ?? "1")}`)
      }
      return `  ${i + 1}. ${fields.join(" — ")}`
    }),
  ]
}

/**
 * The body preview: the text part, or the HTML's words when the text part
 * is missing or blank. mailparser fills `text` from the HTML only when the
 * HTML is the root part, so `hasText` says whether `text` is a part of its own.
 */
function bodyLine(parsed: ParsedMail, hasText: boolean): string {
  const html = typeof parsed.html === "string" ? parsed.html : undefined
  const text = hasText ? (parsed.text ?? "") : ""
  const fromText = hasText && (text.trim() !== "" || html === undefined)
  const kind =
    hasText && html !== undefined
      ? fromText
        ? "text + html"
        : "text + html, text part blank, shown from html"
      : html !== undefined
        ? "html"
        : "text"
  const words = fromText
    ? text
    : html !== undefined
      ? htmlToText(html)
      : (parsed.text ?? "")
  const flat = words.replace(/\s+/g, " ").trim()
  const preview = flat
    ? flat.length > PREVIEW_CHARS
      ? `${flat.slice(0, PREVIEW_CHARS)}…`
      : flat
    : !fromText && html?.trim()
      ? "(no text; the html part holds only markup)"
      : "(empty)"
  return `body (${kind}): ${preview}`
}
