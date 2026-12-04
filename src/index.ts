#!/usr/bin/env node

import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"
import "dotenv/config"
import { ImapFlow } from "imapflow"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"

import { parseAccess, restrictToAccess } from "./access.js"
import { buildInstructions } from "./instructions.js"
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

  const imapConfig = {
    host: process.env.IMAP_HOST || "",
    port: parseInt(process.env.IMAP_PORT || "993"),
    secure: process.env.IMAP_USE_SSL === "true",
    auth: {
      user: process.env.IMAP_USERNAME || "",
      pass: process.env.IMAP_PASSWORD || "",
    },
    // Verify the server certificate unless the user explicitly opts out,
    // for a server with a self-signed or otherwise untrusted certificate.
    tls: {
      rejectUnauthorized: process.env.IMAP_TLS_REJECT_UNAUTHORIZED !== "false",
    },
    // Like the imap package, never upgrade a non-SSL connection with STARTTLS.
    doSTARTTLS: false,
    // imapflow logs to stdout by default, which carries the MCP protocol.
    logger: false as const,
  }

  const createClient = () => new ImapFlow(imapConfig)
  registerCreateDraft(createClient, server)
  registerSearchEmails(createClient, server)
  registerGetEmail(createClient, server)
  registerGetThread(createClient, server)
  registerMarkEmails(createClient, server)
  registerArchiveEmails(createClient, server)
  registerMoveEmails(createClient, server)
  registerTrashEmails(createClient, server)
  registerUnsubscribeFromList(createClient, server)

  // Start receiving messages on stdin and sending messages on stdout
  const transport = new StdioServerTransport()
  await server.connect(transport)
  // stdout is the MCP transport, so the log goes to stderr.
  console.error(`imap-mcp started with access level ${access.level}`)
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
