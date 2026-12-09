// Access levels: what an agent may do through this server, set by the user
// with --access or MCP_ACCESS (the names, values and default are
// langmail-mcp's). Each level offers its own tools plus those of the levels
// below.
//
//   read-only    reads the mailbox.
//   no-send      also changes the mailbox, such as saving drafts. Nothing
//                leaves it and nobody else is told.
//   everything   also reaches other people, such as sending mail.
//
// A tool outside the level is left out of the tool list. A client may still
// call it from a list it cached at a higher level; that call gets an in-band
// `isError` result that says why and where the level is changed, rather than
// the SDK's "Tool X not found", which gives the agent no reason and no next
// step.

import { parseArgs } from "node:util"
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server"

export type AccessLevel = "read-only" | "no-send" | "everything"

export const ACCESS_LEVELS: readonly AccessLevel[] = [
  "read-only",
  "no-send",
  "everything",
]

const DEFAULT_ACCESS: AccessLevel = "everything"

// The level of every tool. Registering a tool that has none here fails, so
// every test that builds the server fails until it gets one.
export const TOOL_ACCESS: Record<string, AccessLevel> = {
  archive_emails: "no-send",
  create_draft: "no-send",
  delete_draft: "no-send",
  download_attachment: "read-only",
  download_email: "read-only",
  forward_message: "everything",
  get_draft: "read-only",
  get_email: "read-only",
  get_thread: "read-only",
  list_drafts: "read-only",
  mark_emails: "no-send",
  move_emails: "no-send",
  preview_email: "read-only",
  reply_to_message: "everything",
  search_emails: "read-only",
  send_draft: "everything",
  trash_emails: "no-send",
  unsubscribe_from_list: "everything",
  update_draft: "no-send",
  upload_attachments: "no-send",
}

const NAMES: Record<AccessLevel, string> = {
  everything: "Everything",
  "no-send": "Change, never send",
  "read-only": "Read only",
}

const ALLOWS: Record<AccessLevel, string> = {
  everything: "",
  "no-send":
    ", which lets it change the mailbox, such as filing mail and saving drafts, but not send mail or reach anyone else",
  "read-only":
    ", which lets it read the mailbox but not change or send anything",
}

const isAccessLevel = (raw: string): raw is AccessLevel =>
  (ACCESS_LEVELS as readonly string[]).includes(raw)

/**
 * Reads the level from `--access`, else `MCP_ACCESS`, else the default. Pure:
 * the caller prints the message and exits.
 */
export function parseAccess(
  argv: string[],
  env: Record<string, string | undefined>,
): { ok: true; level: AccessLevel } | { ok: false; message: string } {
  // Not strict: imap-mcp ignored its arguments before this flag, so a stray
  // one must not stop a setup that started until now.
  const { values } = parseArgs({
    args: argv,
    options: { access: { type: "string" } },
    strict: false,
    allowPositionals: true,
  })
  // A bare `--access` comes back as true: an empty level, not an unset one.
  const flag =
    values.access === undefined
      ? undefined
      : typeof values.access === "string"
        ? values.access.trim()
        : ""
  const raw = flag ?? (env.MCP_ACCESS?.trim() || DEFAULT_ACCESS)
  if (isAccessLevel(raw)) return { ok: true, level: raw }
  return {
    ok: false,
    message: `imap-mcp cannot start: MCP_ACCESS (--access): "${raw}" is not an access level; use ${ACCESS_LEVELS.join(", ")}`,
  }
}

const allows = (level: AccessLevel, tool: string): boolean =>
  ACCESS_LEVELS.indexOf(TOOL_ACCESS[tool]) <= ACCESS_LEVELS.indexOf(level)

export const refusalText = (tool: string, level: AccessLevel): string =>
  `${tool} is not available: the user started this server with ${NAMES[level]} access${ALLOWS[level]}. Nothing was changed or sent. The user can change the access level by restarting the server with the --access option.`

type Register = (name: string, ...rest: unknown[]) => { disable(): void }
type SetRequestHandler = (method: string, ...rest: unknown[]) => void
type CallHandler = (request: unknown, ctx: unknown) => unknown

/**
 * Offers only the tools `level` allows. Call right after constructing the
 * server, before any tool is registered.
 */
export function restrictToAccess(server: McpServer, level: AccessLevel) {
  const excluded = new Set<string>()

  // A tool outside the level is still registered, but disabled, so the SDK
  // leaves it out of tools/list and installs its tools/call handler even when
  // the level allows no tool at all.
  const restrict = (register: Register): Register => {
    return (name, ...rest) => {
      if (!Object.hasOwn(TOOL_ACCESS, name)) {
        throw new Error(
          `Tool ${name} has no access level: add it to TOOL_ACCESS in src/access.ts`,
        )
      }
      const registered = register(name, ...rest)
      if (!allows(level, name)) {
        excluded.add(name)
        registered.disable()
      }
      return registered
    }
  }
  server.registerTool = restrict(
    server.registerTool.bind(server) as Register,
  ) as unknown as typeof server.registerTool

  // McpServer installs its tools/call handler with the first tool. Wrap it as
  // it is installed, so a call to an excluded tool is answered here.
  const lowLevel = server.server
  const setRequestHandler = lowLevel.setRequestHandler.bind(
    lowLevel,
  ) as SetRequestHandler
  const patched: SetRequestHandler = (method, ...rest) => {
    if (method !== "tools/call") {
      setRequestHandler(method, ...rest)
      return
    }
    // The handler comes last, after an optional schemas argument.
    const before = rest.slice(0, -1)
    const call = rest[rest.length - 1] as CallHandler
    setRequestHandler(method, ...before, (request: unknown, ctx: unknown) => {
      const name = (request as { params?: { name?: unknown } }).params?.name
      if (typeof name === "string" && excluded.has(name)) {
        const result: CallToolResult = {
          content: [{ type: "text", text: refusalText(name, level) }],
          isError: true,
        }
        return result
      }
      return call(request, ctx)
    })
  }
  lowLevel.setRequestHandler =
    patched as unknown as typeof lowLevel.setRequestHandler
}
