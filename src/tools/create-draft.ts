import { randomUUID } from "node:crypto"
import type { ImapFlow, ListResponse } from "imapflow"
import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"

import { errorMessage, type Imap } from "./imap.js"

/**
 * The keyword that carries a draft's id, as langmail-mcp's draft tools set
 * it, so the draft keeps its id while it is edited and a keyword search of
 * the Drafts folder finds it.
 */
export const draftIdKeyword = (draftId: string) => `$draftid:${draftId}`

/** Folders tried in order when the server marks none as `\Drafts`. */
const FALLBACK_DRAFTS_FOLDERS = ["INBOX.Drafts", "Drafts"]

export function registerCreateDraft(imap: Imap, server: McpServer) {
  server.registerTool(
    "create_draft",
    {
      description: "Creates a draft email message",
      inputSchema: z.object({
        to: z.string(),
        subject: z.string(),
        body: z.string(),
        from: z.string().optional(),
      }),
    },
    async ({ to, subject, body, from }) =>
      imap(async (client) => {
        const draftsPath = await openDraftsFolder(client)

        const message = [
          `From: ${from || process.env.IMAP_USERNAME || ""}`,
          `To: ${to}`,
          `Subject: ${subject}`,
          "",
          body,
        ].join("\r\n")

        const draftId = randomUUID()
        try {
          await client.append(draftsPath, message, [
            "\\Draft",
            draftIdKeyword(draftId),
          ])
        } catch (err) {
          throw new Error(`Failed to create draft: ${errorMessage(err)}`)
        }

        return {
          content: [
            {
              type: "text" as const,
              text: `Draft created successfully for ${to}\ndraftId: ${draftId}`,
            },
          ],
        }
      }),
  )
}

/**
 * Opens the folder marked `\Drafts`, or else the first fallback folder that
 * exists, and returns its path.
 */
async function openDraftsFolder(client: ImapFlow): Promise<string> {
  const folders = await client.list().catch(() => [])
  const marked = findDraftsFolder(folders)
  const candidates = marked ? [marked] : FALLBACK_DRAFTS_FOLDERS

  let lastError: unknown
  for (const path of candidates) {
    try {
      await client.mailboxOpen(path)
      return path
    } catch (err) {
      lastError = err
    }
  }
  throw new Error(`Failed to open drafts folder: ${errorMessage(lastError)}`)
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
