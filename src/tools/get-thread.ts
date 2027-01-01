// get_thread: every message of a message's conversation, oldest first, in
// search_emails' hit format, the user's replies in Sent included. Shaped like
// langmail-mcp's get_thread; the differences are in the description.
//
// A thread is the server's thread id where it has one (OBJECTID's THREADID,
// RFC 8474, or Gmail's X-GM-THRID), else the Message-ID, In-Reply-To and
// References headers, searched in every folder. The THREAD extension
// (RFC 5256) is not used: it threads one folder at a time, so it misses Sent.

import type { ImapFlow, ListResponse, SearchObject } from "imapflow"
import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"

import {
  decodeMessageId,
  errorResult,
  examine,
  folderLabel,
  type Hit,
  locateMessage,
  messageId,
  READ_ONLY,
  renderHits,
  SAFETY_LINE,
  searchUids,
  selectableFolders,
  textResult,
  type ToolResult,
  uidRanges,
  type Imap,
} from "./imap.js"

// Message-IDs per SEARCH, so a long References chain stays a short command.
const IDS_PER_SEARCH = 10

export const getThreadShape = {
  id: z
    .string()
    .min(1)
    .describe("A message id; every message in its thread is returned."),
}

const notFound = (id: string): ToolResult =>
  errorResult(
    `Thread not found for message: ${id}. It may have been deleted, or moved on a server without a stable message id. Find it again with search_emails.`,
  )

/** The `<…>` message ids in a header value. */
export const messageIdsIn = (value: string): string[] =>
  value.match(/<[^<>\s]+>/g) ?? []

/** What a thread is found by: the server's thread id, or header ids. */
type ThreadKey = { threadId: string } | { messageIds: string[] }

async function threadKey(
  client: ImapFlow,
  path: string,
  uid: number,
): Promise<ThreadKey | undefined> {
  await client.mailboxOpen(path, { readOnly: true })
  // Asks for THREADID only on servers that announce OBJECTID or Gmail's
  // extension; Dovecot may answer THREADID NIL, which comes back undefined.
  const msg = await client.fetchOne(
    String(uid),
    { uid: true, threadId: true, envelope: true, headers: ["references"] },
    { uid: true },
  )
  if (!msg) return undefined
  if (msg.threadId) return { threadId: msg.threadId }
  const ids = new Set([
    ...messageIdsIn(msg.envelope?.messageId ?? ""),
    ...messageIdsIn(msg.envelope?.inReplyTo ?? ""),
    ...messageIdsIn(msg.headers?.toString("utf8") ?? ""),
  ])
  return { messageIds: [...ids] }
}

/**
 * The searches that find the thread in one folder. By header: a message whose
 * Message-ID is one of the ids, or that replies to or references one. Replies
 * carry their ancestors in References, the root included, so one pass finds
 * parents, siblings and descendants.
 */
function threadSearches(key: ThreadKey): SearchObject[] {
  if ("threadId" in key) return [{ threadId: key.threadId }]
  const searches: SearchObject[] = []
  for (let i = 0; i < key.messageIds.length; i += IDS_PER_SEARCH) {
    const or = key.messageIds
      .slice(i, i + IDS_PER_SEARCH)
      .flatMap((id): SearchObject[] => [
        { header: { "message-id": id } },
        { header: { "in-reply-to": id } },
        { header: { references: id } },
      ])
    searches.push({ or })
  }
  return searches
}

async function threadMessages(
  client: ImapFlow,
  folders: ListResponse[],
  key: ThreadKey,
): Promise<Map<string, Hit>> {
  const hits = new Map<string, Hit>()
  const searches = threadSearches(key)
  if (searches.length === 0) return hits
  for (const folder of folders) {
    // EXAMINE: nothing in a read-only folder changes, \Seen included.
    const opened = await examine(client, folder.path)
    if (!opened || opened.exists === 0) continue
    const uids = new Set<number>()
    for (const search of searches) {
      for (const uid of await searchUids(client, search, folder.path)) {
        uids.add(uid)
      }
    }
    if (uids.size === 0) continue
    for await (const msg of client.fetch(
      uidRanges([...uids]),
      { uid: true, internalDate: true },
      { uid: true },
    )) {
      const id = messageId(msg, folder.path, opened.uidValidity)
      const hit = hits.get(id)
      if (hit) {
        hit.folders.add(folderLabel(folder))
        continue
      }
      hits.set(id, {
        id,
        date: msg.internalDate ? new Date(msg.internalDate).getTime() : 0,
        rank: 0,
        folders: new Set([folderLabel(folder)]),
        path: folder.path,
        uid: msg.uid,
      })
    }
  }
  return hits
}

export async function getThread(imap: Imap, id: string): Promise<ToolResult> {
  const ref = decodeMessageId(id)
  if (!ref) {
    return errorResult(
      `Not a message id: ${id}. Pass an id exactly as search_emails or get_thread printed it.`,
    )
  }
  return imap(async (client) => {
    const located = await locateMessage(client, ref)
    if (!located) return notFound(id)
    const key = await threadKey(client, located.path, located.uid)
    if (!key) return notFound(id)

    const folders = await selectableFolders(client)
    const hits = await threadMessages(client, folders, key)
    // The message asked about is always part of its thread, also when it
    // has no Message-ID to search by.
    if (!hits.has(id)) {
      await client.mailboxOpen(located.path, { readOnly: true })
      const msg = await client.fetchOne(
        String(located.uid),
        { uid: true, internalDate: true },
        { uid: true },
      )
      hits.set(id, {
        id,
        date:
          msg && msg.internalDate ? new Date(msg.internalDate).getTime() : 0,
        rank: 0,
        folders: new Set(located.folders),
        path: located.path,
        uid: located.uid,
      })
    }

    const ordered = [...hits.values()].sort(
      (a, b) => a.date - b.date || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    const lines = await renderHits(client, ordered, { requestedId: id })
    return textResult(
      `${ordered.length} message(s) in thread:\n\n${lines.join("\n\n")}`,
    )
  })
}

export const GET_THREAD_DESCRIPTION =
  "List every message in the same thread as a given message id, oldest-first. " +
  "Use it when the user asks about a whole conversation, such as what was said so far or whether someone replied. " +
  "Each message comes " +
  "with id, subject, sender, date, folders (Inbox, Archive, Sent, Drafts, Junk, Trash, or the name of any other folder), " +
  'tags, flags (unread, starred; a message without "unread" has been read) and the attachments\' names, types, sizes and blobIds, which download_attachment takes; ' +
  'the message asked about is marked "← requested". ' +
  "The thread spans every folder, so the user's own replies in Sent are included. " +
  "It is the server's thread id where the server has one (THREADID, RFC 8474, or Gmail), otherwise every message " +
  "linked to this one by its Message-ID, In-Reply-To and References headers. " +
  "Messages carry no body snippet: use get_email with an id for full bodies and recipients. " +
  "Take the id from search_emails; on servers without a stable message id (OBJECTID or Gmail) ids change when " +
  "a message moves to another folder, so search again if it is not found. " +
  "Listing a thread does not mark its messages read. " +
  SAFETY_LINE

export function registerGetThread(imap: Imap, server: McpServer) {
  server.registerTool(
    "get_thread",
    {
      title: "Get thread",
      description: GET_THREAD_DESCRIPTION,
      inputSchema: z.object(getThreadShape),
      annotations: READ_ONLY,
    },
    async ({ id }) => getThread(imap, id),
  )
}
