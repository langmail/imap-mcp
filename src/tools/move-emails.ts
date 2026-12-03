// move_emails: files messages into a named folder. Trash is refused, by
// place name and by the folder's special-use attribute, so this tool stays a
// non-destructive write; trash_emails carries that annotation. Shaped like
// langmail-mcp's move_emails; the differences are in the description.

import type { ImapFlow } from "imapflow"
import { z } from "zod/v4"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

import {
  copiesOutside,
  fileMessages,
  formatBatchResult,
  idsShape,
  locateMessages,
  uniqueIds,
} from "./batch.js"
import {
  ACCOUNT_WRITE,
  errorResult,
  placeOf,
  resolveMailbox,
  selectableFolders,
  type ToolResult,
  withClient,
} from "./imap.js"

export const moveEmailsShape = {
  ...idsShape,
  mailbox: z
    .string()
    .min(1)
    .max(200)
    .describe(
      "Destination folder. The standard places — Inbox, Archive, Sent, Drafts, Junk — resolve to " +
        "the folder holding that role whatever the server calls it; any other value must match an " +
        "existing folder name exactly. Folders are never created. Trash is not " +
        "accepted here: use trash_emails.",
    ),
}

export async function moveEmails(
  createClient: () => ImapFlow,
  args: { ids: string[]; mailbox: string },
): Promise<ToolResult> {
  const ids = uniqueIds(args.ids)
  const { mailbox } = args
  const trashRefusal = errorResult(
    `Moving to ${mailbox} is a delete. Use trash_emails instead. Nothing was moved.`,
  )
  if (mailbox.toLowerCase() === "trash") return trashRefusal
  return withClient(createClient, async (client) => {
    const resolved = resolveMailbox(
      await selectableFolders(client),
      mailbox,
      "Nothing was moved.",
    )
    if ("content" in resolved) return resolved
    if (placeOf(resolved)?.name === "Trash") return trashRefusal
    const located = await locateMessages(client, ids)
    const outcomes = await fileMessages(
      client,
      ids,
      located,
      resolved,
      copiesOutside(resolved),
    )
    return formatBatchResult("Moved", outcomes, {
      suffix: ` to ${mailbox}`,
      already: `already only in ${mailbox}`,
    })
  })
}

export const MOVE_EMAILS_DESCRIPTION =
  "Move one or more messages into a folder. They are removed from every folder they were in " +
  'and end up only in the destination (on Gmail they also stay in All Mail). Use this when the user names a destination ("put this ' +
  'in Projects", "move it back to the inbox"). Takes message ids from search_emails or ' +
  "get_thread. The mailbox is resolved the same way as the search_emails mailbox filter and is " +
  "never created; an unknown name returns the folders that exist. Read state and flags (to-do, " +
  "starred) are untouched; use mark_emails to change them. Re-running it on the same " +
  "ids is harmless; on servers without a stable message id (OBJECTID or Gmail) a moved message " +
  "gets a new id. On a server with neither MOVE nor UIDPLUS, a folder holding other deleted messages is left alone and its ids are listed. To archive use archive_emails; to delete use trash_emails — this tool " +
  "refuses Trash. Reports how many messages moved and lists any id that could not be moved, with the reason."

export function registerMoveEmails(
  createClient: () => ImapFlow,
  server: McpServer,
) {
  server.registerTool(
    "move_emails",
    {
      title: "Move emails",
      description: MOVE_EMAILS_DESCRIPTION,
      inputSchema: moveEmailsShape,
      annotations: ACCOUNT_WRITE,
    },
    async (args) => moveEmails(createClient, args),
  )
}
