// get_email: one message's recipients, folders and readable body, by the id
// search_emails returns. Shaped like langmail-mcp's get_email; the
// differences are in the description.

import type { FetchMessageObject, ImapFlow } from "imapflow"
// A default import: langmail is a CommonJS (napi) module, and Node does not
// find its named exports from ESM.
import langmail from "langmail"
import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"

import {
  attachmentsOf,
  decodeMessageId,
  errorResult,
  formatAddresses,
  formatAttachmentLine,
  formatDate,
  locateMessage,
  messageTags,
  READ_ONLY,
  SAFETY_LINE,
  textResult,
  type ToolResult,
  type Imap,
} from "./imap.js"

// Larger messages skip the download-and-clean path: attachments are inside
// the raw message, so a big one means buffering megabytes for the body.
const MAX_RAW_MESSAGE_BYTES = 10_000_000
// Caps the body so a huge newsletter cannot blow the token budget.
const MAX_BODY_CHARS = 100_000

export const getEmailShape = {
  id: z
    .string()
    .min(1)
    .describe("The message id, as returned by search_emails or get_thread."),
}

const notFound = (id: string): ToolResult =>
  errorResult(
    `Email not found: ${id}. It may have been deleted, or moved on a server without a stable message id. Find it again with search_emails.`,
  )

/** The whole message through langmail, or null when that path is unavailable. */
function cleanedBody(source: Buffer | undefined): string | null {
  if (!source) return null
  try {
    const processed = langmail.preprocessWithOptions(source, {
      maxBodyLength: MAX_BODY_CHARS,
      // The agent opened this message, so nothing is silently dropped.
      stripQuotes: false,
      stripSignature: false,
    })
    return processed.body.trim() || null
  } catch {
    return null
  }
}

/** The first text/plain part, for messages too large for the raw path. */
async function plainTextBody(
  client: ImapFlow,
  msg: FetchMessageObject,
): Promise<string | null> {
  const find = (node = msg.bodyStructure): string | undefined => {
    if (!node) return undefined
    // Not into a forwarded message: its text is not this message's body.
    if (node.type.toLowerCase() === "message/rfc822") return undefined
    if (node.childNodes?.length) {
      for (const child of node.childNodes) {
        const part = find(child)
        if (part) return part
      }
      return undefined
    }
    return node.type.toLowerCase() === "text/plain" &&
      node.disposition?.toLowerCase() !== "attachment"
      ? (node.part ?? "1")
      : undefined
  }
  const part = find()
  if (!part) return null
  const { content } = await client.download(String(msg.uid), part, {
    uid: true,
    maxBytes: MAX_BODY_CHARS,
  })
  if (!content) return null
  const chunks: Buffer[] = []
  for await (const chunk of content) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString("utf8").trim() || null
}

/**
 * The body as get_email shows it: cleaned through langmail, or the first
 * text/plain part of a message over 10 MB; null without either. `msg` is
 * fetched with uid, size and bodyStructure, in a folder opened read-only.
 */
export async function readableBody(
  client: ImapFlow,
  msg: FetchMessageObject,
): Promise<string | null> {
  let body: string | null = null
  if (msg.size !== undefined && msg.size <= MAX_RAW_MESSAGE_BYTES) {
    // BODY.PEEK[] in a folder opened read-only: \Seen stays as it was.
    const raw = await client.fetchOne(
      String(msg.uid),
      { source: true },
      { uid: true },
    )
    body = cleanedBody(raw ? raw.source : undefined)
  }
  return body ?? (await plainTextBody(client, msg))
}

export async function getEmail(imap: Imap, id: string): Promise<ToolResult> {
  const ref = decodeMessageId(id)
  if (!ref) {
    return errorResult(
      `Not a message id: ${id}. Pass an id exactly as search_emails or get_thread printed it.`,
    )
  }
  return imap(async (client) => {
    const located = await locateMessage(client, ref)
    if (!located) return notFound(id)
    await client.mailboxOpen(located.path, { readOnly: true })
    const msg = await client.fetchOne(
      String(located.uid),
      {
        uid: true,
        envelope: true,
        flags: true,
        internalDate: true,
        size: true,
        bodyStructure: true,
      },
      { uid: true },
    )
    if (!msg) return notFound(id)

    const { envelope } = msg
    const header = [
      `Subject: ${envelope?.subject || "(no subject)"}`,
      `From: ${formatAddresses(envelope?.from) || "(unknown sender)"}`,
      `To: ${formatAddresses(envelope?.to) || "(none)"}`,
    ]
    const cc = formatAddresses(envelope?.cc)
    if (cc) header.push(`Cc: ${cc}`)
    header.push(`Date: ${formatDate(msg.internalDate)}`)
    header.push(`Folders: ${located.folders.join(", ")}`)
    const tags = messageTags(msg.flags)
    if (tags.length > 0) header.push(`Tags: ${tags.join(", ")}`)

    const body = await readableBody(client, msg)

    const attachments = attachmentsOf(msg.bodyStructure, id)
    const attachmentSection =
      attachments.length > 0
        ? `\n\nAttachments (${attachments.length}):\n${attachments.map((a, i) => formatAttachmentLine(i + 1, a)).join("\n")}`
        : ""
    return textResult(
      `${header.join("\n")}\n\n${body ?? "(no text body)"}${attachmentSection}`,
    )
  })
}

export const GET_EMAIL_DESCRIPTION =
  "Fetch a single message's recipients, folders and body by id. Use it when the user wants to read a " +
  "message, or when you need its full text, recipients or attachments to answer them. The body is " +
  "rendered as readable text/markdown regardless of how the sender " +
  "formatted it (HTML newsletters and invoices come back as clean " +
  "markdown, not raw HTML); a message over 10 MB shows only its plain-text part, if it has one. Use the id returned by search_emails or get_thread; on servers without a stable " +
  "message id (OBJECTID or Gmail) the id changes when the message moves to another folder, so " +
  "search again if it is not found. Attachments are listed after the body with filename, media type, " +
  'size and blobId; parts marked "inline" are images referenced by the HTML body (logos, ' +
  "signatures) rather than genuine documents. Attachment contents are never returned here: " +
  "save one to disk with download_attachment (emailId and blobId), or attach it to a draft by its blobId; " +
  "for the message's raw source as an .eml file use download_email. " +
  "This tool never shows bcc; to read a staged draft with its bcc, use get_draft with the draftId from list_drafts. Fetching a message does not mark it read. " +
  SAFETY_LINE

export function registerGetEmail(imap: Imap, server: McpServer) {
  server.registerTool(
    "get_email",
    {
      title: "Get email",
      description: GET_EMAIL_DESCRIPTION,
      inputSchema: z.object(getEmailShape),
      annotations: READ_ONLY,
    },
    async ({ id }) => getEmail(imap, id),
  )
}
