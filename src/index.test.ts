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
import { McpServer } from "@modelcontextprotocol/server"
import { serveStdio } from "@modelcontextprotocol/server/stdio"
import { ImapFlow } from "imapflow"
import { restrictToAccess } from "./access.js"

// Mock the dependencies
vi.mock("@modelcontextprotocol/server")
vi.mock("@modelcontextprotocol/server/stdio")
vi.mock("imapflow")
vi.mock("./tools/create-draft.js", () => ({
  registerCreateDraft: vi.fn(),
}))
vi.mock("./tools/list-drafts.js", () => ({
  registerListDrafts: vi.fn(),
}))
vi.mock("./tools/get-draft.js", () => ({
  registerGetDraft: vi.fn(),
}))
vi.mock("./tools/update-draft.js", () => ({
  registerUpdateDraft: vi.fn(),
}))
vi.mock("./tools/delete-draft.js", () => ({
  registerDeleteDraft: vi.fn(),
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
vi.mock("./tools/send-draft.js", () => ({
  registerSendDraft: vi.fn(),
}))
vi.mock("./tools/reply-to-message.js", () => ({
  registerReplyToMessage: vi.fn(),
}))
vi.mock("./tools/forward-message.js", () => ({
  registerForwardMessage: vi.fn(),
}))
vi.mock("./access.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./access.js")>()),
  restrictToAccess: vi.fn(),
}))

vi.mock("./pqc.js", () => ({
  pqcWarning: vi.fn(),
}))

const links = { close: vi.fn() }
vi.mock("./links.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./links.js")>()),
  startLinks: vi.fn(() => links),
}))

