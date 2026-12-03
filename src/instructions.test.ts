import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import type { ImapFlow } from "imapflow"

import { INSTRUCTIONS } from "./instructions.js"
import { registerCreateDraft } from "./tools/create-draft.js"
import { registerGetEmail } from "./tools/get-email.js"
import { registerSearchEmails } from "./tools/search-emails.js"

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
  return names
}

describe("server instructions", () => {
  test("fit in what Claude Code shows", () => {
    expect(INSTRUCTIONS.length).toBeLessThan(4096)
  })

  test("name only registered tools, and every registered tool", () => {
    const tools = registeredTools()
    const named = new Set(INSTRUCTIONS.match(/\b[a-z]+_[a-z_]+\b/g))
    expect([...named].sort()).toEqual([...tools].sort())
  })
})
