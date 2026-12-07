// archive_emails: takes messages out of the places mail waits in before it
// is handled (Inbox, Junk, Trash) and into the Archive folder, leaving every
// other folder they are in alone. Shaped like langmail-mcp's archive_emails;
// the differences are in the description.

import { z } from "zod"
import type { ImapFlow, ListResponse } from "imapflow"
import { McpServer } from "@modelcontextprotocol/server"

import {
  copiesOutside,
  fileMessages,
  formatBatchResult,
  idsShape,
  isAllMail,
  locateMessages,
  uniqueIds,
} from "./batch.js"
import {
  ACCOUNT_WRITE,
  errorResult,
  findPlace,
  placeOf,
  selectableFolders,
  type ToolResult,
  withClient,
} from "./imap.js"

const WAITING = ["Inbox", "Junk", "Trash"]

/**
 * The folder marked Archive, or on Gmail, which has none, All Mail: moving a
 * message there takes it out of the Inbox and keeps it.
 */
function archiveFolder(
  client: ImapFlow,
  folders: ListResponse[],
): ListResponse | undefined {
  return (
    findPlace(folders, "Archive") ??
    (client.capabilities.has("X-GM-EXT-1")
      ? folders.find(isAllMail)
      : undefined)
  )
}

export async function archiveEmails(
  createClient: () => ImapFlow,
  args: { ids: string[] },
): Promise<ToolResult> {
  const ids = uniqueIds(args.ids)
  return withClient(createClient, async (client) => {
    const archive = archiveFolder(client, await selectableFolders(client))
    if (!archive) {
      // Never created here: a model-driven call must not invent folders.
      return errorResult(
        "This account has no Archive mailbox. Nothing was archived. Create one in the mail client, " +
          "or use move_emails with an existing folder.",
      )
    }
    const located = await locateMessages(client, ids)
    const outside = copiesOutside(archive)
    const outcomes = await fileMessages(client, ids, located, archive, (locs) =>
      outside(locs).filter((l) =>
        WAITING.includes(placeOf(l.folder)?.name ?? ""),
      ),
    )
    return formatBatchResult("Archived", outcomes, {
      already: "already out of the Inbox, Junk and Trash",
    })
  })
}

export const ARCHIVE_EMAILS_DESCRIPTION =
  "Archive one or more messages: take them out of the Inbox, Junk and Trash and file them in the " +
  "Archive mailbox; Sent and any other folder they are in stay as they are, and a message in none of " +
  "the three is left where it is. On Gmail, which has no Archive folder, archiving takes the message " +
  "out of the Inbox and keeps it in All Mail. Use this when the user " +
  'says archive, clear, or "get this out of my inbox". A message in Junk is spam: archive it only ' +
  "when the user says it is not spam. " +
  "Read state and flags (to-do, starred) are untouched (use mark_emails for those), and " +
  "re-running it on the same ids is harmless. Takes message ids " +
  "from search_emails or get_thread; pass all of a thread's ids to archive the conversation. On " +
  "servers without a stable message id (OBJECTID or Gmail) an archived message gets a new id, so " +
  "search again before acting on it once more. On a server with neither MOVE nor UIDPLUS, a folder holding other deleted messages is left alone and its ids are listed. " +
  "To file into a specific folder use move_emails; to delete use trash_emails. Reports how " +
  "many messages were archived and lists any id that could not be archived, with the reason."

export function registerArchiveEmails(
  createClient: () => ImapFlow,
  server: McpServer,
) {
  server.registerTool(
    "archive_emails",
    {
      title: "Archive emails",
      description: ARCHIVE_EMAILS_DESCRIPTION,
      inputSchema: z.object(idsShape),
      annotations: ACCOUNT_WRITE,
    },
    async (args) => archiveEmails(createClient, args),
  )
}
