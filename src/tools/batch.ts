// Shared plumbing for the tools that change mail (mark_emails,
// archive_emails, move_emails, trash_emails): the ids argument, finding where
// each id's message is, moving messages between folders, and the per-id
// result line. Shaped like langmail-mcp's file-emails-common.

import type { ImapFlow, ListResponse } from "imapflow"
import { z } from "zod/v4"

import {
  decodeMessageId,
  errorMessage,
  errorResult,
  examine,
  type MessageRef,
  placeOf,
  searchUids,
  selectableFolders,
  textResult,
  type ToolResult,
  uidRanges,
} from "./imap.js"

const MAX_IDS = 50

export const idsShape = {
  ids: z
    .array(z.string().min(1))
    .min(1)
    .max(MAX_IDS)
    .describe(
      `Message ids to act on (1–${MAX_IDS}), as returned by search_emails or get_thread. ` +
        "To act on a whole conversation, pass every id get_thread lists.",
    ),
}

/** Duplicates collapse, so one message never counts twice. */
export const uniqueIds = (ids: string[]): string[] => [...new Set(ids)]

/** One copy of a message: a UID in a folder. */
export interface Location {
  folder: ListResponse
  uid: number
}

export const NOT_FOUND = "not found"
const NOT_AN_ID = "not a message id"

/** What happened to one id. */
export type Outcome =
  | { id: string; status: "changed" | "already" }
  | { id: string; status: "failed"; reason: string }

export interface Located {
  folders: ListResponse[]
  /** Every copy of each id found, in folder-listing order. */
  locations: Map<string, Location[]>
  /** Ids that name no message, with the reason. */
  failed: Outcome[]
}

/**
 * Finds every copy of each id's message: for a stable id one SEARCH per
 * folder for all of them, for a UID id its folder, UIDVALIDITY and UID.
 */
export async function locateMessages(
  client: ImapFlow,
  ids: string[],
): Promise<Located> {
  const folders = await selectableFolders(client)
  const locations = new Map<string, Location[]>()
  const failed: Outcome[] = []
  const add = (id: string, loc: Location) =>
    locations.set(id, [...(locations.get(id) ?? []), loc])

  const stable = new Map<string, string>()
  const byPath = new Map<
    string,
    { id: string; uidValidity: string; uid: number }[]
  >()
  for (const id of ids) {
    const ref: MessageRef | undefined = decodeMessageId(id)
    if (!ref) {
      failed.push({ id, status: "failed", reason: NOT_AN_ID })
    } else if (ref.kind === "stable") {
      stable.set(ref.emailId, id)
    } else {
      byPath.set(ref.path, [...(byPath.get(ref.path) ?? []), { id, ...ref }])
    }
  }

  for (const folder of folders) {
    const wanted = byPath.get(folder.path) ?? []
    if (stable.size === 0 && wanted.length === 0) continue
    const opened = await examine(client, folder.path)
    if (!opened || opened.exists === 0) continue
    if (stable.size > 0) {
      const emailIds = [...stable.keys()]
      const uids = await searchUids(
        client,
        emailIds.length === 1
          ? { emailId: emailIds[0] }
          : { or: emailIds.map((emailId) => ({ emailId })) },
        folder.path,
      )
      if (uids.length > 0) {
        for await (const msg of client.fetch(
          uidRanges(uids),
          { uid: true, emailId: true },
          { uid: true },
        )) {
          const id = msg.emailId ? stable.get(msg.emailId) : undefined
          if (id) add(id, { folder, uid: msg.uid })
        }
      }
    }
    const current = wanted.filter(
      (w) => w.uidValidity === opened.uidValidity.toString(),
    )
    if (current.length > 0) {
      const present = new Set(
        await searchUids(
          client,
          { uid: uidRanges(current.map((w) => w.uid)) },
          folder.path,
        ),
      )
      for (const w of current) {
        if (present.has(w.uid)) add(w.id, { folder, uid: w.uid })
      }
    }
  }

  for (const id of ids) {
    if (!locations.has(id) && !failed.some((f) => f.id === id)) {
      failed.push({ id, status: "failed", reason: NOT_FOUND })
    }
  }
  return { folders, locations, failed }
}

/** The ids whose copies are listed, grouped by folder path. */
export function byFolder(
  copies: { id: string; loc: Location }[],
): Map<string, { id: string; uid: number }[]> {
  const out = new Map<string, { id: string; uid: number }[]>()
  for (const { id, loc } of copies) {
    out.set(loc.folder.path, [
      ...(out.get(loc.folder.path) ?? []),
      { id, uid: loc.uid },
    ])
  }
  return out
}

/** Gmail's All Mail: every message that is not in Spam or Trash. */
export const isAllMail = (folder: ListResponse): boolean =>
  folder.specialUse?.toLowerCase() === "\\all"

/**
 * A folder that shows messages by a flag (Gmail's Starred and Important):
 * moving a message out of it clears the flag, so it is never a source.
 */
const isFlagView = (folder: ListResponse): boolean =>
  ["\\flagged", "\\important"].includes(folder.specialUse?.toLowerCase() ?? "")

/**
 * Moves each listed copy into `destination`, folder by folder, with UID
 * MOVE. Without MOVE (RFC 6851), imapflow copies, flags `\Deleted` and
 * expunges: by UID with UIDPLUS (RFC 4315), else with a plain EXPUNGE that
 * would take every `\Deleted` message, so then a folder holding others is
 * left alone. Returns the ids moved and the reason for each that failed.
 */
