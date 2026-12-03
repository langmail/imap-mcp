// get_email: one message's recipients, folders and readable body, by the id
// search_emails returns. Shaped like langmail-mcp's get_email; the
// differences are in the description.

import type { FetchMessageObject, ImapFlow, ListResponse } from "imapflow"
// A default import: langmail is a CommonJS (napi) module, and Node does not
// find its named exports from ESM.
import langmail from "langmail"
import { z } from "zod/v4"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

import {
  attachmentsOf,
  decodeMessageId,
  examine,
  searchUids,
  errorResult,
  folderLabel,
  formatAddresses,
  formatAttachmentLine,
  formatDate,
  messageTags,
  type MessageRef,
  READ_ONLY,
  SAFETY_LINE,
  selectableFolders,
  sortFolderLabels,
  textResult,
  type ToolResult,
  withClient,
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
    .describe("The message id, as returned by search_emails."),
}

const notFound = (id: string): ToolResult =>
  errorResult(
    `Email not found: ${id}. It may have been deleted, or moved on a server without a stable message id. Find it again with search_emails.`,
  )

/** Where the message is: the folder to fetch it from and every folder it is in. */
interface Located {
  path: string
  uid: number
  folders: string[]
}

async function locate(
  client: ImapFlow,
  ref: MessageRef,
): Promise<Located | undefined> {
  const folders = await selectableFolders(client)
  if (ref.kind === "uid") {
    const folder = folders.find((f) => f.path === ref.path)
    if (!folder) return undefined
    const opened = await client.mailboxOpen(ref.path, { readOnly: true })
    if (opened.uidValidity.toString() !== ref.uidValidity) return undefined
    return { path: ref.path, uid: ref.uid, folders: [folderLabel(folder)] }
  }
  // A stable id: every folder holding it, since one message can be in
  // several (Gmail labels).
  let first: { folder: ListResponse; uid: number } | undefined
  const labels: string[] = []
  for (const folder of folders) {
    const opened = await examine(client, folder.path)
    if (!opened || opened.exists === 0) continue
    const uids = await searchUids(client, { emailId: ref.emailId }, folder.path)
    if (uids.length === 0) continue
    first ??= { folder, uid: uids[0] }
    labels.push(folderLabel(folder))
  }
  if (!first) return undefined
  return {
    path: first.folder.path,
    uid: first.uid,
    folders: sortFolderLabels(labels),
  }
}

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

export async function getEmail(
  createClient: () => ImapFlow,
  id: string,
): Promise<ToolResult> {
  const ref = decodeMessageId(id)
  if (!ref) {
    return errorResult(
      `Not a message id: ${id}. Pass an id exactly as search_emails printed it.`,
    )
  }
  return withClient(createClient, async (client) => {
    const located = await locate(client, ref)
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

    let body: string | null = null
    if (msg.size !== undefined && msg.size <= MAX_RAW_MESSAGE_BYTES) {
      // BODY.PEEK[] in a folder opened read-only: \Seen stays as it was.
      const raw = await client.fetchOne(
        String(located.uid),
        { source: true },
        { uid: true },
      )
      body = cleanedBody(raw ? raw.source : undefined)
    }
    body ??= await plainTextBody(client, msg)

    const attachments = attachmentsOf(msg.bodyStructure)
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
  "Fetch a single message's recipients, folders and body by id. The body is " +
  "rendered as readable text/markdown regardless of how the sender " +
  "formatted it (HTML newsletters and invoices come back as clean " +
  "markdown, not raw HTML); a message over 10 MB shows only its plain-text part, if it has one. Use the id returned by search_emails; on servers without a stable " +
  "message id (OBJECTID or Gmail) the id changes when the message moves to another folder, so " +
  "search again if it is not found. Attachments are listed after the body with filename, media type " +
  'and size; parts marked "inline" are images referenced by the HTML body (logos, ' +
  "signatures) rather than genuine documents. Attachment contents are never returned here. " +
  "This tool never shows bcc. Fetching a message does not mark it read. " +
  SAFETY_LINE

export function registerGetEmail(
  createClient: () => ImapFlow,
  server: McpServer,
) {
  server.registerTool(
    "get_email",
    {
      title: "Get email",
      description: GET_EMAIL_DESCRIPTION,
      inputSchema: getEmailShape,
      annotations: READ_ONLY,
    },
    async ({ id }) => getEmail(createClient, id),
  )
}
