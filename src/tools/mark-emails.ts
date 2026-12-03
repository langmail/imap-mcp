// mark_emails: sets and clears the user-facing flags on messages: read
// (\Seen), starred (\Flagged) and to-do (the $label:todo keyword
// langmail-mcp sets, so both servers share one to-do list). One field per
// flag, holding the state it should end up in; a flag left out is untouched,
// and nothing moves. Shaped like langmail-mcp's mark_emails; the
// differences are in the description.

import type { ImapFlow } from "imapflow"
import { z } from "zod/v4"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

import {
  byFolder,
  formatBatchResult,
  idsShape,
  locateMessages,
  outcomesOf,
  type Outcome,
  uniqueIds,
} from "./batch.js"
import {
  ACCOUNT_WRITE,
  errorMessage,
  errorResult,
  TODO_KEYWORD,
  type ToolResult,
  uidRanges,
  withClient,
} from "./imap.js"

export const markEmailsShape = {
  ...idsShape,
  read: z
    .boolean()
    .optional()
    .describe(
      "true marks the messages read, false marks them unread. Leave out to keep read state.",
    ),
  starred: z
    .boolean()
    .optional()
    .describe(
      "true stars the messages, false removes the star. Leave out to keep it.",
    ),
  todo: z
    .boolean()
    .optional()
    .describe(
      "true flags the messages as a to-do for the user, false clears the to-do (e.g. once it is done). " +
        "Leave out to keep it.",
    ),
}

export interface MarkEmailsArgs {
  ids: string[]
  read?: boolean
  starred?: boolean
  todo?: boolean
}

// Field order here is the order the result line names the flags in.
const FLAGS = {
  read: { flag: "\\Seen", off: "unread", on: "read" },
  todo: { flag: TODO_KEYWORD, off: "not to-do", on: "to-do" },
  starred: { flag: "\\Flagged", off: "unstarred", on: "starred" },
} as const

export async function markEmails(
  createClient: () => ImapFlow,
  args: MarkEmailsArgs,
): Promise<ToolResult> {
  const wanted: { flag: string; set: boolean }[] = []
  const labels: string[] = []
  for (const [field, spec] of Object.entries(FLAGS)) {
    const value = args[field as keyof typeof FLAGS]
    if (value === undefined) continue
    wanted.push({ flag: spec.flag, set: value })
    labels.push(value ? spec.on : spec.off)
  }
  if (wanted.length === 0) {
    const fields = Object.keys(FLAGS)
    const choices = `${fields.slice(0, -1).join(", ")} or ${fields.at(-1)}`
    return errorResult(
      `No flag given, so nothing was changed. Pass at least one of ${choices}.`,
    )
  }
  const ids = uniqueIds(args.ids)
  return withClient(createClient, async (client) => {
    const located = await locateMessages(client, ids)
    const changed = new Set<string>()
    const failed = new Map<string, string>()
    const copies = [...located.locations].flatMap(([id, locs]) =>
      locs.map((loc) => ({ id, loc })),
    )
    for (const [path, entries] of byFolder(copies)) {
      try {
        // Read-write: PERMANENTFLAGS from a read-only open often lists none.
        const opened = await client.mailboxOpen(path)
        const permanent = opened.permanentFlags
        const keepsTodo =
          !permanent || permanent.has("\\*") || permanent.has(TODO_KEYWORD)
        const idOf = new Map(entries.map((e) => [e.uid, e.id]))
        const pending = new Set<string>()
        const add = new Map<string, number[]>()
        const remove = new Map<string, number[]>()
        for await (const msg of client.fetch(
          uidRanges([...idOf.keys()]),
          { uid: true, flags: true },
          { uid: true },
        )) {
          const id = idOf.get(msg.uid)
          if (!id) continue
          const has = msg.flags ?? new Set<string>()
          const todo = wanted.find((w) => w.flag === TODO_KEYWORD)
          if (todo?.set && !has.has(TODO_KEYWORD) && !keepsTodo) {
            failed.set(
              id,
              `the server does not keep the to-do keyword in ${path}`,
            )
            continue
          }
          for (const { flag, set } of wanted) {
            if (has.has(flag) === set) continue
            const target = set ? add : remove
            target.set(flag, [...(target.get(flag) ?? []), msg.uid])
            pending.add(id)
          }
        }
        // imapflow answers a refused STORE with false, not an error.
        for (const [flag, uids] of add) {
          if (
            !(await client.messageFlagsAdd(uidRanges(uids), [flag], {
              uid: true,
            }))
          ) {
            throw new Error(`the server refused to set ${flag} in ${path}`)
          }
        }
        for (const [flag, uids] of remove) {
          if (
            !(await client.messageFlagsRemove(uidRanges(uids), [flag], {
              uid: true,
            }))
          ) {
            throw new Error(`the server refused to clear ${flag} in ${path}`)
          }
        }
        pending.forEach((id) => changed.add(id))
      } catch (err) {
        entries.forEach((e) => failed.set(e.id, errorMessage(err)))
      }
    }
    const outcomes = new Map<string, Outcome>(
      [
        ...outcomesOf([...located.locations.keys()], changed, failed),
        ...located.failed,
      ].map((o) => [o.id, o]),
    )
    return formatBatchResult(
      "Marked",
      ids.flatMap((id) => outcomes.get(id) ?? []),
      {
        suffix: ` as ${labels.join(", ")}`,
        already: `already ${labels.join(", ")}`,
      },
    )
  })
}

export const MARK_EMAILS_DESCRIPTION =
  "Set or clear the flags on one or more messages: read / unread, to-do, and starred. " +
  "Reading a message with get_email, get_thread or search_emails never changes its read state, so " +
  'call this when the user wants what you read marked read or says "keep this unread"; set todo when ' +
  'a message needs action from the user ("flag this for me", "add it to my to-dos"), clear it when ' +
  'the to-do is done ("mark it done"), and set starred for "star this". Several flags go in one call; ' +
  "a flag you leave out is untouched. To finish a to-do, call this tool with todo: false (plus " +
  "read: true if it is still unread), then archive_emails. Takes message ids from search_emails or " +
  "get_thread; folders are untouched, and re-running it on the same ids is harmless. To get a " +
  "message out of the inbox use archive_emails or move_emails instead; to mark something as spam, " +
  "use move_emails with Junk. Starred is the IMAP \\Flagged flag and the to-do is the " +
  `${TODO_KEYWORD} keyword, which a server that keeps no custom keywords cannot store. ` +
  "Reports how many messages were marked and lists any id that could not be marked, with the reason."

export function registerMarkEmails(
  createClient: () => ImapFlow,
  server: McpServer,
) {
  server.registerTool(
    "mark_emails",
    {
      title: "Mark emails read, to-do or starred",
      description: MARK_EMAILS_DESCRIPTION,
      inputSchema: markEmailsShape,
      annotations: ACCOUNT_WRITE,
    },
    async (args) => markEmails(createClient, args),
  )
}
