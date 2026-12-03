// search_emails: finds messages in every folder of the IMAP mailbox, or in
// one, by free text and filters, a page at a time. Shaped like langmail-mcp's
// self-hosted search_emails; the differences are in the description.

import { createHash } from "node:crypto"
import type { ImapFlow, ListResponse, SearchObject } from "imapflow"
import { z } from "zod/v4"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

import {
  attachmentsOf,
  errorResult,
  folderLabel,
  formatAddresses,
  formatAttachmentLine,
  formatDate,
  messageFlags,
  messageId,
  messageTags,
  READ_ONLY,
  resolveMailbox,
  searchUids,
  uidRanges,
  examine,
  SAFETY_LINE,
  selectableFolders,
  sortFolderLabels,
  textResult,
  TODO_KEYWORD,
  type ToolResult,
  withClient,
} from "./imap.js"

// The largest page a caller can ask for.
const MAX_LIMIT = 100
// Only the first terms of a long query are searched.
const MAX_QUERY_TERMS = 10
// Attachments listed per hit; get_email lists them all.
const LIST_ATTACHMENT_LIMIT = 5

const QUERY_DESCRIPTION =
  'Free-text search over subject, body, and addresses (IMAP SEARCH TEXT: every header counts, and most servers match a term anywhere inside a word, so "art" finds "party"). Terms are OR\'d — a message matches if it contains ANY term. Messages containing every term come first, then the rest ranked by how many terms they contain, across all pages (each hit shows matched: X/N terms). Wrap a phrase in double quotes to match only messages holding those words next to each other, in that order. Narrow with from/after/before/read/starred/todo, not by adding terms; only the first 10 terms are used.'

export const searchEmailsShape = {
  after: z.iso
    .datetime()
    .optional()
    .describe(
      'Only messages received on/after this UTC ISO-8601 timestamp, e.g. "2026-04-01T00:00:00Z" (start of "last 3 months"). Filters the RECEIVED date, not any date the message talks about: a confirmation arrives before the event it confirms, so for an event-anchored request ("yesterday\'s show", "last week\'s flight") start the window a booking lead time — days to weeks — before the event rather than on the event day.',
    ),
  before: z.iso
    .datetime()
    .optional()
    .describe(
      'Only messages received strictly before this UTC ISO-8601 timestamp, e.g. "2026-07-01T00:00:00Z". Filters the received date; for an event-anchored request, end the window at the event rather than bounding it to the event day.',
    ),
  cursor: z
    .string()
    .min(1)
    .max(100_000)
    .optional()
    .describe(
      "The cursor a previous search_emails result printed, to get the page after it. Pass it exactly as printed, with the same query and filters as that search (limit may change); leave it out to start from the newest match.",
    ),
  from: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Substring match on the sender name or address."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .default(20)
    .describe(
      `Hits per page, 1–${MAX_LIMIT}. When more match, the page prints a cursor for the next one.`,
    ),
  mailbox: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Restrict to a named mailbox/folder (e.g. "Inbox"). The standard places — Inbox, Sent, Archive, Drafts, Trash, Junk — resolve to the folder holding that role, so they work under whatever name the server gives them ("Sent" finds a mailbox called "Sent Items" or "[Gmail]/Sent Mail"). Any other value matches a folder name exactly.',
    ),
  query: z.string().min(1).max(500).optional().describe(QUERY_DESCRIPTION),
  read: z
    .boolean()
    .optional()
    .describe(
      'false finds only unread messages, true only read ones. Leave out to match both. Without mailbox it covers every folder, so { read: false } alone is "everything not read yet", Archive, Junk and Trash included.',
    ),
  starred: z
    .boolean()
    .optional()
    .describe(
      "true finds only starred messages, false only unstarred ones. Leave out to match both.",
    ),
  todo: z
    .boolean()
    .optional()
    .describe(
      `true finds only messages flagged as a to-do (the ${TODO_KEYWORD} keyword Langmail sets), false only messages without it. Leave out to match both.`,
    ),
}

const NO_FILTER_MESSAGE =
  "Provide at least one filter: query, after, before, from, mailbox, read, starred, or todo."

const searchEmailsInput = z
  .object(searchEmailsShape)
  .refine(
    (v) =>
      Boolean(v.query ?? v.after ?? v.before ?? v.from ?? v.mailbox) ||
      v.read !== undefined ||
      v.starred !== undefined ||
      v.todo !== undefined,
  )

export type SearchEmailsArgs = z.infer<typeof searchEmailsInput>

// --- query terms --------------------------------------------------------------

const QUERY_TERM_RE = /"([^"]*)"|(\S+)/gu

/**
 * Splits a query into terms: a double-quoted phrase stays one term (IMAP
 * SEARCH TEXT matches it as a substring, so its words stay in order),
 * everything else splits on whitespace.
 */
