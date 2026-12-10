import { describe, expect, it, vi } from "vitest"
import { McpServer } from "@modelcontextprotocol/server"
import { Client } from "@modelcontextprotocol/client"
import { InMemoryTransport } from "@modelcontextprotocol/client"
import { ImapFlow } from "imapflow"

import { type AccessLevel, refusalText, restrictToAccess } from "./access.js"
import {
  clientFactory,
  missingSettings,
  setupErrorText,
  smtpOptions,
  startLine,
} from "./config.js"
import { registerCreateDraft } from "./tools/create-draft.js"
import { registerSearchEmails } from "./tools/search-emails.js"
import { sharedConnection } from "./tools/imap.js"

vi.mock("imapflow")

const configured = {
  IMAP_HOST: "imap.example.com",
  IMAP_USERNAME: "jane@example.com",
  IMAP_PASSWORD: "secret",
}

describe("missingSettings", () => {
  it("finds none when all are set", () => {
    expect(missingSettings(configured)).toEqual([])
  })

  it("finds one", () => {
    expect(
      missingSettings({ ...configured, IMAP_PASSWORD: undefined }),
    ).toEqual(["IMAP_PASSWORD"])
  })

  it("finds all when nothing is set", () => {
    expect(missingSettings({})).toEqual([
      "IMAP_HOST",
      "IMAP_USERNAME",
      "IMAP_PASSWORD",
    ])
  })

  it("counts empty and whitespace as unset", () => {
    expect(
      missingSettings({ ...configured, IMAP_HOST: "  ", IMAP_USERNAME: "" }),
    ).toEqual(["IMAP_HOST", "IMAP_USERNAME"])
  })
})

describe("setupErrorText", () => {
  it("names one missing setting", () => {
    expect(setupErrorText(["IMAP_PASSWORD"])).toBe(
      "imap-mcp is not set up: IMAP_PASSWORD is not set, so it cannot reach the mailbox. Nothing was read or changed. Set it in this server's environment in the MCP client's config, or in a .env file, then restart the server. IMAP_PORT (default 993) and IMAP_USE_SSL are optional.",
    )
  })

  it("names several missing settings", () => {
    expect(
      setupErrorText(["IMAP_HOST", "IMAP_USERNAME", "IMAP_PASSWORD"]),
    ).toBe(
      "imap-mcp is not set up: IMAP_HOST, IMAP_USERNAME and IMAP_PASSWORD are not set, so it cannot reach the mailbox. Nothing was read or changed. Set them in this server's environment in the MCP client's config, or in a .env file, then restart the server. IMAP_PORT (default 993) and IMAP_USE_SSL are optional.",
    )
  })
})

describe("clientFactory", () => {
  const tlsOptions = (env: Record<string, string>) => {
    vi.mocked(ImapFlow).mockClear()
    clientFactory({ ...configured, ...env })()
    const { port, secure, doSTARTTLS } = vi.mocked(ImapFlow).mock.calls[0][0]!
    return { port, secure, doSTARTTLS }
  }

  it("uses TLS on port 993 when IMAP_USE_SSL is unset", () => {
    expect(tlsOptions({})).toEqual({
      port: 993,
      secure: true,
      doSTARTTLS: false,
    })
    expect(tlsOptions({ IMAP_PORT: "993" })).toEqual({
      port: 993,
      secure: true,
      doSTARTTLS: false,
    })
  })

  it("requires STARTTLS on any other port when IMAP_USE_SSL is unset", () => {
    expect(tlsOptions({ IMAP_PORT: "143" })).toEqual({
      port: 143,
      secure: false,
      doSTARTTLS: true,
    })
  })

  it("forces TLS on any port when IMAP_USE_SSL is true", () => {
    expect(tlsOptions({ IMAP_PORT: "143", IMAP_USE_SSL: "true" })).toEqual({
      port: 143,
      secure: true,
      doSTARTTLS: false,
    })
  })

  it("connects in clear text without STARTTLS when IMAP_USE_SSL is false", () => {
    expect(tlsOptions({ IMAP_PORT: "143", IMAP_USE_SSL: "false" })).toEqual({
      port: 143,
      secure: false,
      doSTARTTLS: false,
    })
    expect(tlsOptions({ IMAP_USE_SSL: "false" })).toEqual({
      port: 993,
      secure: false,
      doSTARTTLS: false,
    })
  })
})

describe("startLine", () => {
  it("names only the level when everything is set", () => {
    expect(startLine("everything", [])).toBe(
      "imap-mcp started with access level everything",
    )
  })

  it("names the missing settings", () => {
    expect(startLine("read-only", ["IMAP_HOST", "IMAP_PASSWORD"])).toBe(
      "imap-mcp started with access level read-only; IMAP_HOST and IMAP_PASSWORD are not set, so every tool call fails until they are set",
    )
  })
})

async function connect(level: AccessLevel, env: Record<string, string>) {
  const server = new McpServer({ name: "test", version: "0" })
  restrictToAccess(server, level)
  const imap = sharedConnection(clientFactory(env))
  registerSearchEmails(imap, server)
  registerCreateDraft(imap, server)
  const client = new Client({ name: "client", version: "0" })
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return client
}

describe("a tool call with nothing configured", () => {
  it("lists the tools, then returns the setup error without connecting", async () => {
    vi.mocked(ImapFlow).mockClear()
    const client = await connect("everything", {})
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name)).toEqual(["search_emails", "create_draft"])
    const result = await client.callTool({
      name: "search_emails",
      arguments: { read: false },
    })
    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: setupErrorText(["IMAP_HOST", "IMAP_USERNAME", "IMAP_PASSWORD"]),
        },
      ],
      isError: true,
    })
    expect(ImapFlow).not.toHaveBeenCalled()
  })

  it("still refuses a tool the access level leaves out", async () => {
    const client = await connect("read-only", {})
    const result = await client.callTool({
      name: "create_draft",
      arguments: { to: "jane@example.com", subject: "Hi", body: "Hello" },
    })
    expect(result).toEqual({
      content: [
        { type: "text", text: refusalText("create_draft", "read-only") },
      ],
      isError: true,
    })
  })
})

describe("smtpOptions", () => {
  it("is undefined without SMTP_HOST", () => {
    expect(smtpOptions(configured)).toBeUndefined()
    expect(smtpOptions({ ...configured, SMTP_HOST: " " })).toBeUndefined()
  })

  it("defaults to TLS on port 465 with the IMAP login", () => {
    expect(
      smtpOptions({ ...configured, SMTP_HOST: "smtp.example.com" }),
    ).toEqual({
      host: "smtp.example.com",
      port: 465,
      secure: true,
      requireTLS: false,
      auth: { user: "jane@example.com", pass: "secret" },
      logger: false,
    })
  })

  it("uses STARTTLS when SMTP_USE_SSL is false, and a login of its own", () => {
    expect(
      smtpOptions({
        ...configured,
        SMTP_HOST: "smtp.example.com",
        SMTP_PORT: "587",
        SMTP_USE_SSL: "false",
        SMTP_USERNAME: "jane.smtp@example.com",
        SMTP_PASSWORD: "other",
      }),
    ).toMatchObject({
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: "jane.smtp@example.com", pass: "other" },
    })
  })
})
