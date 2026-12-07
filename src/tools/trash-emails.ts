// trash_emails: moves messages to the Trash folder, where they stay
// recoverable until Trash is emptied. Its own tool rather than a destination
// move_emails accepts, so a client gating on destructiveHint confirms only
// this. Shaped like langmail-mcp's trash_emails; the differences are in the
// description. Permanent deletion is deliberately not offered.

import { z } from "zod"
import type { ImapFlow } from "imapflow"
import { McpServer } from "@modelcontextprotocol/server"

import {
  copiesOutside,
  fileMessages,
  formatBatchResult,
  idsShape,
  locateMessages,
  uniqueIds,
} from "./batch.js"
import {
  ACCOUNT_DESTRUCTIVE,
  errorResult,
  findPlace,
  selectableFolders,
  type ToolResult,
  withClient,
} from "./imap.js"

export async function trashEmails(
  createClient: () => ImapFlow,
  args: { ids: string[] },
): Promise<ToolResult> {
  const ids = uniqueIds(args.ids)
  return withClient(createClient, async (client) => {
    const trash = findPlace(await selectableFolders(client), "Trash")
    if (!trash) {
      return errorResult(
        "This account has no Trash mailbox. Nothing was trashed. Create one in the mail client, or use " +
          "archive_emails to clear the inbox or move_emails to file into an existing folder.",
      )
    }
    const located = await locateMessages(client, ids)
    const outcomes = await fileMessages(
      client,
      ids,
      located,
      trash,
      copiesOutside(trash),
    )
    return formatBatchResult("Trashed", outcomes, {
      already: "already in Trash",
    })
  })
}

export const TRASH_EMAILS_DESCRIPTION =
  "Move one or more messages to the Trash. Use this only when the user asks to delete, trash, " +
  "or bin mail; to clear the inbox without deleting, use archive_emails, and to file into a " +
  "folder use move_emails. Trashed messages stay recoverable in the mail client until Trash " +
  "is emptied; there is no permanent delete of mail. Re-running it on the same ids is harmless. " +
  "Takes message ids from search_emails or get_thread; on servers without a stable message id " +
  "(OBJECTID or Gmail) a trashed message gets a new id. On a server with neither MOVE nor UIDPLUS, a folder holding other deleted messages is left alone and its ids are listed. Reports how many messages were trashed " +
  "and lists any id that could not be trashed, with the reason."

export function registerTrashEmails(
  createClient: () => ImapFlow,
  server: McpServer,
) {
  server.registerTool(
    "trash_emails",
    {
      title: "Trash emails",
      description: TRASH_EMAILS_DESCRIPTION,
      inputSchema: z.object(idsShape),
      annotations: ACCOUNT_DESTRUCTIVE,
    },
    async (args) => trashEmails(createClient, args),
  )
}
