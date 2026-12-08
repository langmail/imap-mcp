import { describe, expect, it } from "vitest"
import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"
import { Client } from "@modelcontextprotocol/client"
import { InMemoryTransport } from "@modelcontextprotocol/client"
import {
  type AccessLevel,
  parseAccess,
  refusalText,
  restrictToAccess,
  TOOL_ACCESS,
} from "./access.js"

describe("parseAccess", () => {
  it("defaults to everything", () => {
    expect(parseAccess([], {})).toEqual({ ok: true, level: "everything" })
  })

  it("reads MCP_ACCESS", () => {
    expect(parseAccess([], { MCP_ACCESS: "no-send" })).toEqual({
      ok: true,
      level: "no-send",
    })
  })

  it("takes the flag over the variable", () => {
    expect(
      parseAccess(["--access=read-only"], { MCP_ACCESS: "everything" }),
    ).toEqual({ ok: true, level: "read-only" })
  })

  it("rejects --access without a value", () => {
    expect(parseAccess(["--access"], { MCP_ACCESS: "read-only" }).ok).toBe(
      false,
    )
  })

  it("rejects an unknown value, naming the setting, flag and values", () => {
    const result = parseAccess(["--access", "all"], {})
    expect(result.ok).toBe(false)
    expect(!result.ok && result.message).toBe(
      'imap-mcp cannot start: MCP_ACCESS (--access): "all" is not an access level; use read-only, no-send, everything',
    )
  })
})

async function connect(level: AccessLevel) {
  const server = new McpServer({ name: "test", version: "0" })
  restrictToAccess(server, level)
  let calls = 0
  server.registerTool(
    "create_draft",
    {
      description: "Creates a draft",
      inputSchema: z.object({ to: z.string() }),
    },
    () => {
      calls++
      return { content: [{ type: "text", text: "saved" }] }
    },
  )
  const client = new Client({ name: "client", version: "0" })
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return { client, calls: () => calls }
}

describe("restrictToAccess", () => {
  it("files create_draft under no-send", () => {
    expect(TOOL_ACCESS.create_draft).toBe("no-send")
  })

  it("files search_emails, get_email and get_thread under read-only", () => {
    expect(TOOL_ACCESS.search_emails).toBe("read-only")
    expect(TOOL_ACCESS.get_email).toBe("read-only")
    expect(TOOL_ACCESS.get_thread).toBe("read-only")
  })

  it.each(["no-send", "everything"] as const)(
    "offers and runs create_draft at %s",
    async (level) => {
      const { client, calls } = await connect(level)
      const { tools } = await client.listTools()
      expect(tools.map((t) => t.name)).toEqual(["create_draft"])
      const result = await client.callTool({
        name: "create_draft",
        arguments: { to: "jane@example.com" },
      })
      expect(result.isError).toBeFalsy()
      expect(calls()).toBe(1)
    },
  )

  it("leaves create_draft out at read-only and refuses a cached call", async () => {
    const { client, calls } = await connect("read-only")
    const { tools } = await client.listTools()
    expect(tools).toEqual([])
    const result = await client.callTool({
      name: "create_draft",
      arguments: { to: "jane@example.com" },
    })
    expect(result).toEqual({
      content: [
        { type: "text", text: refusalText("create_draft", "read-only") },
      ],
      isError: true,
    })
    expect(refusalText("create_draft", "read-only")).toBe(
      "create_draft is not available: the user started this server with Read only access, which lets it read the mailbox but not change or send anything. Nothing was changed or sent. The user can change the access level by restarting the server with the --access option.",
    )
    expect(calls()).toBe(0)
  })

  it("fails to register a tool without a level", () => {
    const server = new McpServer({ name: "test", version: "0" })
    restrictToAccess(server, "everything")
    expect(() =>
      server.registerTool("empty_trash", {}, () => ({ content: [] })),
    ).toThrow("Tool empty_trash has no access level")
  })
})
