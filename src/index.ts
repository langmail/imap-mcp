#!/usr/bin/env node

import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"
import "dotenv/config"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"

import { parseAccess, restrictToAccess } from "./access.js"
import { clientFactory, missingSettings, startLine } from "./config.js"
import { buildInstructions } from "./instructions.js"
import { sharedConnection } from "./tools/imap.js"
import { registerArchiveEmails } from "./tools/archive-emails.js"
import { registerCreateDraft } from "./tools/create-draft.js"
import { registerGetEmail } from "./tools/get-email.js"
import { registerGetThread } from "./tools/get-thread.js"
import { registerMarkEmails } from "./tools/mark-emails.js"
import { registerMoveEmails } from "./tools/move-emails.js"
import { registerSearchEmails } from "./tools/search-emails.js"
import { registerTrashEmails } from "./tools/trash-emails.js"
import { registerUnsubscribeFromList } from "./tools/unsubscribe-from-list.js"

export async function main() {
  const access = parseAccess(process.argv.slice(2), process.env)
  if (!access.ok) {
    console.error(access.message)
    process.exit(2)
  }
  const server = new McpServer(
    {
      name: "imap-mcp",
      version: "0.1.0",
    },
    { instructions: buildInstructions(access.level) },
  )
  restrictToAccess(server, access.level)

  const missing = missingSettings(process.env)
  // One IMAP connection for every tool call, logged out once the client
  // closes stdin, so the open socket does not keep the process running.
  const imap = sharedConnection(clientFactory(process.env))
  process.stdin.on("end", () => void imap.close())
  registerCreateDraft(imap, server)
  registerSearchEmails(imap, server)
  registerGetEmail(imap, server)
  registerGetThread(imap, server)
  registerMarkEmails(imap, server)
  registerArchiveEmails(imap, server)
  registerMoveEmails(imap, server)
  registerTrashEmails(imap, server)
  registerUnsubscribeFromList(imap, server)

  // Start receiving messages on stdin and sending messages on stdout
  const transport = new StdioServerTransport()
  await server.connect(transport)
  // stdout is the MCP transport, so the log goes to stderr.
  console.error(startLine(access.level, missing))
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
