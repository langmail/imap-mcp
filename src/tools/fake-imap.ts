// An in-memory stand-in for ImapFlow, for the tools' tests: folders holding
// messages, and the SEARCH, FETCH, STORE, MOVE and APPEND subset the tools
// use, NOOP included. `imap` is the shared connection over it, as the server builds one.
// A message with `emailId` behaves as on a server with OBJECTID or Gmail.
// Without MOVE in `capabilities`, a move is imapflow's fallback: COPY,
// \Deleted, then UID EXPUNGE with UIDPLUS or else a plain EXPUNGE.

import { vi } from "vitest"
import { simpleParser } from "mailparser"
import addressparser from "nodemailer/lib/addressparser"
import { sharedConnection } from "./imap.js"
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
  /** Addresses as in a header: "a@example.com, Name <b@example.org>". */
  to?: string
  cc?: string
  bcc?: string
  text?: string
  flags?: string[]
  bodyStructure?: MessageStructureObject
  source?: string
  size?: number
  /** The raw header block a `headers` fetch returns, instead of References. */
  headers?: string
  /** Decoded body parts by part number, for download; else `text`. */
  parts?: Record<string, string | Buffer>
}

export interface FakeFolder {
  path: string
  flags?: string[]
  specialUse?: string
  uidValidity?: number
  /** Every STORE and MOVE out of this folder gets NO, as without write rights. */
  refuseWrites?: boolean
  /** PERMANENTFLAGS on a read-write open; left out, the server sends none. */
  permanentFlags?: string[]
  /** Keeps only system flags (`\Seen`), as a server without keywords does. */
  keepsNoKeywords?: boolean
  /**
   * As iCloud: an APPEND or STORE with a keyword holding a colon is refused
   * whole, and a keyword SEARCH never matches.
   */
  refusesColonKeywords?: boolean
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
  if (q.uid && !parseRanges(String(q.uid)).includes(m.uid)) return false
  const flags = new Set(m.flags ?? [])
  if (q.deleted !== undefined && flags.has("\\Deleted") !== q.deleted)
    return false
  if (q.seen !== undefined && flags.has("\\Seen") !== q.seen) return false
  if (q.flagged !== undefined && flags.has("\\Flagged") !== q.flagged)
    return false
  if (q.keyword && !flags.has(q.keyword)) return false
  if (q.unKeyword && flags.has(q.unKeyword)) return false
  if (q.from && !m.from.toLowerCase().includes(q.from.toLowerCase()))
    return false
  for (const key of ["subject", "to", "cc", "bcc"] as const) {
    const want = q[key]
    if (want && !(m[key] ?? "").toLowerCase().includes(want.toLowerCase()))
      return false
  }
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

const envelopeAddresses = (header?: string) =>
  header
    ? addressparser(header).map((a) => ({ name: a.name, address: a.address }))
    : []

/** A header's unfolded value in a raw message, if it has one. */
const headerOf = (raw: string, name: string): string | undefined => {
  const head = raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, " ")
  return new RegExp(`^${name}: (.*)$`, "im").exec(head)?.[1].trim()
}

/** Whether a raw message has a text/plain part that is not an attachment. */
const hasTextBody = (raw: string): boolean =>
  raw
    .split(/\r?\n\r?\n/)
    .map((block) => block.replace(/\r?\n[ \t]+/g, " "))
    .some(
      (block) =>
        /^Content-Type: text\/plain/im.test(block) &&
        !/^Content-Disposition: attachment/im.test(block),
    )

const hasColonKeyword = (flags: string[]) =>
  flags.some((f) => !f.startsWith("\\") && f.includes(":"))

/** imapflow's error for a command the server answered with BAD. */
const badResponse = (text: string) =>
  Object.assign(new Error("Command failed"), {
    responseStatus: "BAD",
    responseText: text,
  })

/** The flags `folder` keeps of `flags`. */
const kept = (folder: FakeFolder | undefined, flags: string[]) =>
  folder?.keepsNoKeywords ? flags.filter((f) => f.startsWith("\\")) : flags

