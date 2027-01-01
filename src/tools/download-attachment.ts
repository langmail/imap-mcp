// download_attachment: a link that saves one attachment to disk, shaped like
// langmail-mcp's download_attachment. The bytes go from IMAP through this
// server's listener (src/links.ts) to the agent's disk, never through the
// conversation; the difference is in the description.

import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"

import { DOWNLOAD_TTL_HOURS, type Links } from "../links.js"
import {
  capUtf8,
  LOCAL_LINK_NOTE,
  notSetUp,
  shellSafeFilename,
} from "./files.js"
import {
  attachmentsOf,
  decodeMessageId,
  errorResult,
  formatSize,
  locateMessage,
  READ_ONLY,
  textResult,
  type Imap,
  type ToolResult,
} from "./imap.js"

export const downloadAttachmentShape = {
  blobId: z
    .string()
    .min(1)
    .describe(
      "The attachment blobId, as listed by search_emails, get_thread, or get_email for that message.",
    ),
  emailId: z
    .string()
    .min(1)
    .describe(
      "The id of the message the attachment belongs to, as returned by search_emails or get_thread.",
    ),
}

export const DOWNLOAD_ATTACHMENT_DESCRIPTION =
  "Get a short-lived download URL for one email attachment, identified " +
  "by the emailId + blobId that search_emails, get_thread, or get_email lists. The result is metadata " +
  "plus a URL — never the file content. Use it when the user wants an attachment saved to disk or " +
  "opened outside the conversation. Save the file to disk " +
  "out-of-band, e.g. `curl -sS -o '<filename>' '<url>'`; do not fetch " +
  "the URL into the conversation, the file may be large. The URL " +
  `expires after ${DOWNLOAD_TTL_HOURS} hours — re-call this tool for a fresh one. ` +
  "For the whole message as an .eml file use download_email instead. " +
  LOCAL_LINK_NOTE

export async function downloadAttachment(
  imap: Imap,
  links: Links | undefined,
  args: { emailId: string; blobId: string },
): Promise<ToolResult> {
  if (!links) return notSetUp()
  const notFound = errorResult(`Email not found: ${args.emailId}`)
  const ref = decodeMessageId(args.emailId)
  if (!ref) return notFound
  const found = await imap(async (client) => {
    const located = await locateMessage(client, ref)
    if (!located) return undefined
    await client.mailboxOpen(located.path, { readOnly: true })
    const msg = await client.fetchOne(
      String(located.uid),
      { uid: true, bodyStructure: true },
      { uid: true },
    )
    return msg ? attachmentsOf(msg.bodyStructure, args.emailId) : undefined
  })
  if (!found) return notFound
  const part = found.find((a) => a.blobId === args.blobId)
  if (!part?.part) {
    return errorResult(
      `No attachment with blobId ${args.blobId} on message ${args.emailId}.`,
    )
  }
  // The name and type come from the message itself, never from the caller.
  const name = part.name === "(unnamed)" ? "attachment" : part.name
  const url = await links.download({
    messageId: args.emailId,
    part: part.part,
    name,
    type: part.type,
  })
  return textResult(
    `${name} (${part.type}, ${formatSize(part.size)})\n` +
      `Download URL (expires in ${DOWNLOAD_TTL_HOURS} hours):\n` +
      `${url}\n\n` +
      "Save it straight to a file, e.g.:\n" +
      `  curl -sS -o '${capUtf8(shellSafeFilename(name, "attachment"), 200)}' '${url}'\n` +
      "Do not fetch this URL into the conversation — the file may be large.",
  )
}

export function registerDownloadAttachment(
  imap: Imap,
  links: Links | undefined,
  server: McpServer,
) {
  server.registerTool(
    "download_attachment",
    {
      title: "Download attachment",
      description: DOWNLOAD_ATTACHMENT_DESCRIPTION,
      inputSchema: z.object(downloadAttachmentShape),
      annotations: READ_ONLY,
    },
    async (args) => downloadAttachment(imap, links, args),
  )
}
