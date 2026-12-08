// The Drafts folder and the drafts in it, shared by the draft tools: where
// the folder is, the id a draft keeps across edits, finding a draft by that
// id, and the draft's lines as langmail-mcp's draft tools print them.

import type { ImapFlow, ListResponse, MessageStructureObject } from "imapflow"
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser"

import { decodeMessageId, encodeMessageId, formatSize } from "./imap.js"

/**
 * The keyword that carries a draft's id, as langmail-mcp's draft tools set
 * it, so the draft keeps its id while it is edited and a keyword search of
 * the Drafts folder finds it.
 */
export const draftIdKeyword = (draftId: string) => `$draftid:${draftId}`

const KEYWORD_PREFIX = "$draftid:"

// A draftId that can sit in a keyword: an atom, as create_draft's UUIDs are.
const TOKEN = /^[\w-]{1,255}$/

/** Folders tried in order when the server marks none as `\Drafts`. */
const FALLBACK_DRAFTS_FOLDERS = ["INBOX.Drafts", "Drafts"]

const PREVIEW_CHARS = 500

/**
 * Returns the path of the folder the server marks with the `\Drafts`
 * special-use attribute (RFC 6154), or undefined if none is marked.
 */
export function findDraftsFolder(folders: ListResponse[]): string | undefined {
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

/** A draft as staged: the parsed message and whether it has a text part. */
export interface StagedDraft {
  parsed: ParsedMail
  hasText: boolean
}

/** Whether the message has a text/plain part of its own, not an attachment. */
function hasTextPart(node?: MessageStructureObject): boolean {
  if (!node) return false
  if (node.type.toLowerCase() === "message/rfc822") return false
  if (node.childNodes?.length) return node.childNodes.some(hasTextPart)
  return (
    node.type.toLowerCase() === "text/plain" &&
    node.disposition?.toLowerCase() !== "attachment"
  )
}

/** Fetches and parses the draft at `uid` in the open folder. */
export async function readDraft(
  client: ImapFlow,
  uid: number,
): Promise<StagedDraft | undefined> {
  const msg = await client.fetchOne(
    String(uid),
    { uid: true, source: true, bodyStructure: true },
    { uid: true },
  )
  if (!msg || !msg.source) return undefined
  return {
    parsed: await simpleParser(msg.source),
    hasText: hasTextPart(msg.bodyStructure),
  }
}

/** The addresses of a parsed header, groups flattened. */
function addressesOf(
  field?: AddressObject | AddressObject[],
): { name: string; address: string }[] {
  const objects = Array.isArray(field) ? field : field ? [field] : []
  const flat = (
    entries: AddressObject["value"],
  ): { name: string; address?: string }[] =>
    entries.flatMap((e) => (e.group ? flat(e.group) : [e]))
  return objects
    .flatMap((o) => flat(o.value))
    .filter((e): e is { name: string; address: string } => Boolean(e.address))
}

const formatAddressList = (field?: AddressObject | AddressObject[]) =>
  addressesOf(field)
    .map((m) => (m.name ? `${m.name} <${m.address}>` : m.address))
    .join(", ")

/**
 * The draft's lines as langmail-mcp's draft tools print them, without the
 * threadId and blobIds IMAP has no equal for.
 */
export function formatDraft({ parsed, hasText }: StagedDraft): string {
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
  lines.push(bodyLine(parsed, hasText))
  const files = parsed.attachments
  if (files.length > 0) {
    lines.push(
      `attachments (${files.length}):`,
      ...files.map(
        (a, i) =>
          `  ${i + 1}. ${[a.filename ?? "(unnamed)", a.contentType || "application/octet-stream", formatSize(a.size)].join(" — ")}`,
      ),
    )
  }
  return lines.join("\n")
}

/**
 * The body preview: the text part, or the HTML's words when the text part
 * is missing or blank. mailparser fills `text` from the HTML when there is
 * no text part, so `hasText` says which one it came from.
 */
function bodyLine(parsed: ParsedMail, hasText: boolean): string {
  const hasHtml = typeof parsed.html === "string"
  const text = parsed.text ?? ""
  const fromText = hasText && (text.trim() !== "" || !hasHtml)
  const kind =
    hasText && hasHtml
      ? fromText
        ? "text + html"
        : "text + html, text part blank, shown from html"
      : hasHtml
        ? "html"
        : "text"
  // Without a text part, mailparser's text is already the HTML's words.
  const words =
    fromText || !hasText
      ? text
      : (parsed.html as string).replace(/<[^>]*>/g, " ")
  const flat = words.replace(/\s+/g, " ").trim()
  const preview = flat
    ? flat.length > PREVIEW_CHARS
      ? `${flat.slice(0, PREVIEW_CHARS)}…`
      : flat
    : !fromText && hasHtml && (parsed.html as string).trim()
      ? "(no text; the html part holds only markup)"
      : "(empty)"
  return `body (${kind}): ${preview}`
}
