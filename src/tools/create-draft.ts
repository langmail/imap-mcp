import type { ImapFlow, ListResponse } from "imapflow"
import { z } from "zod/v4"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

/** Folders tried in order when the server marks none as `\Drafts`. */
const FALLBACK_DRAFTS_FOLDERS = ["INBOX.Drafts", "Drafts"]

export function registerCreateDraft(
  createClient: () => ImapFlow,
  server: McpServer,
) {
  server.tool(
    "create_draft",
    "Creates a draft email message",
    {
      to: z.string(),
      subject: z.string(),
      body: z.string(),
      from: z.string().optional(),
    },
    async ({ to, subject, body, from }) => {
      const client = createClient()
      // An unhandled "error" event would crash the server; the failing
      // command rejects as well, so the tool call reports it.
      client.on("error", () => {})

      try {
        await client.connect()
      } catch (err) {
        client.close()
        throw new Error(`IMAP connection error: ${errorMessage(err)}`)
      }

      try {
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
              type: "text",
              text: `Draft created successfully for ${to}`,
            },
          ],
        }
      } finally {
        await client.logout().catch(() => client.close())
      }
    },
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

/**
 * imapflow reports a server's NO or BAD as "Command failed" and keeps the
 * server's reason in `responseText`, which is what the user needs to see.
 */
function errorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const { responseText } = err as { responseText?: unknown }
  return typeof responseText === "string" && responseText
    ? responseText
    : err.message
}