export const queryTerms = (query: string): string[] =>
  [...query.matchAll(QUERY_TERM_RE)].flatMap((m) => {
    const phrase = m[1]?.trim()
    if (phrase !== undefined) return phrase ? [phrase] : []
    return m[2] ? [m[2]] : []
  })

// --- paging -------------------------------------------------------------------

/**
 * Where the next page starts in the (terms matched, received second) order:
 * below the last hit shown, plus the ids already shown at that same key, so
 * hits sharing it are neither skipped nor repeated. `search` fingerprints the
 * filters, so a cursor only continues its own search.
 */
interface PageCursor {
  search: string
  rank: number
  second: number
  seen: string[]
}

const CURSOR_PREFIX = "v1."

const cursorSchema = z.object({
  q: z.string().min(1),
  r: z.number().int().min(0),
  w: z.number().int(),
  s: z.array(z.string().min(1)),
})

export const encodeCursor = (c: PageCursor): string =>
  `${CURSOR_PREFIX}${Buffer.from(JSON.stringify({ q: c.search, r: c.rank, w: c.second, s: c.seen })).toString("base64url")}`

export const decodeCursor = (raw: string): PageCursor | undefined => {
  if (!raw.startsWith(CURSOR_PREFIX)) return undefined
  try {
    const parsed = cursorSchema.safeParse(
      JSON.parse(
        Buffer.from(raw.slice(CURSOR_PREFIX.length), "base64url").toString(
          "utf8",
        ),
      ),
    )
    return parsed.success
      ? {
          search: parsed.data.q,
          rank: parsed.data.r,
          second: parsed.data.w,
          seen: parsed.data.s,
        }
      : undefined
  } catch {
    return undefined
  }
}

/** Every argument that decides which messages match. */
export const searchFingerprint = (args: SearchEmailsArgs): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        args.after,
        args.before,
        args.from,
        args.mailbox,
        args.query,
        args.read,
        args.starred,
        args.todo,
      ]),
    )
    .digest("base64url")
    .slice(0, 10)

const BAD_CURSOR_MESSAGE =
  "cursor is not one search_emails printed. Nothing was searched. Pass the cursor exactly as the result printed it, or leave cursor out to start from the newest match."

const OTHER_SEARCH_MESSAGE =
  "cursor belongs to a search with other filters. Nothing was searched. Pass it with the same query and filters as the search that printed it, or leave cursor out to start this search from the newest match."

// --- searching ------------------------------------------------------------------

