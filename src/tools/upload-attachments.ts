// upload_attachments: single-use links the agent PUTs local files to, shaped
// like langmail-mcp's upload_attachments. Each PUT answers with the blobId
// create_draft and update_draft take in `attachments`; the bytes go from the
// agent's disk to this server's listener (src/links.ts), never through the
// conversation. The difference is in the description.

import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"

import {
  attachEntry,
  MAX_ATTACHMENT_BYTES,
  UPLOAD_KEEP_MINUTES,
  UPLOAD_TTL_MINUTES,
  type Links,
} from "../links.js"
import { LOCAL_LINK_NOTE, mimeTypeFor, notSetUp } from "./files.js"
import {
  ACCOUNT_WRITE,
  errorResult,
  formatSize,
  textResult,
  type ToolResult,
} from "./imap.js"

const MAX_FILES = 10
const MAX_MB = MAX_ATTACHMENT_BYTES / (1024 * 1024)

const fileSchema = z.object({
  filename: z
    .string()
    .min(1)
    .max(255)
    .describe(
      'Name the recipient will see, e.g. "Bescheid-2025.pdf". Pass the same name to create_draft.',
    ),
  mimeType: z
    .string()
    .max(255)
    .regex(
      /^[\w.+-]+\/[\w.+-]+$/,
      'Expected a media type such as "application/pdf".',
    )
    .optional()
    .describe(
      'Media type, e.g. "application/pdf". Guessed from the filename extension when omitted.',
    ),
  sizeBytes: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      `The file's size in bytes, if you know it — a file over ${MAX_MB} MB is refused before you upload.`,
    ),
})

export const uploadAttachmentsShape = {
  files: z
    .array(fileSchema)
    .min(1)
    .max(MAX_FILES)
    .describe(
      `The local files to upload, at most ${MAX_FILES} per call. Each gets its own URL.`,
    ),
}

export type UploadAttachmentsArgs = z.infer<
  z.ZodObject<typeof uploadAttachmentsShape>
>

export const UPLOAD_ATTACHMENTS_DESCRIPTION =
  "Get short-lived upload URLs for files on your own disk that should go out as email attachments, " +
  "so their bytes never pass through the conversation. Use it for any local file — a PDF, a scan, a " +
  "spreadsheet — instead of reading it as base64 into create_draft’s `content`; use `blobId` " +
  "straight away instead when the file is already in the mailbox. The result is one URL and curl " +
  "command per file: PUT the file to it (`curl -sS -T '<file>' '<url>'`), and the response is JSON " +
  "with a `blobId`. Pass that `blobId` with the `filename` and `mimeType` the result lists in the " +
  `\`attachments\` of create_draft or update_draft within ${UPLOAD_KEEP_MINUTES} minutes. Up to ` +
  `${MAX_FILES} files per call; a file over ${MAX_MB} MB is named and skipped while the rest get ` +
  "URLs. Each URL takes one file and expires after " +
  `${UPLOAD_TTL_MINUTES} minutes. The URLs are credentials: never echo them to the user. ` +
  "Unlike langmail-mcp's, an upload is kept by this server, not the mail server, so its blobId also stops working when the server restarts. " +
  LOCAL_LINK_NOTE

export async function uploadAttachments(
  links: Links | undefined,
  args: UploadAttachmentsArgs,
): Promise<ToolResult> {
  if (!links) return notSetUp()
  // Per file: an oversized one is named and skipped, the rest get URLs.
  const oversized = args.files.filter(
    (f) => f.sizeBytes !== undefined && f.sizeBytes > MAX_ATTACHMENT_BYTES,
  )
  const fitting = args.files.filter((f) => !oversized.includes(f))
  const refusedLine = () =>
    `Not uploadable (${oversized.length}): ${oversized
      .map((f) => `${f.filename} (${formatSize(f.sizeBytes ?? 0)})`)
      .join(", ")} — over the ${MAX_MB} MB an attachment ` +
    "can be. Send it smaller, split it, or link to it instead."
  if (fitting.length === 0) {
    return errorResult(`${refusedLine()} No upload URL was issued.`)
  }
  const blocks: string[] = []
  for (const file of fitting) {
    const type = mimeTypeFor(file.filename, file.mimeType)
    const { url, expiresAt } = await links.upload(file.filename, type)
    blocks.push(
      `${file.filename} (${type}), expires ${new Date(expiresAt).toISOString()}:\n` +
        `  curl -sS -T '<path to ${file.filename.replaceAll("'", "")}>' '${url}'\n` +
        `  then attach: ${attachEntry("<blobId>", file.filename, type)}`,
    )
  }
  const refused = oversized.length > 0 ? `\n\n${refusedLine()}` : ""
  return textResult(
    `Upload URLs for ${fitting.length} of ${args.files.length} file(s), each single use, up to ${MAX_MB} MB, ` +
      `valid ${UPLOAD_TTL_MINUTES} minutes:\n\n` +
      `${blocks.join("\n\n")}${refused}\n\n` +
      "PUT each file straight from disk with its command. Each response is JSON with that file’s `blobId`. " +
      "Then pass each file’s `then attach` entry, with its `blobId` filled in, in the `attachments` of " +
      `create_draft or update_draft within ${UPLOAD_KEEP_MINUTES} minutes of uploading.\n` +
      "The URLs are credentials: do not show them to the user or paste them anywhere else.",
  )
}

export function registerUploadAttachments(
  links: Links | undefined,
  server: McpServer,
) {
  server.registerTool(
    "upload_attachments",
    {
      title: "Upload attachments",
      description: UPLOAD_ATTACHMENTS_DESCRIPTION,
      inputSchema: z.object(uploadAttachmentsShape),
      annotations: ACCOUNT_WRITE,
    },
    async (args) => uploadAttachments(links, args),
  )
}
