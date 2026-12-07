import { describe, expect, test, vi } from "vitest"
import type { ImapFlow, ListResponse } from "imapflow"
import type { McpServer } from "@modelcontextprotocol/server"
import { registerCreateDraft } from "./create-draft.js"

type Handler = (args: {
  to: string
  subject: string
  body: string
  from?: string
}) => Promise<{ content: { type: string; text: string }[] }>

function folder(path: string, flags: string[]): ListResponse {
  const segments = path.split("/")
  return {
    path,
    pathAsListed: path,
    name: segments[segments.length - 1],
    delimiter: "/",
    parent: segments.slice(0, -1),
    parentPath: segments.slice(0, -1).join("/"),
    flags: new Set(flags),
    listed: true,
    subscribed: true,
  }
}

function setup(
  folders: ListResponse[],
  existing: string[],
  { connectError }: { connectError?: Error } = {},
) {
  let openedBox: string | undefined
  const client = {
    on: vi.fn(),
    connect: vi.fn(async () => {
      if (connectError) throw connectError
    }),
    list: vi.fn(async () => folders),
    mailboxOpen: vi.fn(async (path: string) => {
      if (!existing.includes(path)) {
        throw new Error(`Mailbox doesn't exist: ${path}`)
      }
      openedBox = path
      return { path }
    }),
    append: vi.fn(async () => ({ destination: openedBox })),
    logout: vi.fn(async () => {}),
    close: vi.fn(),
  }
  let handler: Handler | undefined
  const server = {
    registerTool: vi.fn((...args: unknown[]) => {
      handler = args[args.length - 1] as Handler
    }),
  }
  registerCreateDraft(
    () => client as unknown as ImapFlow,
    server as unknown as McpServer,
  )
  const run = () =>
    handler!({ to: "jane@example.com", subject: "Hi", body: "Hello" })
  return { client, server, run, openedBox: () => openedBox }
}

describe("create_draft", () => {
  test("registers the tool as create_draft", () => {
    const { server } = setup([folder("Drafts", ["\\Drafts"])], ["Drafts"])
    expect(server.registerTool).toHaveBeenCalledWith(
      "create_draft",
      {
        description: expect.any(String),
        inputSchema: expect.any(Object),
      },
      expect.any(Function),
    )
  })

  test("saves to the folder marked \\Drafts, whatever its name and nesting", async () => {
    const { client, run, openedBox } = setup(
      [
        folder("INBOX", ["\\HasNoChildren"]),
        folder("[Gmail]", ["\\Noselect", "\\HasChildren"]),
        folder("[Gmail]/All Mail", ["\\All"]),
        folder("[Gmail]/Entwürfe", ["\\HasNoChildren", "\\Drafts"]),
        folder("Drafts", []),
      ],
      ["[Gmail]/Entwürfe", "Drafts"],
    )

    const result = await run()

    expect(openedBox()).toBe("[Gmail]/Entwürfe")
    expect(client.append).toHaveBeenCalledExactlyOnceWith(
      "[Gmail]/Entwürfe",
      "From: \r\nTo: jane@example.com\r\nSubject: Hi\r\n\r\nHello",
      ["\\Draft"],
    )
    expect(result.content[0].text).toBe(
      "Draft created successfully for jane@example.com",
    )
    expect(client.logout).toHaveBeenCalledOnce()
  })

  test("falls back to INBOX.Drafts or Drafts when no folder is marked \\Drafts", async () => {
    const { client, run, openedBox } = setup(
      [folder("INBOX", []), folder("Drafts", [])],
      ["Drafts"],
    )

    await run()

    expect(client.mailboxOpen.mock.calls.map((c) => c[0])).toEqual([
      "INBOX.Drafts",
      "Drafts",
    ])
    expect(openedBox()).toBe("Drafts")
    expect(client.append).toHaveBeenCalledOnce()
  })

  test("fails when no drafts folder can be opened", async () => {
    const { client, run } = setup([folder("INBOX", [])], [])

    await expect(run()).rejects.toThrow("Failed to open drafts folder")
    expect(client.append).not.toHaveBeenCalled()
    expect(client.logout).toHaveBeenCalledOnce()
  })

  test("reports a connection or login failure as a tool error", async () => {
    // imapflow's shape for a server's NO: a generic message, the reason apart
    const connectError = Object.assign(new Error("Command failed"), {
      responseText: "[AUTHENTICATIONFAILED] Invalid credentials",
    })
    const { client, run } = setup([], [], { connectError })

    await expect(run()).rejects.toThrow(
      "IMAP connection error: [AUTHENTICATIONFAILED] Invalid credentials",
    )
    expect(client.on).toHaveBeenCalledWith("error", expect.any(Function))
    expect(client.list).not.toHaveBeenCalled()
  })
})
