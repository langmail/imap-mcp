#!/usr/bin/env node

import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"
import "dotenv/config"
import { McpServer } from "@modelcontextprotocol/server"
import { serveStdio } from "@modelcontextprotocol/server/stdio"

import { type AccessLevel, parseAccess, restrictToAccess } from "./access.js"
import { clientFactory, missingSettings, startLine } from "./config.js"
import { buildInstructions } from "./instructions.js"
import { pqcWarning } from "./pqc.js"
import { type Imap, sharedConnection } from "./tools/imap.js"
import { registerArchiveEmails } from "./tools/archive-emails.js"
import { registerCreateDraft } from "./tools/create-draft.js"
import { registerGetDraft } from "./tools/get-draft.js"
import { registerGetEmail } from "./tools/get-email.js"
import { registerGetThread } from "./tools/get-thread.js"
import { registerListDrafts } from "./tools/list-drafts.js"
import { registerMarkEmails } from "./tools/mark-emails.js"
import { registerMoveEmails } from "./tools/move-emails.js"
import { registerSearchEmails } from "./tools/search-emails.js"
import { registerTrashEmails } from "./tools/trash-emails.js"
import { registerUnsubscribeFromList } from "./tools/unsubscribe-from-list.js"

/**
 * Builds the server with the tools `level` allows, all running on `imap`.
 */
export function createServer(level: AccessLevel, imap: Imap): McpServer {
  const server = new McpServer(
    {
      name: "imap-mcp",
      version: "0.1.0",
    },
    { instructions: buildInstructions(level) },
  )
  restrictToAccess(server, level)

  registerCreateDraft(imap, server)
  registerListDrafts(imap, server)
  registerGetDraft(imap, server)
  registerSearchEmails(imap, server)
  registerGetEmail(imap, server)
  registerGetThread(imap, server)
  registerMarkEmails(imap, server)
  registerArchiveEmails(imap, server)
  registerMoveEmails(imap, server)
  registerTrashEmails(imap, server)
  registerUnsubscribeFromList(imap, server)
  return server
}

/**
 * Serves MCP on stdin and stdout. serveStdio answers 2026-07-28 clients and
 * 2025-era clients alike, building one server for the connection once the
 * opening message names the revision.
 */
export function main() {
  const access = parseAccess(process.argv.slice(2), process.env)
  if (!access.ok) {
    console.error(access.message)
    process.exit(2)
  }
  const missing = missingSettings(process.env)
  // One IMAP connection for every tool call, shared by every server
  // serveStdio builds, and logged out once the client closes stdin, so the
  // open socket does not keep the process running.
  const imap = sharedConnection(clientFactory(process.env))
  process.stdin.on("end", () => void imap.close())
  const handle = serveStdio(() => createServer(access.level, imap), {
    // serveStdio reports errors only here: a server that fails to build or a
    // rejected message would otherwise leave no trace.
    onerror: (error) => console.error(error),
  })
  // stdout is the MCP transport, so the log goes to stderr.
  console.error(startLine(access.level, missing))
  const warning = pqcWarning()
  if (warning) console.error(warning)
  return handle
}

/**
 * Whether `scriptPath` (`process.argv[1]`) launched the module at
 * `moduleUrl`. npm's bin link and `npx` run this file through a symlink, so
 * both sides are compared as resolved file paths, not as URLs.
 */
export function isEntryPoint(
  scriptPath: string | undefined,
  moduleUrl: string,
): boolean {
  if (!scriptPath) return false
  try {
    return realpathSync(scriptPath) === realpathSync(fileURLToPath(moduleUrl))
  } catch {
    return false
  }
}

// Only run main if this file is executed directly (not imported)
if (isEntryPoint(process.argv[1], import.meta.url)) {
  main()
}