export function fakeClient(
  folders: FakeFolder[],
  capabilities: string[] = ["MOVE", "UIDPLUS", "OBJECTID"],
) {
  let open: FakeFolder | undefined
  const commands: string[] = []
  const setFlags = (range: string, change: (flags: Set<string>) => void) => {
    for (const uid of parseRanges(range)) {
      const m = find(uid)
      if (!m) continue
      const flags = new Set(m.flags ?? [])
      change(flags)
      m.flags = kept(open, [...flags])
    }
  }
  const expunge = (uids?: number[]) => {
    if (!open) return
    open.messages = open.messages.filter(
      (m) =>
        !(m.flags ?? []).includes("\\Deleted") ||
        (uids !== undefined && !uids.includes(m.uid)),
    )
  }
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
      to: envelopeAddresses(m.to),
      cc: envelopeAddresses(m.cc),
      bcc: envelopeAddresses(m.bcc),
    },
    bodyStructure: m.bodyStructure ?? { type: "text/plain", part: "1" },
    source: m.source === undefined ? undefined : Buffer.from(m.source),
  })
  const client = {
    capabilities: new Map(capabilities.map((c) => [c, true])),
    commands,
    /** imapflow's: true while connected, false once closed or logged out. */
    usable: false,
    on: vi.fn(),
    connect: vi.fn(async () => {
      client.usable = true
    }),
    logout: vi.fn(async () => {
      client.usable = false
    }),
    close: vi.fn(() => {
      client.usable = false
    }),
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
        permanentFlags:
          opts?.readOnly || !open.permanentFlags
            ? undefined
            : new Set(open.permanentFlags),
      }
    }),
    messageFlagsAdd: vi.fn(async (range: string, flags: string[]) => {
      if (open?.refuseWrites) return false
      if (open?.refusesColonKeywords && hasColonKeyword(flags)) return false
      commands.push(`STORE ${open?.path} ${range} +${flags.join(" ")}`)
      setFlags(range, (set) => flags.forEach((f) => set.add(f)))
      return true
    }),
    messageFlagsRemove: vi.fn(async (range: string, flags: string[]) => {
      if (open?.refuseWrites) return false
      if (open?.refusesColonKeywords && hasColonKeyword(flags)) return false
      commands.push(`STORE ${open?.path} ${range} -${flags.join(" ")}`)
      setFlags(range, (set) => flags.forEach((f) => set.delete(f)))
      return true
    }),
    messageCopy: vi.fn(async (range: string, destination: string) => {
      const dest = folders.find((f) => f.path === destination)
      if (!open || !dest || open.refuseWrites) return false
      commands.push(`COPY ${open.path} ${range} ${destination}`)
      const uids = parseRanges(range)
      let next = Math.max(0, ...dest.messages.map((m) => m.uid)) + 1
      dest.messages.push(
        ...open.messages
          .filter((m) => uids.includes(m.uid))
          .map((m) => ({
            ...m,
            flags: kept(dest, m.flags ?? []),
            uid: next++,
          })),
      )
      return { path: open.path, destination }
    }),
    messageMove: vi.fn(async (range: string, destination: string) => {
      const source = open
      const dest = folders.find((f) => f.path === destination)
      if (!source || !dest || source.refuseWrites) return false
      const uids = parseRanges(range)
      const moving = source.messages.filter((m) => uids.includes(m.uid))
      let next = Math.max(0, ...dest.messages.map((m) => m.uid)) + 1
      dest.messages.push(
        ...moving.map((m) => ({
          ...m,
          flags: kept(dest, m.flags ?? []),
          uid: next++,
        })),
      )
      if (capabilities.includes("MOVE")) {
        commands.push(`MOVE ${source.path} ${range} ${destination}`)
        source.messages = source.messages.filter((m) => !uids.includes(m.uid))
      } else {
        commands.push(`COPY ${source.path} ${range} ${destination}`)
        setFlags(range, (set) => set.add("\\Deleted"))
        const byUid = capabilities.includes("UIDPLUS")
        commands.push(`${byUid ? "UID EXPUNGE" : "EXPUNGE"} ${source.path}`)
        expunge(byUid ? uids : undefined)
      }
      return { path: source.path, destination }
    }),
    append: vi.fn(
      async (path: string, raw: string | Buffer, flags?: string[]) => {
        const content = raw.toString()
        const dest = folders.find((f) => f.path === path)
        if (!dest) throw new Error(`Mailbox doesn't exist: ${path}`)
        if (dest.refusesColonKeywords && hasColonKeyword(flags ?? [])) {
          throw badResponse("Parse Error")
        }
        commands.push(`APPEND ${path} (${(flags ?? []).join(" ")})`)
        const uid = Math.max(0, ...dest.messages.map((m) => m.uid)) + 1
        const messageId = headerOf(content, "Message-ID")
        dest.messages.push({
          uid,
          messageId,
          date: new Date().toISOString(),
          subject: headerOf(content, "Subject") ?? "",
          from: headerOf(content, "From") ?? "",
          to: headerOf(content, "To"),
          cc: headerOf(content, "Cc"),
          bcc: headerOf(content, "Bcc"),
          flags: kept(dest, flags ?? []),
          source: content,
          // Enough structure for the draft tools: whether a text part exists.
          bodyStructure: hasTextBody(content)
            ? {
                type: "multipart/mixed",
                childNodes: [{ type: "text/plain", part: "1" }],
              }
            : { type: "text/html", part: "1" },
        })
        return { destination: path, uid }
      },
    ),
    noop: vi.fn(async () => {}),
    messageDelete: vi.fn(async (range: string, opts?: { uid?: boolean }) => {
      if (!opts?.uid) throw new Error("messageDelete without uid: true")
      if (!open || open.refuseWrites) return false
      setFlags(range, (set) => set.add("\\Deleted"))
      const byUid = capabilities.includes("UIDPLUS")
      commands.push(`${byUid ? "UID EXPUNGE" : "EXPUNGE"} ${open.path}`)
      expunge(byUid ? parseRanges(range) : undefined)
      return true
    }),
    search: vi.fn(async (q: SearchObject) => {
      // imapflow refuses EMAILID without OBJECTID or Gmail's extension.
      const stable = ["OBJECTID", "X-GM-EXT-1"].some((c) =>
        capabilities.includes(c),
      )
      if (JSON.stringify(q).includes('"emailId"') && !stable) {
        throw new Error("Missing server extension")
      }
      if (
        open?.refusesColonKeywords &&
        /"(un)?[kK]eyword"/.test(JSON.stringify(q))
      ) {
        return []
      }
      return (open?.messages ?? [])
        .filter((m) => matches(m, q))
        .map((m) => m.uid)
    }),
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
        // An appended message's part is read from its source, numbered as
        // IMAP numbers it.
        const fromSource =
          part && !m.parts?.[part] && m.source !== undefined && !m.text
            ? (await simpleParser(m.source)).attachments.find(
                (a) => a.partId === part,
              )?.content
            : undefined
        return {
          meta: {},
          content: (async function* () {
            // Without a part, the whole message source, as imapflow gives it.
            yield Buffer.from(
              part
                ? (fromSource ?? m.parts?.[part] ?? m.text ?? "")
                : (m.source ?? m.text ?? ""),
            )
          })(),
        }
      },
    ),
  }
  const createClient = vi.fn(() => client as unknown as ImapFlow)
  return { client, createClient, imap: sharedConnection(createClient) }
}
