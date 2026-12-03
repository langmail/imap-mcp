import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { ImapFlow } from "imapflow"

// Mock the dependencies
vi.mock("@modelcontextprotocol/sdk/server/mcp.js")
vi.mock("@modelcontextprotocol/sdk/server/stdio.js")
vi.mock("imapflow")
vi.mock("./tools/create-draft.js", () => ({
  registerCreateDraft: vi.fn(),
}))
vi.mock("./tools/search-emails.js", () => ({
  registerSearchEmails: vi.fn(),
}))
vi.mock("./tools/get-email.js", () => ({
  registerGetEmail: vi.fn(),
}))

import { registerCreateDraft } from "./tools/create-draft.js"
import { registerSearchEmails } from "./tools/search-emails.js"
import { registerGetEmail } from "./tools/get-email.js"
import { INSTRUCTIONS } from "./instructions.js"

describe("main", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Mock environment variables
    process.env.IMAP_USERNAME = "test@example.com"
    process.env.IMAP_PASSWORD = "testpass"
    process.env.IMAP_HOST = "imap.example.com"
    process.env.IMAP_PORT = "993"
    process.env.IMAP_USE_SSL = "true"
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("starts the mcp server", async () => {
    const mockServer = {
      connect: vi.fn().mockResolvedValue(undefined),
    }
    const mockTransport = {}

    vi.mocked(McpServer).mockImplementation(
      () => mockServer as unknown as McpServer,
    )
    vi.mocked(StdioServerTransport).mockImplementation(
      () => mockTransport as unknown as StdioServerTransport,
    )

    // Import and run main function
    const { main } = await import("./index.js")
    await main()

    // Verify MCP server was created with correct config
    expect(McpServer).toHaveBeenCalledWith(
      { name: "imap-mcp", version: "0.1.0" },
      { instructions: INSTRUCTIONS },
    )

    // Every tool is registered with the same client factory
    const createClient = vi.mocked(registerCreateDraft).mock.calls[0][0]
    expect(vi.mocked(registerSearchEmails).mock.calls[0][0]).toBe(createClient)
    expect(vi.mocked(registerGetEmail).mock.calls[0][0]).toBe(createClient)

    // Verify each tool call gets an IMAP client built from the environment
    createClient()
    expect(ImapFlow).toHaveBeenCalledWith({
      host: "imap.example.com",
      port: 993,
      secure: true,
      auth: { user: "test@example.com", pass: "testpass" },
      tls: { rejectUnauthorized: false },
      doSTARTTLS: false,
      logger: false,
    })

    // Verify transport was created and server connected
    expect(StdioServerTransport).toHaveBeenCalled()
    expect(mockServer.connect).toHaveBeenCalledWith(mockTransport)
  })
})
