import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import type { ImapFlow } from "imapflow"

import { ACCESS_LEVELS, TOOL_ACCESS } from "./access.js"
import { buildInstructions } from "./instructions.js"
import { registerCreateDraft } from "./tools/create-draft.js"
import { registerGetEmail } from "./tools/get-email.js"
import { registerGetThread } from "./tools/get-thread.js"
import { registerSearchEmails } from "./tools/search-emails.js"
import { registerMarkEmails } from "./tools/mark-emails.js"
import { registerArchiveEmails } from "./tools/archive-emails.js"
import { registerMoveEmails } from "./tools/move-emails.js"
import { registerTrashEmails } from "./tools/trash-emails.js"
import { registerUnsubscribeFromList } from "./tools/unsubscribe-from-list.js"

function registeredTools(): string[] {
  const names: string[] = []
  const server = {
    tool: vi.fn((name: string) => names.push(name)),
    registerTool: vi.fn((name: string) => names.push(name)),
  } as unknown as McpServer
  const createClient = () => ({}) as ImapFlow
  registerCreateDraft(createClient, server)
  registerSearchEmails(createClient, server)
  registerGetEmail(createClient, server)
  registerGetThread(createClient, server)
  registerMarkEmails(createClient, server)
  registerArchiveEmails(createClient, server)
  registerMoveEmails(createClient, server)
  registerTrashEmails(createClient, server)
  registerUnsubscribeFromList(createClient, server)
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