import { registerCreateDraft } from "./tools/create-draft.js"
import { registerListDrafts } from "./tools/list-drafts.js"
import { registerGetDraft } from "./tools/get-draft.js"
import { registerDeleteDraft } from "./tools/delete-draft.js"
import { registerUpdateDraft } from "./tools/update-draft.js"
import { registerSearchEmails } from "./tools/search-emails.js"
import { registerGetEmail } from "./tools/get-email.js"
import { registerGetThread } from "./tools/get-thread.js"
import { registerMarkEmails } from "./tools/mark-emails.js"
import { registerArchiveEmails } from "./tools/archive-emails.js"
import { registerMoveEmails } from "./tools/move-emails.js"
import { registerTrashEmails } from "./tools/trash-emails.js"
import { registerUnsubscribeFromList } from "./tools/unsubscribe-from-list.js"
import { registerSendDraft } from "./tools/send-draft.js"
import { registerReplyToMessage } from "./tools/reply-to-message.js"
import { registerForwardMessage } from "./tools/forward-message.js"
import { buildInstructions } from "./instructions.js"
import { pqcWarning } from "./pqc.js"
import { startLinks } from "./links.js"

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
    delete process.env.SMTP_HOST
  })

  afterEach(() => {
    process.stdin.removeAllListeners("end")
    process.argv = argv
    delete process.env.MCP_ACCESS
    delete process.env.IMAP_TLS_REJECT_UNAUTHORIZED
    vi.restoreAllMocks()
  })

  // Builds the server the way serveStdio does once a client opens the
  // connection.
  const buildServer = () =>
    vi.mocked(serveStdio).mock.calls[0][0]({ era: "modern" })

  it("serves the mcp server on stdio", async () => {
    const { main } = await import("./index.js")
    main()

    // Verify serveStdio got a factory and nothing is built before a client
    // opens the connection
    expect(serveStdio).toHaveBeenCalledTimes(1)
    expect(McpServer).not.toHaveBeenCalled()

    // Verify the factory builds the MCP server with the correct config
    expect(await buildServer()).toBe(vi.mocked(McpServer).mock.instances[0])
    expect(McpServer).toHaveBeenCalledWith(
      { name: "imap-mcp", version: "0.1.0" },
      { instructions: buildInstructions("everything") },
    )

    // Every tool is registered with the same shared connection
    const imap = vi.mocked(registerCreateDraft).mock.calls[0][0]
    expect(vi.mocked(registerListDrafts).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerGetDraft).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerUpdateDraft).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerDeleteDraft).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerSearchEmails).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerGetEmail).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerGetThread).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerMarkEmails).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerArchiveEmails).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerMoveEmails).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerTrashEmails).mock.calls[0][0]).toBe(imap)
    expect(vi.mocked(registerUnsubscribeFromList).mock.calls[0][0]).toBe(imap)

    // A second server, as after a discarded server/discover probe, shares it
    await vi.mocked(serveStdio).mock.calls[0][0]({ era: "legacy" })
    expect(vi.mocked(registerCreateDraft).mock.calls[1][0]).toBe(imap)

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
  })

  it("offers send_draft, reply_to_message and forward_message only with SMTP_HOST set", async () => {
    const { main } = await import("./index.js")
    main()
    await buildServer()
    expect(registerSendDraft).not.toHaveBeenCalled()
    expect(registerReplyToMessage).not.toHaveBeenCalled()
    expect(registerForwardMessage).not.toHaveBeenCalled()
    for (const register of [
      registerCreateDraft,
      registerListDrafts,
      registerGetDraft,
    ]) {
      expect(vi.mocked(register).mock.calls[0][2]).toBe(false)
    }

    vi.clearAllMocks()
    process.env.SMTP_HOST = "smtp.example.com"
    main()
    await buildServer()
    expect(registerSendDraft).toHaveBeenCalledOnce()
    expect(registerReplyToMessage).toHaveBeenCalledOnce()
    expect(registerForwardMessage).toHaveBeenCalledOnce()
    for (const register of [
      registerCreateDraft,
      registerListDrafts,
      registerGetDraft,
    ]) {
      expect(vi.mocked(register).mock.calls[0][2]).toBe(true)
    }
    expect(McpServer).toHaveBeenCalledWith(expect.anything(), {
      instructions: buildInstructions("everything", true),
    })
  })

  it("accepts an untrusted certificate only when told to", async () => {
    process.env.IMAP_TLS_REJECT_UNAUTHORIZED = "false"
    const { main } = await import("./index.js")
    main()
    await buildServer()
    const imap = vi.mocked(registerCreateDraft).mock.calls[0][0]
    await imap(async () => {})
    expect(ImapFlow).toHaveBeenCalledWith(
      expect.objectContaining({ tls: { rejectUnauthorized: false } }),
    )
  })

  it("logs out of the shared connection once stdin ends", async () => {
    const { main } = await import("./index.js")
    main()
    await buildServer()
    const imap = vi.mocked(registerCreateDraft).mock.calls[0][0]
    await imap(async () => {})
    const client = vi.mocked(ImapFlow).mock.instances[0]
    vi.mocked(client.logout).mockResolvedValue(undefined)

    process.stdin.emit("end")
    await vi.waitFor(() => expect(client.logout).toHaveBeenCalledOnce())
  })

  it("defaults to everything and logs the level on stderr", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {})
    const { main } = await import("./index.js")
    main()
    await buildServer()
    expect(restrictToAccess).toHaveBeenCalledWith(
      expect.anything(),
      "everything",
    )
    expect(stderr).toHaveBeenCalledWith(
      "imap-mcp started with access level everything",
    )
  })

  it("logs nothing else when the runtime offers post-quantum key exchange", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {})
    const { main } = await import("./index.js")
    main()
    expect(stderr).toHaveBeenCalledTimes(1)
  })

  it("starts and warns on stderr when the runtime lacks post-quantum key exchange", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.mocked(pqcWarning).mockReturnValueOnce("no ML-KEM here")
    const { main } = await import("./index.js")
    main()
    expect(serveStdio).toHaveBeenCalled()
    expect(stderr).toHaveBeenCalledWith("no ML-KEM here")
  })

  it("starts without a mailbox, naming the missing settings on stderr", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {})
    delete process.env.IMAP_HOST
    process.env.IMAP_PASSWORD = " "
    const { main } = await import("./index.js")
    main()
    expect(serveStdio).toHaveBeenCalled()
    await buildServer()
    expect(stderr).toHaveBeenCalledWith(
      "imap-mcp started with access level everything; IMAP_HOST and IMAP_PASSWORD are not set, so every tool call fails until they are set",
    )
    const imap = vi.mocked(registerCreateDraft).mock.calls[0][0]
    await expect(imap(async () => {})).rejects.toThrow(
      "imap-mcp is not set up: IMAP_HOST and IMAP_PASSWORD are not set",
    )
    expect(ImapFlow).not.toHaveBeenCalled()
  })

  it("starts the link listener with an account and closes it with stdin", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    process.env.MCP_PORT = "8123"
    const { main } = await import("./index.js")
    main()
    delete process.env.MCP_PORT
    expect(startLinks).toHaveBeenCalledWith(
      expect.anything(),
      { host: "127.0.0.1", port: 8123 },
      expect.any(Function),
    )
    await buildServer()
    expect(vi.mocked(registerCreateDraft).mock.calls[0][3]).toBe(links)
    process.stdin.emit("end")
    expect(links.close).toHaveBeenCalledOnce()
  })

  it("starts no link listener without an account", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    delete process.env.IMAP_HOST
    const { main } = await import("./index.js")
    main()
    expect(startLinks).not.toHaveBeenCalled()
  })

  it("stops with exit code 2 on an invalid MCP_PORT", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit")
    })
    process.env.MCP_PORT = "eighty"
    const { main } = await import("./index.js")
    expect(() => main()).toThrow("exit")
    delete process.env.MCP_PORT
    expect(stderr).toHaveBeenCalledWith(
      'imap-mcp cannot start: MCP_PORT: "eighty" is not a port number from 0 to 65535',
    )
  })

  it("takes the --access flag over MCP_ACCESS", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    process.env.MCP_ACCESS = "no-send"
    process.argv = ["node", "imap-mcp", "--access", "read-only"]
    const { main } = await import("./index.js")
    main()
    await buildServer()
    expect(restrictToAccess).toHaveBeenCalledWith(
      expect.anything(),
      "read-only",
    )
    expect(McpServer).toHaveBeenCalledWith(expect.anything(), {
      instructions: buildInstructions("read-only"),
    })
  })

  it("stops with exit code 2 on an unknown level", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {})
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit")
    })
    process.env.MCP_ACCESS = "send-only"
    const { main } = await import("./index.js")
    expect(() => main()).toThrow("exit")
    expect(exit).toHaveBeenCalledWith(2)
    expect(stderr).toHaveBeenCalledTimes(1)
    expect(stderr).toHaveBeenCalledWith(
      'imap-mcp cannot start: MCP_ACCESS (--access): "send-only" is not an access level; use read-only, no-send, everything',
    )
    expect(serveStdio).not.toHaveBeenCalled()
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