/** One message matching the search, merged across the folders it is in. */
interface Hit {
  id: string
  date: number
  /** How many query terms it holds; 0 without a query. */
  rank: number
  folders: Set<string>
  /** Where to fetch it from: the first folder it was found in. */
  path: string
  uid: number
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The filters every SEARCH of this call shares. IMAP SINCE and BEFORE
 * compare dates, not times, so they get a day of margin each way and the
 * exact bounds are applied to INTERNALDATE afterwards.
 */
function baseCriteria(args: SearchEmailsArgs): SearchObject {
  const criteria: SearchObject = {}
  if (args.read !== undefined) criteria.seen = args.read
  if (args.starred !== undefined) criteria.flagged = args.starred
  if (args.todo === true) criteria.keyword = TODO_KEYWORD
  if (args.todo === false) criteria.unKeyword = TODO_KEYWORD
  if (args.from) criteria.from = args.from
  if (args.after) criteria.since = new Date(Date.parse(args.after) - DAY_MS)
  if (args.before) criteria.before = new Date(Date.parse(args.before) + DAY_MS)
  return criteria
}

/** UIDs matching the search in the open folder, with the terms each holds. */
async function searchFolder(
  client: ImapFlow,
  base: SearchObject,
  terms: string[],
  path: string,
): Promise<Map<number, number>> {
  const ranks = new Map<number, number>()
  if (terms.length === 0) {
    const criteria = Object.keys(base).length > 0 ? base : { all: true }
    for (const uid of await searchUids(client, criteria, path)) {
      ranks.set(uid, 0)
    }
    return ranks
  }
  for (const term of terms) {
    const uids = await searchUids(client, { ...base, text: term }, path)
    for (const uid of uids) ranks.set(uid, (ranks.get(uid) ?? 0) + 1)
  }
  return ranks
}

async function collectHits(
  client: ImapFlow,
  folders: ListResponse[],
  args: SearchEmailsArgs,
  terms: string[],
): Promise<Hit[]> {
  const base = baseCriteria(args)
  const after = args.after ? Date.parse(args.after) : -Infinity
  const before = args.before ? Date.parse(args.before) : Infinity
  const hits = new Map<string, Hit>()
  for (const folder of folders) {
    // EXAMINE: nothing in a read-only folder changes, \Seen included.
    const opened = await examine(client, folder.path)
    if (!opened || opened.exists === 0) continue
    const ranks = await searchFolder(client, base, terms, folder.path)
    if (ranks.size === 0) continue
    for await (const msg of client.fetch(
      uidRanges([...ranks.keys()]),
      { uid: true, internalDate: true },
      { uid: true },
    )) {
      const date = msg.internalDate ? new Date(msg.internalDate).getTime() : 0
      if (date < after || date >= before) continue
      const id = messageId(msg, folder.path, opened.uidValidity)
      const rank = ranks.get(msg.uid) ?? 0
      const hit = hits.get(id)
      if (hit) {
        hit.folders.add(folderLabel(folder))
        hit.rank = Math.max(hit.rank, rank)
      } else {
        hits.set(id, {
          id,
          date,
          rank,
          folders: new Set([folderLabel(folder)]),
          path: folder.path,
          uid: msg.uid,
        })
      }
    }
  }
  return [...hits.values()].sort(
    (a, b) =>
      b.rank - a.rank ||
      b.date - a.date ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
}

const secondOf = (ms: number): number => Math.floor(ms / 1000)

/** The hits after the cursor, in the same order. */
function afterCursor(hits: Hit[], cursor: PageCursor | undefined): Hit[] {
  if (!cursor) return hits
  const seen = new Set(cursor.seen)
  return hits.filter(
    (h) =>
      h.rank < cursor.rank ||
      (h.rank === cursor.rank && secondOf(h.date) < cursor.second) ||
      (h.rank === cursor.rank &&
        secondOf(h.date) === cursor.second &&
        !seen.has(h.id)),
  )
}

function nextCursor(
  search: string,
  page: Hit[],
  previous: PageCursor | undefined,
): PageCursor {
  const last = page[page.length - 1]
  const second = secondOf(last.date)
  const sameKey = (h: Hit) =>
    h.rank === last.rank && secondOf(h.date) === second
  const carried =
    previous && previous.rank === last.rank && previous.second === second
      ? previous.seen
      : []
  return {
    search,
    rank: last.rank,
    second,
    seen: [...new Set([...carried, ...page.filter(sameKey).map((h) => h.id)])],
  }
}

/** Fetches the page's details folder by folder and renders each hit. */
async function renderPage(
  client: ImapFlow,
  page: Hit[],
  termCount: number,
): Promise<string[]> {
  const byPath = new Map<string, Hit[]>()
  for (const hit of page) {
    byPath.set(hit.path, [...(byPath.get(hit.path) ?? []), hit])
  }
  const lines = new Map<string, string>()
  for (const [path, hits] of byPath) {
    await client.mailboxOpen(path, { readOnly: true })
    const byUid = new Map(hits.map((h) => [h.uid, h]))
    for await (const msg of client.fetch(
      uidRanges([...byUid.keys()]),
      { uid: true, envelope: true, flags: true, bodyStructure: true },
      { uid: true },
    )) {
      const hit = byUid.get(msg.uid)
      if (!hit) continue
      const out = [
        `${msg.envelope?.subject || "(no subject)"}`,
        `   id: ${hit.id}`,
        `   from: ${formatAddresses(msg.envelope?.from) || "(unknown sender)"}`,
        `   date: ${formatDate(hit.date)}`,
        `   folders: ${sortFolderLabels(hit.folders).join(", ")}`,
      ]
      const tags = messageTags(msg.flags)
      if (tags.length > 0) out.push(`   tags: ${tags.join(", ")}`)
      const flags = messageFlags(msg.flags)
      if (flags.length > 0) out.push(`   flags: ${flags.join(", ")}`)
      const attachments = attachmentsOf(msg.bodyStructure).filter(
        (a) => !a.inline,
      )
      if (attachments.length > 0) {
        out.push(
          "   attachments:",
          ...attachments
            .slice(0, LIST_ATTACHMENT_LIMIT)
            .map((a, i) => `   ${formatAttachmentLine(i + 1, a)}`),
        )
        if (attachments.length > LIST_ATTACHMENT_LIMIT) {
          out.push(
            `   … +${attachments.length - LIST_ATTACHMENT_LIMIT} more (see get_email)`,
          )
        }
      }
      if (termCount > 1) out.push(`   matched: ${hit.rank}/${termCount} terms`)
      lines.set(hit.id, out.join("\n"))
    }
  }
  return page.flatMap((h, i) => {
    const line = lines.get(h.id)
    return line ? [`${i + 1}. ${line}`] : []
  })
}

function matchHeader(opts: {
  continued: boolean
  cursor: string | undefined
  limit: number
  shown: number
  total: number
}): string {
  const { continued, cursor, limit, shown, total } = opts
  const noun = continued ? "remaining message(s)" : "message(s)"
  if (!cursor) return `${shown} of ${total} ${noun} matched:`
  const raise = limit < MAX_LIMIT ? `, or raise limit (max ${MAX_LIMIT})` : ""
  return `${shown} of ${total} ${noun} matched — ${total - shown} more not shown. For the next page, repeat this search with cursor: "${cursor}". To narrow instead, use after/before or other filters${raise}:`
}

export async function searchEmails(
  createClient: () => ImapFlow,
  args: SearchEmailsArgs,
): Promise<ToolResult> {
  const terms = args.query
    ? queryTerms(args.query).slice(0, MAX_QUERY_TERMS)
    : []
  if (args.query && terms.length === 0) {
    return errorResult(
      "query contains no searchable terms. Nothing was searched. Put words in query, or leave it out and search with the other filters.",
    )
  }
  const search = searchFingerprint(args)
  let cursor: PageCursor | undefined
  if (args.cursor !== undefined) {
    cursor = decodeCursor(args.cursor)
    if (!cursor) return errorResult(BAD_CURSOR_MESSAGE)
    if (cursor.search !== search) return errorResult(OTHER_SEARCH_MESSAGE)
  }

  return withClient(createClient, async (client) => {
    let folders = await selectableFolders(client)
    if (args.mailbox) {
      const resolved = resolveMailbox(folders, args.mailbox)
      if ("content" in resolved) return resolved
      if (!(await examine(client, resolved.path))) {
        return errorResult(
          `Mailbox ${args.mailbox} (${resolved.path}) could not be opened, so nothing was searched. Search without mailbox to cover every folder the account can open.`,
        )
      }
      folders = [resolved]
    }

    const remaining = afterCursor(
      await collectHits(client, folders, args, terms),
      cursor,
    )
    if (remaining.length === 0) {
      return textResult(
        cursor
          ? "No more messages matched after this cursor."
          : "No messages matched.",
      )
    }
    const page = remaining.slice(0, args.limit)
    const lines = await renderPage(client, page, terms.length)
    const next =
      remaining.length > page.length
        ? encodeCursor(nextCursor(search, page, cursor))
        : undefined
    const header = matchHeader({
      continued: cursor !== undefined,
      cursor: next,
      limit: args.limit,
      shown: page.length,
      total: remaining.length,
    })
    return textResult(`${header}\n\n${lines.join("\n\n")}`)
  })
}

export const SEARCH_EMAILS_DESCRIPTION =
  "Search the user's IMAP mailbox, in every folder or in one. Combine free-text (query — " +
  "any-term match, quoted phrases supported) with optional filters: date " +
  "range (after/before), sender (from), read state (read), starred, to-do (todo), and mailbox. " +
  "At least one filter is required. " +
  'For "what have I not read yet" use read: false without mailbox — new mail is not only in the ' +
  "Inbox, and a date window misses older unhandled mail. A hit in Junk is mail the server filtered " +
  'as spam. For "what is on my to-do list" use todo: true. Returns ' +
  "matching messages, headed by how many of the total matches are shown (e.g. " +
  '"20 of 213") — multi-term queries list messages matching every term first, then partial ' +
  "matches ranked by how many terms they hold; otherwise newest-first — with id, subject, sender, date, " +
  "folders (Inbox, Archive, Sent, Drafts, Junk, Trash, or the name of any other folder), tags, flags (unread, " +
  'starred; a hit without "unread" has been read) and the attachments\' names, types and sizes. ' +
  "Hits carry no body snippet: use get_email with a hit's id for the body and recipients. " +
  "The id stays valid when the message moves to another folder only on servers with a stable message id " +
  "(OBJECTID or Gmail); elsewhere it changes on a move, so search again to find the message. " +
  "When more match than a page shows, the result prints a cursor; " +
  "when the request needs more than this page (every unread message, all invoices this year), repeat the same " +
  "search with that cursor for the next page, until no cursor comes back. " +
  "Searching never marks anything read. " +
  SAFETY_LINE

export function registerSearchEmails(
  createClient: () => ImapFlow,
  server: McpServer,
) {
  server.registerTool(
    "search_emails",
    {
      title: "Search emails",
      description: SEARCH_EMAILS_DESCRIPTION,
      inputSchema: searchEmailsShape,
      annotations: READ_ONLY,
    },
    async (args) => {
      // The SDK validated each field; what is left is the cross-field
      // "at least one filter" rule.
      const parsed = searchEmailsInput.safeParse(args)
      if (!parsed.success) return errorResult(NO_FILTER_MESSAGE)
      return searchEmails(createClient, parsed.data)
    },
  )
}
