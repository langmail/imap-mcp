// The protocol revisions a client can speak to imap-mcp over stdio: the
// server built by createServer, served the way main serves it.

import { afterEach, describe, expect, it } from "vitest"
import { Client } from "@modelcontextprotocol/client"
import {
  InMemoryTransport,
  type JSONRPCMessage,
} from "@modelcontextprotocol/server"
import { serveStdio } from "@modelcontextprotocol/server/stdio"

import { clientFactory } from "./config.js"
import { createServer } from "./index.js"
import { sharedConnection } from "./tools/imap.js"
import type { AccessLevel } from "./access.js"
import type { Smtp } from "./tools/send-draft.js"

// No IMAP settings, so every tool call fails in-band without a network.
const imap = sharedConnection(clientFactory({}))

let close: (() => Promise<void>) | undefined

afterEach(async () => {
  await close?.()
  close = undefined
})

function serve(level: AccessLevel = "everything", smtp?: Smtp) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const handle = serveStdio(() => createServer(level, imap, smtp), {
    transport: serverSide,
  })
  close = () => handle.close()
  return clientSide
}

/** Sends raw JSON-RPC requests, as a client of any revision would. */
async function rawSession(transport: InMemoryTransport) {
  const replies = new Map<number, JSONRPCMessage>()
  const waiting = new Map<number, (message: JSONRPCMessage) => void>()
  transport.onmessage = (message) => {
    if (!("id" in message) || typeof message.id !== "number") return
    const resolve = waiting.get(message.id)
    if (resolve) resolve(message)
    else replies.set(message.id, message)
  }
  await transport.start()
  let next = 1
  return {
    request(method: string, params: Record<string, unknown> = {}) {
      const id = next++
      const reply = new Promise<JSONRPCMessage>((resolve) =>
        waiting.set(id, resolve),
      )
      void transport.send({ jsonrpc: "2.0", id, method, params })
      return reply as Promise<{ result?: Record<string, unknown> }>
    },
    notify(method: string) {
      return transport.send({ jsonrpc: "2.0", method })
    },
  }
}

const ALL_TOOLS = [
  "archive_emails",
  "create_draft",
  "delete_draft",
  "download_attachment",
  "download_email",
  "get_draft",
  "get_email",
  "get_thread",
  "list_drafts",
  "mark_emails",
  "move_emails",
  "preview_email",
  "search_emails",
  "trash_emails",
  "unsubscribe_from_list",
  "update_draft",
  "upload_attachments",
]

