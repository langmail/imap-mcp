import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { ImapFlow } from "imapflow"
import { restrictToAccess } from "./access.js"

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
vi.mock("./tools/get-thread.js", () => ({
  registerGetThread: vi.fn(),
}))
vi.mock("./tools/mark-emails.js", () => ({
  registerMarkEmails: vi.fn(),
}))
vi.mock("./tools/archive-emails.js", () => ({
  registerArchiveEmails: vi.fn(),
}))
vi.mock("./tools/move-emails.js", () => ({
  registerMoveEmails: vi.fn(),
}))
vi.mock("./tools/trash-emails.js", () => ({
  registerTrashEmails: vi.fn(),
}))
vi.mock("./tools/unsubscribe-from-list.js", () => ({
  registerUnsubscribeFromList: vi.fn(),
}))
vi.mock("./access.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./access.js")>()),
  restrictToAccess: vi.fn(),
}))

import { registerCreateDraft } from "./tools/create-draft.js"
import { registerSearchEmails } from "./tools/search-emails.js"
import { registerGetEmail } from "./tools/get-email.js"
import { registerGetThread } from "./tools/get-thread.js"
import { registerMarkEmails } from "./tools/mark-emails.js"
import { registerArchiveEmails } from "./tools/archive-emails.js"
import { registerMoveEmails } from "./tools/move-emails.js"
import { registerTrashEmails } from "./tools/trash-emails.js"
import { registerUnsubscribeFromList } from "./tools/unsubscribe-from-list.js"
import { buildInstructions } from "./instructions.js"

