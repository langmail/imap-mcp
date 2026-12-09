import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"
import type { ImapFlow } from "imapflow"

import { ACCESS_LEVELS, TOOL_ACCESS } from "./access.js"
import { buildInstructions } from "./instructions.js"
import { registerCreateDraft } from "./tools/create-draft.js"
import { registerListDrafts } from "./tools/list-drafts.js"
import { registerGetDraft } from "./tools/get-draft.js"
import { registerDeleteDraft } from "./tools/delete-draft.js"
import { registerUpdateDraft } from "./tools/update-draft.js"
import { registerGetEmail } from "./tools/get-email.js"
import { registerGetThread } from "./tools/get-thread.js"
import { registerSearchEmails } from "./tools/search-emails.js"
import { registerMarkEmails } from "./tools/mark-emails.js"
import { registerArchiveEmails } from "./tools/archive-emails.js"
import { registerMoveEmails } from "./tools/move-emails.js"
import { registerTrashEmails } from "./tools/trash-emails.js"
import { registerUnsubscribeFromList } from "./tools/unsubscribe-from-list.js"
import { sharedConnection } from "./tools/imap.js"
import { registerSendDraft } from "./tools/send-draft.js"
import { registerReplyToMessage } from "./tools/reply-to-message.js"
import { registerForwardMessage } from "./tools/forward-message.js"
import { registerDownloadAttachment } from "./tools/download-attachment.js"
import { registerDownloadEmail } from "./tools/download-email.js"
import { registerUploadAttachments } from "./tools/upload-attachments.js"
import { registerPreviewEmail } from "./tools/preview-email.js"

function registeredTools(withSend = false): string[] {
  const names: string[] = []
  const server = {
    registerTool: vi.fn((name: string) => names.push(name)),
  } as unknown as McpServer
  const imap = sharedConnection(() => ({}) as ImapFlow)
  registerCreateDraft(imap, server)
  registerListDrafts(imap, server)
  registerGetDraft(imap, server)
  registerUpdateDraft(imap, server)
  registerDeleteDraft(imap, server)
  registerSearchEmails(imap, server)
  registerGetEmail(imap, server)
  registerPreviewEmail(imap, undefined, server)
  registerGetThread(imap, server)
  registerMarkEmails(imap, server)
  registerArchiveEmails(imap, server)
  registerMoveEmails(imap, server)
  registerTrashEmails(imap, server)
  registerUnsubscribeFromList(imap, server)
  registerDownloadAttachment(imap, undefined, server)
  registerDownloadEmail(imap, undefined, server)
  registerUploadAttachments(undefined, server)
  if (withSend) {
    const smtp = { verify: async () => true, sendMail: async () => ({}) }
    registerSendDraft(imap, smtp, server)
    registerReplyToMessage(imap, smtp, server)
    registerForwardMessage(imap, smtp, server)
  }
  return names
}

describe.each(ACCESS_LEVELS)("server instructions at %s", (level) => {
  const instructions = buildInstructions(level)

  test("fit in what Claude Code shows", () => {
    expect(instructions.length).toBeLessThan(4096)
  })

  test("name exactly the tools the level offers", () => {
    const offered = registeredTools().filter(
      (tool) =>
        ACCESS_LEVELS.indexOf(TOOL_ACCESS[tool]) <=
        ACCESS_LEVELS.indexOf(level),
    )
    const named = new Set(instructions.match(/\b[a-z]+_[a-z_]+\b/g))
    expect([...named].sort()).toEqual(offered.sort())
  })
})

describe("server instructions with send_draft offered", () => {
  const instructions = buildInstructions("everything", true)

  test("fit in what Claude Code shows", () => {
    expect(instructions.length).toBeLessThan(4096)
  })

  test("name every tool, the sending ones included", () => {
    const named = new Set(instructions.match(/\b[a-z]+_[a-z_]+\b/g))
    expect([...named].sort()).toEqual(registeredTools(true).sort())
  })
})