describe("protocol revision 2026-07-28", () => {
  it("is among the versions server/discover offers", async () => {
    const session = await rawSession(serve())
    const reply = await session.request("server/discover", {
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { name: "client", version: "0" },
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    })
    expect(reply.result?.supportedVersions).toContain("2026-07-28")
  })

  it("lists every tool and calls one", async () => {
    const client = new Client(
      { name: "client", version: "0" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    )
    await client.connect(serve())
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28")
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual(ALL_TOOLS)
    const result = await client.callTool({
      name: "create_draft",
      arguments: { to: ["jane@example.com"], subject: "Hi", text: "Hello" },
    })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain("imap-mcp is not set up")
  })

  it("still hides and refuses tools outside the access level", async () => {
    const client = new Client(
      { name: "client", version: "0" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    )
    await client.connect(serve("read-only"))
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([
      "download_attachment",
      "download_email",
      "get_draft",
      "get_email",
      "get_thread",
      "list_drafts",
      "preview_email",
      "search_emails",
    ])
    const result = await client.callTool({
      name: "trash_emails",
      arguments: { ids: ["1"] },
    })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain(
      "trash_emails is not available",
    )
  })
})

describe.each(["2025-11-25", "2025-06-18"])("protocol revision %s", (rev) => {
  it("initializes on it, lists every tool and calls one", async () => {
    const session = await rawSession(serve())
    const init = await session.request("initialize", {
      protocolVersion: rev,
      capabilities: {},
      clientInfo: { name: "client", version: "0" },
    })
    expect(init.result?.protocolVersion).toBe(rev)
    await session.notify("notifications/initialized")
    const list = await session.request("tools/list")
    const tools = list.result?.tools as { name: string }[]
    expect(tools.map((t) => t.name).sort()).toEqual(ALL_TOOLS)
    const call = await session.request("tools/call", {
      name: "create_draft",
      arguments: { to: ["jane@example.com"], subject: "Hi", text: "Hello" },
    })
    expect(call.result?.isError).toBe(true)
    expect(JSON.stringify(call.result?.content)).toContain(
      "imap-mcp is not set up",
    )
  })

  it("still hides and refuses tools outside the access level", async () => {
    const session = await rawSession(serve("read-only"))
    await session.request("initialize", {
      protocolVersion: rev,
      capabilities: {},
      clientInfo: { name: "client", version: "0" },
    })
    await session.notify("notifications/initialized")
    const list = await session.request("tools/list")
    const tools = list.result?.tools as { name: string }[]
    expect(tools.map((t) => t.name).sort()).toEqual([
      "download_attachment",
      "download_email",
      "get_draft",
      "get_email",
      "get_thread",
      "list_drafts",
      "preview_email",
      "search_emails",
    ])
    const call = await session.request("tools/call", {
      name: "trash_emails",
      arguments: { ids: ["1"] },
    })
    expect(call.result?.isError).toBe(true)
    expect(JSON.stringify(call.result?.content)).toContain(
      "trash_emails is not available",
    )
  })
})

const SENDING = ["forward_message", "reply_to_message", "send_draft"]

describe("send_draft, reply_to_message and forward_message", () => {
  const smtp = {
    verify: async () => true,
    sendMail: async () => ({ rejected: [] }),
  }

  async function listed(level: AccessLevel, withSmtp: boolean) {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const handle = serveStdio(
      () => createServer(level, imap, withSmtp ? smtp : undefined),
      { transport: serverSide },
    )
    close = () => handle.close()
    const client = new Client({ name: "client", version: "0" })
    await client.connect(clientSide)
    const { tools } = await client.listTools()
    const naming = tools
      .filter((t) => !SENDING.includes(t.name))
      .filter((t) => t.description?.includes("send_draft"))
      .map((t) => t.name)
      .sort()
    return { client, names: tools.map((t) => t.name).sort(), naming }
  }

  it("are offered with an SMTP server at the everything level", async () => {
    const { client, names, naming } = await listed("everything", true)
    expect(names).toEqual([...ALL_TOOLS, ...SENDING].sort())
    expect(naming).toEqual(["create_draft", "get_draft", "list_drafts"])
    for (const tool of SENDING) {
      expect(client.getInstructions()).toContain(tool)
    }
  })

  it("are not offered without an SMTP server", async () => {
    const { client, names, naming } = await listed("everything", false)
    expect(names).toEqual(ALL_TOOLS)
    expect(naming).toEqual([])
    for (const tool of SENDING) {
      expect(client.getInstructions()).not.toContain(tool)
    }
  })

  it.each([
    ["send_draft", { draftId: "d1" }],
    ["reply_to_message", { messageId: "e.1", text: "Yes." }],
    ["forward_message", { messageId: "e.1", to: ["omar@example.org"] }],
  ])("hide and refuse %s under no-send", async (tool, args) => {
    const { client, names, naming } = await listed("no-send", true)
    expect(names).not.toContain(tool)
    expect(naming).toEqual([])
    expect(names).toContain("create_draft")
    const result = await client.callTool({ name: tool, arguments: args })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain(`${tool} is not available`)
  })
})

describe("what a client reads about the tools", () => {
  // A stand-in SMTP transport, so the sending tools are listed too.
  const smtp: Smtp = {
    verify: () => Promise.resolve(),
    sendMail: () => Promise.resolve({}),
  }

  async function listed() {
    const client = new Client({ name: "client", version: "0" })
    await client.connect(serve("everything", smtp))
    const { tools } = await client.listTools()
    return { client, tools }
  }

  it("marks the tools safe to retry as idempotent, and only those writes", async () => {
    const { tools } = await listed()
    const idempotentWrites = tools
      .filter(
        (t) => !t.annotations?.readOnlyHint && t.annotations?.idempotentHint,
      )
      .map((t) => t.name)
      .sort()
    expect(idempotentWrites).toEqual([
      "archive_emails",
      "delete_draft",
      "mark_emails",
      "move_emails",
      "trash_emails",
    ])
  })

  it("names no other product in the instructions, descriptions or arguments", async () => {
    const { client, tools } = await listed()
    expect(tools.map((t) => t.name)).toContain("send_draft")
    expect(JSON.stringify(tools)).not.toMatch(/langmail/i)
    expect(client.getInstructions() ?? "").not.toMatch(/langmail/i)
  })
})
