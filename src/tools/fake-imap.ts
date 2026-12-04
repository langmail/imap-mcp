// An in-memory stand-in for ImapFlow, for the read tools' tests: folders
// holding messages, and the SEARCH and FETCH subset those tools use.
// A message with `threadId` behaves as on a server with OBJECTID or Gmail.

import { vi } from "vitest"
import type {
  ImapFlow,
  ListResponse,
  MessageStructureObject,
  SearchObject,
} from "imapflow"

export interface FakeMessage {
  uid: number
  emailId?: string
  threadId?: string
  messageId?: string
  inReplyTo?: string
  references?: string
  date: string
  subject: string
  from: string
  to?: string
  text?: string
  flags?: string[]
  bodyStructure?: MessageStructureObject
  source?: string
  size?: number
  /** The raw header block a `headers` fetch returns, instead of References. */
  headers?: string
  /** Decoded body parts by part number, for download; else `text`. */
  parts?: Record<string, string>
}

export interface FakeFolder {
  path: string
  flags?: string[]
  specialUse?: string
  uidValidity?: number
  messages: FakeMessage[]
}

const DAY = (d: Date | string) => new Date(d).toISOString().slice(0, 10)

function header(m: FakeMessage, name: string): string | undefined {
  if (name === "message-id") return m.messageId
  if (name === "in-reply-to") return m.inReplyTo
  if (name === "references") return m.references
  return undefined
}

function matches(m: FakeMessage, q: SearchObject): boolean {
  if (q.or && !q.or.some((sub) => matches(m, sub))) return false
  for (const [name, value] of Object.entries(q.header ?? {})) {
    const actual = header(m, name.toLowerCase())
    if (actual === undefined) return false
    if (typeof value === "string" && !actual.includes(value)) return false
  }
  if (q.threadId && m.threadId !== q.threadId) return false
  const flags = new Set(m.flags ?? [])
  if (q.seen !== undefined && flags.has("\\Seen") !== q.seen) return false
  if (q.flagged !== undefined && flags.has("\\Flagged") !== q.flagged)
    return false
  if (q.keyword && !flags.has(q.keyword)) return false
  if (q.unKeyword && flags.has(q.unKeyword)) return false
  if (q.from && !m.from.toLowerCase().includes(q.from.toLowerCase()))
    return false
  if (q.emailId && m.emailId !== q.emailId) return false
  if (q.since && DAY(m.date) < DAY(q.since)) return false
  if (q.before && DAY(m.date) >= DAY(q.before)) return false
  if (q.text) {
    const haystack = `${m.subject} ${m.from} ${m.text ?? ""}`.toLowerCase()
    if (!haystack.includes(q.text.toLowerCase())) return false
  }
  return true
}

/** "1:3,7" as [1, 2, 3, 7]. */
function parseRanges(range: string): number[] {
  return range.split(",").flatMap((r) => {
    const [a, b = a] = r.split(":").map(Number)
    return Array.from({ length: b - a + 1 }, (_, i) => a + i)
  })
}

export function fakeClient(folders: FakeFolder[]) {
  let open: FakeFolder | undefined
  const find = (uid: number) => open?.messages.find((m) => m.uid === uid)
  const toFetched = (m: FakeMessage) => ({
    seq: m.uid,
    uid: m.uid,
    emailId: m.emailId,
    threadId: m.threadId,
    headers:
      m.headers !== undefined
        ? Buffer.from(m.headers)
        : m.references === undefined
          ? Buffer.from("\r\n")
          : Buffer.from(`References: ${m.references}\r\n\r\n`),
    internalDate: new Date(m.date),
    flags: new Set(m.flags ?? []),
    size: m.size ?? (m.source ?? "").length,
    envelope: {
      subject: m.subject,
      messageId: m.messageId,
      inReplyTo: m.inReplyTo,
      from: [{ name: "", address: m.from }],
      to: m.to ? [{ name: "", address: m.to }] : [],
    },
    bodyStructure: m.bodyStructure ?? { type: "text/plain", part: "1" },
    source: m.source === undefined ? undefined : Buffer.from(m.source),
  })
  const client = {
    on: vi.fn(),
    connect: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
    close: vi.fn(),
    list: vi.fn(async (): Promise<ListResponse[]> =>
      folders.map((f) => {
        const segments = f.path.split("/")
        return {
          path: f.path,
          pathAsListed: f.path,
          name: segments[segments.length - 1],
          delimiter: "/",
          parent: segments.slice(0, -1),
          parentPath: segments.slice(0, -1).join("/"),
          flags: new Set(f.flags ?? []),
          specialUse: f.specialUse,
          listed: true,
          subscribed: true,
        }
      }),
    ),
    mailboxOpen: vi.fn(async (path: string, opts?: { readOnly?: boolean }) => {
      open = folders.find((f) => f.path === path)
      if (!open) throw new Error(`Mailbox doesn't exist: ${path}`)
      return {
        path,
        readOnly: opts?.readOnly,
        uidValidity: BigInt(open.uidValidity ?? 1),
        exists: open.messages.length,
      }
    }),
    search: vi.fn(async (q: SearchObject) =>
      (open?.messages ?? []).filter((m) => matches(m, q)).map((m) => m.uid),
    ),
    fetch: vi.fn(async function* (range: string) {
      for (const uid of parseRanges(range)) {
        const m = find(uid)
        if (m) yield toFetched(m)
      }
    }),
    fetchOne: vi.fn(async (uid: string, query?: object) => {
      void query
      const m = find(Number(uid))
      return m ? toFetched(m) : false
    }),
    download: vi.fn(
      async (uid: string, part?: string, opts?: { uid?: boolean }) => {
        // Without uid: true imapflow reads the range as a sequence number.
        if (!opts?.uid) throw new Error("download without uid: true")
        const m = find(Number(uid))
        if (!m) return {}
        return {
          meta: {},
          content: (async function* () {
            yield Buffer.from((part && m.parts?.[part]) ?? m.text ?? "")
          })(),
        }
      },
    ),
  }
  return { client, createClient: () => client as unknown as ImapFlow }
}
