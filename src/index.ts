#!/usr/bin/env node

import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"
import "dotenv/config"
import { McpServer } from "@modelcontextprotocol/server"
import nodemailer from "nodemailer"
import { serveStdio } from "@modelcontextprotocol/server/stdio"

import { type AccessLevel, parseAccess, restrictToAccess } from "./access.js"
import {
  clientFactory,
  missingSettings,
  smtpOptions,
  startLine,
} from "./config.js"
import { registerEmailViewerResource } from "./email-render/viewer-resource.js"
import { buildInstructions } from "./instructions.js"
import { type Links, parseLinkSettings, startLinks } from "./links.js"
import { pqcWarning } from "./pqc.js"
import { type Imap, sharedConnection } from "./tools/imap.js"
import { registerArchiveEmails } from "./tools/archive-emails.js"
import { registerCreateDraft } from "./tools/create-draft.js"
import { registerDeleteDraft } from "./tools/delete-draft.js"
import { registerDownloadAttachment } from "./tools/download-attachment.js"
import { registerDownloadEmail } from "./tools/download-email.js"
import { registerForwardMessage } from "./tools/forward-message.js"
import { registerGetDraft } from "./tools/get-draft.js"
import { registerGetEmail } from "./tools/get-email.js"
import { registerGetThread } from "./tools/get-thread.js"
import { registerListDrafts } from "./tools/list-drafts.js"
import { registerMarkEmails } from "./tools/mark-emails.js"
import { registerMoveEmails } from "./tools/move-emails.js"
import { registerPreviewEmail } from "./tools/preview-email.js"
import { registerReplyToMessage } from "./tools/reply-to-message.js"
import { registerSearchEmails } from "./tools/search-emails.js"
import { registerSendDraft, type Smtp } from "./tools/send-draft.js"
import { registerTrashEmails } from "./tools/trash-emails.js"
import { registerUnsubscribeFromList } from "./tools/unsubscribe-from-list.js"
import { registerUpdateDraft } from "./tools/update-draft.js"
import { registerUploadAttachments } from "./tools/upload-attachments.js"

/**
 * Builds the server with the tools `level` allows, all running on `imap`.
 * send_draft, reply_to_message and forward_message exist only with an SMTP
 * server to send through. Without `links` (no account set up), the file
 * tools answer with the setup error.
 */
export function createServer(
  level: AccessLevel,
  imap: Imap,
  smtp?: Smtp,
  links?: Links,
): McpServer {
  const canSend = smtp !== undefined && level === "everything"
  const server = new McpServer(
    {
      name: "imap-mcp",
      version: "0.1.0",
    },
    { instructions: buildInstructions(level, canSend) },
  )
  restrictToAccess(server, level)

  registerCreateDraft(imap, server, canSend, links)
  registerListDrafts(imap, server, canSend)
  registerGetDraft(imap, server, canSend)
  registerUpdateDraft(imap, server, links)
  registerDeleteDraft(imap, server)
  registerSearchEmails(imap, server)
  registerGetEmail(imap, server)
  registerPreviewEmail(imap, links, server)
  registerEmailViewerResource(server, links)
  registerGetThread(imap, server)
  registerDownloadAttachment(imap, links, server)
  registerDownloadEmail(imap, links, server)
  registerUploadAttachments(links, server)
  registerMarkEmails(imap, server)
  registerArchiveEmails(imap, server)
  registerMoveEmails(imap, server)
  registerTrashEmails(imap, server)
  registerUnsubscribeFromList(imap, server)
  if (smtp) {
    registerSendDraft(imap, smtp, server)
    registerReplyToMessage(imap, smtp, server)
    registerForwardMessage(imap, smtp, server)
  }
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
  const linkSettings = parseLinkSettings(process.env)
  if (!linkSettings.ok) {
    console.error(linkSettings.message)
    process.exit(2)
  }
  const missing = missingSettings(process.env)
  // One IMAP connection for every tool call, shared by every server
  // serveStdio builds, and logged out once the client closes stdin, so the
  // open socket does not keep the process running.
  const imap = sharedConnection(clientFactory(process.env))
  // The listener the file tools' links point at, as langmail-mcp runs one
  // next to stdio: only with an account, since no tool mints a link without.
  const links = missing.length
    ? undefined
    : startLinks(imap, linkSettings.settings, (error) => {
        console.error(
          `imap-mcp cannot start: cannot listen on ${linkSettings.settings.host}:${linkSettings.settings.port} (MCP_HOST, MCP_PORT) for attachment links: ${error.message}`,
        )
        process.exit(1)
      })
  process.stdin.on("end", () => {
    void imap.close()
    void links?.close()
  })
  const smtpSettings = smtpOptions(process.env)
  const transport = smtpSettings && nodemailer.createTransport(smtpSettings)
  const smtp: Smtp | undefined = transport && {
    verify: () => transport.verify(),
    sendMail: (mail) => transport.sendMail(mail),
  }
  const handle = serveStdio(
    () => createServer(access.level, imap, smtp, links),
    {
      // serveStdio reports errors only here: a server that fails to build or a
      // rejected message would otherwise leave no trace.
      onerror: (error) => console.error(error),
    },
  )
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