export async function moveCopies(
  client: ImapFlow,
  copies: { id: string; loc: Location }[],
  destination: ListResponse,
): Promise<{ moved: Set<string>; failed: Map<string, string> }> {
  // Gmail's All Mail holds every message that is not in Spam or Trash, and
  // taking one out of it deletes it. COPY adds the destination label and
  // leaves it there; only into Trash does it leave All Mail.
  const copyFrom = new Set(
    copies.filter((c) => isAllMail(c.loc.folder)).map((c) => c.loc.folder.path),
  )
  const toTrash = placeOf(destination)?.name === "Trash"
  const moved = new Set<string>()
  const failed = new Map<string, string>()
  const caps = client.capabilities
  const plainExpunge = !caps.has("MOVE") && !caps.has("UIDPLUS")
  for (const [path, entries] of byFolder(copies)) {
    const uids = entries.map((e) => e.uid)
    const fail = (reason: string) =>
      entries.forEach((e) => failed.set(e.id, reason))
    try {
      await client.mailboxOpen(path)
      if (copyFrom.has(path) && !toTrash) {
        if (
          !(await client.messageCopy(uidRanges(uids), destination.path, {
            uid: true,
          }))
        ) {
          fail(`the server refused the copy out of ${path}`)
          continue
        }
        entries.forEach((e) => moved.add(e.id))
        continue
      }
      if (plainExpunge) {
        const deleted = await searchUids(client, { deleted: true }, path)
        if (deleted.some((uid) => !uids.includes(uid))) {
          fail(
            `the server cannot move without expunging the other deleted messages in ${path}`,
          )
          continue
        }
      }
      const result = await client.messageMove(
        uidRanges(uids),
        destination.path,
        {
          uid: true,
        },
      )
      if (!result) {
        fail(`the server refused the move out of ${path}`)
        continue
      }
      entries.forEach((e) => moved.add(e.id))
    } catch (err) {
      fail(errorMessage(err))
    }
  }
  return { moved, failed }
}

/**
 * Turns per-copy results into one outcome per id: changed when any copy
 * changed, failed when none did and one failed, otherwise already in place.
 */
export function outcomesOf(
  ids: string[],
  changed: Set<string>,
  failed: Map<string, string>,
): Outcome[] {
  return ids.map((id) => {
    if (changed.has(id)) return { id, status: "changed" }
    const reason = failed.get(id)
    if (reason !== undefined) return { id, status: "failed", reason }
    return { id, status: "already" }
  })
}

/**
 * langmail-mcp's result line, "Archived 2 message(s).", plus how many were
 * already in place and each id not updated with the reason. An error only
 * when nothing changed and an id was refused: an id whose message is gone or
 * has moved is listed, not an error for the whole call.
 */
export function formatBatchResult(
  verb: string,
  outcomes: Outcome[],
  opts: { suffix?: string; already: string },
): ToolResult {
  const changed = outcomes.filter((o) => o.status === "changed").length
  const already = outcomes.filter((o) => o.status === "already").length
  const failed = outcomes.flatMap((o) => (o.status === "failed" ? [o] : []))
  let text = `${verb} ${changed} message(s)${opts.suffix ?? ""}.`
  if (already > 0) text += ` ${already} message(s) ${opts.already}.`
  if (failed.length === 0) return textResult(text)
  text += ` Not updated (${failed.length}): ${failed.map((f) => `${f.id} (${f.reason})`).join(", ")}.`
  if (failed.some((f) => f.reason === NOT_FOUND || f.reason === NOT_AN_ID)) {
    text += " Re-run search_emails or get_thread for current ids."
  }
  const refused = failed.some((f) => f.reason !== NOT_FOUND)
  return changed === 0 && already === 0 && refused
    ? errorResult(text)
    : textResult(text)
}

/**
 * Moves every id's message into `destination` from the copies `sourcesOf`
 * picks; an id with no copy to move is already in place. Outcomes come back
 * in the order of `ids`.
 */
export async function fileMessages(
  client: ImapFlow,
  ids: string[],
  located: Located,
  destination: ListResponse,
  sourcesOf: (locations: Location[]) => Location[],
): Promise<Outcome[]> {
  const copies = [...located.locations].flatMap(([id, locs]) =>
    sourcesOf(locs).map((loc) => ({ id, loc })),
  )
  const { moved, failed } = await moveCopies(client, copies, destination)
  const outcomes = new Map<string, Outcome>([
    ...outcomesOf([...located.locations.keys()], moved, failed).map(
      (o) => [o.id, o] as const,
    ),
    ...located.failed.map((o) => [o.id, o] as const),
  ])
  return ids.flatMap((id) => outcomes.get(id) ?? [])
}

/**
 * Every copy outside `destination`, flag views left out. On Gmail, All Mail follows the other
 * folders (labels), so it is a source only when the message is in no other
 * folder, the destination included.
 */
export function copiesOutside(destination: ListResponse) {
  return (locations: Location[]): Location[] => {
    const others = locations.filter(
      (l) => l.folder.path !== destination.path && !isFlagView(l.folder),
    )
    const labelled = others.filter((l) => !isAllMail(l.folder))
    if (labelled.length > 0) return labelled
    // Already in the destination, and in All Mail only because of it.
    if (locations.some((l) => l.folder.path === destination.path)) return []
    return others
  }
}
