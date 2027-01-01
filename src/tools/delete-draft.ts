// delete_draft: retires a staged draft for good. Shaped like langmail-mcp's
// delete_draft.
//
// The draft is expunged, not moved to Trash, and only a message carrying
// `\Draft` is: sent or received mail is refused whatever id is passed. A
// draft marked `$sending` is refused too, since send_draft is sending it or
// does not know whether it went out. Without UIDPLUS, a Drafts folder that
// holds other messages marked \Deleted is left alone, since a plain EXPUNGE
// would take them too.

import type { ImapFlow } from "imapflow"
import { simpleParser } from "mailparser"
import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"

import {
  formatMailbox,
  mailboxesOf,
  openDraftsFolder,
  resolveDraft,
} from "./drafts.js"
import {
  ACCOUNT_DESTRUCTIVE_IDEMPOTENT,
  decodeMessageId,
  errorMessage,
  errorResult,
  locateMessage,
  messageId,
  textResult,
  type Imap,
  type ToolResult,
} from "./imap.js"
import { SENDING_KEYWORD } from "./send-draft.js"

export const deleteDraftShape = {
  draftId: z
    .string()
    .min(1)
    .describe(
      "The draft id, as returned by create_draft, update_draft or list_drafts — edits do not change it.",
    ),
}

export const DELETE_DRAFT_DESCRIPTION =
  "Permanently delete an unsent draft. Use this to retire a draft that is no longer wanted — for " +
  "example the earlier version after you staged a replacement with create_draft — so the user does " +
  "not find duplicates in their Drafts folder. Takes the draftId create_draft or update_draft returned, or one " +
  "list_drafts shows. The draft does not go to Trash and cannot be recovered; to change a draft rather than " +
  "remove it, use update_draft. Sent or received mail is " +
  "refused (use trash_emails for that), as is a draft whose send is in progress. Re-running it on a " +
  "draft already deleted changes nothing. Returns the deleted draft's subject and recipients."

const NOTHING_DELETED = "Nothing was deleted."

const notFound = (draftId: string) =>
  errorResult(
    `Draft not found: ${draftId}. ${NOTHING_DELETED} Find it with list_drafts.`,
  )

const notADraft = (draftId: string, id: string) =>
  errorResult(
    `${draftId} is not a draft — it has already been sent or received, and only unsent drafts can be ` +
      `deleted. ${NOTHING_DELETED} Read it with get_email, passing id ${id}.`,
  )

/**
 * The refusal for an id that names no draft in Drafts but a message
 * elsewhere without `\Draft`, or undefined when it names none. `refuse`
 * words it; it gets the id to read the message by.
 */
export async function elsewhere(
  client: ImapFlow,
  draftId: string,
  refuse: (draftId: string, id: string) => ToolResult = notADraft,
): Promise<ToolResult | undefined> {
  const ref = decodeMessageId(draftId)
  if (!ref) return undefined
  const located = await locateMessage(client, ref)
  if (!located) return undefined
  await client.mailboxOpen(located.path, { readOnly: true })
  const msg = await client.fetchOne(
    String(located.uid),
    { uid: true, flags: true },
    { uid: true },
  )
  if (!msg || msg.flags?.has("\\Draft")) return undefined
  return refuse(draftId, draftId)
}

export async function deleteDraft(
  imap: Imap,
  draftId: string,
): Promise<ToolResult> {
  return imap(async (client) => {
    const folder = await openDraftsFolder(client)
    if (!folder) return notFound(draftId)
    const uid = await resolveDraft(client, folder, draftId)
    if (uid === undefined) {
      return (await elsewhere(client, draftId)) ?? notFound(draftId)
    }
    const msg = await client.fetchOne(
      String(uid),
      { uid: true, flags: true, emailId: true, source: true },
      { uid: true },
    )
    if (!msg || !msg.source) return notFound(draftId)
    const flags = msg.flags ?? new Set<string>()
    if (!flags.has("\\Draft")) {
      return notADraft(
        draftId,
        messageId(
          { uid, emailId: msg.emailId },
          folder.path,
          folder.uidValidity,
        ),
      )
    }
    if (flags.has(SENDING_KEYWORD)) {
      return errorResult(
        `An earlier send of ${draftId} failed without saying whether the message went out, or is still ` +
          `running. ${NOTHING_DELETED} Check the user's Sent folder with search_emails (mailbox: "Sent") ` +
          "before deciding.",
      )
    }
    // Without UIDPLUS the expunge is a plain EXPUNGE, which would take every
    // message marked \Deleted in Drafts, not only this draft.
    if (!client.capabilities.has("UIDPLUS")) {
      const deleted = await client.search({ deleted: true }, { uid: true })
      if (deleted && deleted.some((other) => other !== uid)) {
        return errorResult(
          `The server cannot delete ${draftId} without also removing the other messages marked deleted in ` +
            `${folder.path}. ${NOTHING_DELETED} The user can delete the draft in their mail app.`,
        )
      }
    }
    const parsed = await simpleParser(msg.source)

    let deleted: boolean
    try {
      deleted = await client.messageDelete(String(uid), { uid: true })
    } catch (err) {
      return errorResult(
        `The server did not say whether ${draftId} was deleted (${errorMessage(err)}). Read it back ` +
          "with get_draft before retrying.",
      )
    }
    if (!deleted) {
      return errorResult(
        `The server refused to delete ${draftId}. ${NOTHING_DELETED}`,
      )
    }

    // Labelled per field, as get_draft does: a blind-copied address must not
    // read as a visible recipient.
    const recipients =
      (
        [
          ["to", parsed.to],
          ["cc", parsed.cc],
          ["bcc", parsed.bcc],
        ] as const
      )
        .flatMap(([label, field]) => {
          const list = mailboxesOf(field).map(formatMailbox).join(", ")
          return list ? [`${label} ${list}`] : []
        })
        .join("; ") || "no recipients"
    return textResult(
      `Deleted draft ${draftId} ("${parsed.subject || "(no subject)"}", ${recipients}). The deleted version cannot be recovered.`,
    )
  })
}

export function registerDeleteDraft(imap: Imap, server: McpServer) {
  server.registerTool(
    "delete_draft",
    {
      title: "Delete draft",
      description: DELETE_DRAFT_DESCRIPTION,
      inputSchema: z.object(deleteDraftShape),
      annotations: ACCOUNT_DESTRUCTIVE_IDEMPOTENT,
    },
    async ({ draftId }) => deleteDraft(imap, draftId),
  )
}