describe("main", () => {
  const argv = process.argv

  beforeEach(() => {
    vi.clearAllMocks()
    process.argv = ["node", "imap-mcp"]
    delete process.env.MCP_ACCESS
    // Mock environment variables
    process.env.IMAP_USERNAME = "test@example.com"
    process.env.IMAP_PASSWORD = "testpass"
    process.env.IMAP_HOST = "imap.example.com"
    process.env.IMAP_PORT = "993"
    process.env.IMAP_USE_SSL = "true"
    delete process.env.IMAP_TLS_REJECT_UNAUTHORIZED
  })

  afterEach(() => {
    process.stdin.removeAllListeners("end")
    process.argv = argv
    delete process.env.MCP_ACCESS
    delete process.env.IMAP_TLS_REJECT_UNAUTHORIZED
    vi.restoreAllMocks()
  })

  function mockServer() {
    const server = { connect: vi.fn().mockResolvedValue(undefined) }
    vi.mocked(McpServer).mockImplementation(
      () => server as unknown as McpServer,
    )
    vi.mocked(StdioServerTransport).mockImplementation(
      () => ({}) as unknown as StdioServerTransport,
    )
    return server
  }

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
      { instructions: buildInstructions("everything") },
    )

    // Every tool is registered with the same shared connection
    const imap = vi.mocked(registerCreateDraft).mock.calls[0][0]
    expect(vi.mocked(registerSearchEmails).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerGetEmail).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerGetThread).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerMarkEmails).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerArchiveEmails).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerMoveEmails).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerTrashEmails).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerUnsubscribeFromList).mock.calls[0][0]).toBe(imap)

    // The first tool call builds the IMAP client from the environment
    await imap(async () => {})
    expect(ImapFlow).toHaveBeenCalledWith({
      host: "imap.example.com",
      port: 993,
      secure: true,
      auth: { user: "test@example.com", pass: "testpass" },
      tls: { rejectUnauthorized: true },
      doSTARTTLS: false,
      logger: false,
    })

    // Verify transport was created and server connected
    expect(StdioServerTransport).toHaveBeenCalled()
    expect(mockServer.connect).toHaveBeenCalledWith(mockTransport)
  })

  it("accepts an untrusted certificate only when told to", async () => {
    mockServer()
    process.env.IMAP_TLS_REJECT_UNAUTHORIZED = "false"
    const { main } = await import("./index.js")
    await main()
    const imap = vi.mocked(registerCreateDraft).mock.calls[0][0]
    await imap(async () => {})
    expect(ImapFlow).toHaveBeenCalledWith(
      expect.objectContaining({ tls: { rejectUnauthorized: false } }),
    )
  })

  it("logs out of the shared connection once stdin ends", async () => {
    mockServer()
    const { main } = await import("./index.js")
    await main()
    const imap = vi.mocked(registerCreateDraft).mock.calls[0][0]
    await imap(async () => {})
    const client = vi.mocked(ImapFlow).mock.instances[0]
    vi.mocked(client.logout).mockResolvedValue(undefined)

    process.stdin.emit("end")
    await vi.waitFor(() => expect(client.logout).toHaveBeenCalledOnce())
  })

  it("defaults to everything and logs the level on stderr", async () => {
    mockServer()
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {})
    const { main } = await import("./index.js")
    await main()
    expect(restrictToAccess).toHaveBeenCalledWith(
      expect.anything(),
      "everything",
    )
    expect(stderr).toHaveBeenCalledWith(
      "imap-mcp started with access level everything",
    )
  })

  it("starts without a mailbox, naming the missing settings on stderr", async () => {
    const server = mockServer()
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {})
    delete process.env.IMAP_HOST
    process.env.IMAP_PASSWORD = " "
    const { main } = await import("./index.js")
    await main()
    expect(server.connect).toHaveBeenCalled()
    expect(stderr).toHaveBeenCalledWith(
      "imap-mcp started with access level everything; IMAP_HOST and IMAP_PASSWORD are not set, so every tool call fails until they are set",
    )
    const imap = vi.mocked(registerCreateDraft).mock.calls[0][0]
    await expect(imap(async () => {})).rejects.toThrow(
      "imap-mcp is not set up: IMAP_HOST and IMAP_PASSWORD are not set",
    )
    expect(ImapFlow).not.toHaveBeenCalled()
  })

  it("takes the --access flag over MCP_ACCESS", async () => {
    mockServer()
    vi.spyOn(console, "error").mockImplementation(() => {})
    process.env.MCP_ACCESS = "no-send"
    process.argv = ["node", "imap-mcp", "--access", "read-only"]
    const { main } = await import("./index.js")
    await main()
    expect(restrictToAccess).toHaveBeenCalledWith(
      expect.anything(),
      "read-only",
    )
    expect(McpServer).toHaveBeenCalledWith(expect.anything(), {
      instructions: buildInstructions("read-only"),
    })
  })

  it("stops with exit code 2 on an unknown level", async () => {
    const server = mockServer()
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {})
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit")
    })
    process.env.MCP_ACCESS = "send-only"
    const { main } = await import("./index.js")
    await expect(main()).rejects.toThrow("exit")
    expect(exit).toHaveBeenCalledWith(2)
    expect(stderr).toHaveBeenCalledTimes(1)
    expect(stderr).toHaveBeenCalledWith(
      'imap-mcp cannot start: MCP_ACCESS (--access): "send-only" is not an access level; use read-only, no-send, everything',
    )
    expect(server.connect).not.toHaveBeenCalled()
  })
})

describe("isEntryPoint", () => {
  let dir: string
  let script: string

  beforeEach(() => {
    // A space in the path is percent-encoded in the module URL.
    dir = mkdtempSync(join(tmpdir(), "imap mcp "))
    mkdirSync(join(dir, "dist"))
    mkdirSync(join(dir, "bin"))
    script = join(dir, "dist", "index.js")
    writeFileSync(script, "")
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it("recognises a direct run from a path with a space", async () => {
    const { isEntryPoint } = await import("./index.js")
    expect(isEntryPoint(script, pathToFileURL(script).href)).toBe(true)
  })

  it("recognises a launch through a symlinked bin, as npx does", async () => {
    const link = join(dir, "bin", "imap-mcp")
    symlinkSync(script, link)
    const { isEntryPoint } = await import("./index.js")
    expect(isEntryPoint(link, pathToFileURL(script).href)).toBe(true)
  })

  it("rejects another script or none", async () => {
    const other = join(dir, "dist", "other.js")
    writeFileSync(other, "")
    const { isEntryPoint } = await import("./index.js")
    expect(isEntryPoint(other, pathToFileURL(script).href)).toBe(false)
    expect(isEntryPoint(undefined, pathToFileURL(script).href)).toBe(false)
    expect(
      isEntryPoint(join(dir, "missing.js"), pathToFileURL(script).href),
    ).toBe(false)
  })
})
