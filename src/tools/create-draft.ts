import type { ImapFlow, ListResponse } from "imapflow"
import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"

import { errorMessage, withClient } from "./imap.js"

/** Folders tried in order when the server marks none as `\Drafts`. */
const FALLBACK_DRAFTS_FOLDERS = ["INBOX.Drafts", "Drafts"]

export function registerCreateDraft(
  createClient: () => ImapFlow,
  server: McpServer,
) {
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
      withClient(createClient, async (client) => {
        const draftsPath = await openDraftsFolder(client)

        const message = [
          `From: ${from || process.env.IMAP_USERNAME || ""}`,
          `To: ${to}`,
          `Subject: ${subject}`,
          "",
          body,
        ].join("\r\n")

        try {
          await client.append(draftsPath, message, ["\\Draft"])
        } catch (err) {
          throw new Error(`Failed to create draft: ${errorMessage(err)}`)
        }

        return {
          content: [
            {
              type: "text" as const,
              text: `Draft created successfully for ${to}`,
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
