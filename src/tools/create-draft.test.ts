import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"
import { registerCreateDraft } from "./create-draft.js"
import { fakeClient, type FakeFolder } from "./fake-imap.js"

type Handler = (args: {
  to: string
  subject: string
  body: string
  from?: string
}) => Promise<{ content: { type: string; text: string }[] }>

function setup(folders: FakeFolder[]) {
  const fake = fakeClient(folders)
  let handler: Handler | undefined
  const server = {
    registerTool: vi.fn((...args: unknown[]) => {
      handler = args[args.length - 1] as Handler
    }),
  }
  registerCreateDraft(fake.imap, server as unknown as McpServer)
  const run = () =>
    handler!({ to: "jane@example.com", subject: "Hi", body: "Hello" })
  return { ...fake, server, run }
}

const DRAFT_ID =
  /\ndraftId: ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/

describe("create_draft", () => {
  test("registers the tool as create_draft", () => {
    const { server } = setup([])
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
    const drafts: FakeFolder = {
      path: "[Gmail]/Entwürfe",
      flags: ["\\HasNoChildren", "\\Drafts"],
      messages: [],
    }
    const plain: FakeFolder = { path: "Drafts", messages: [] }
    const { run } = setup([
      { path: "INBOX", flags: ["\\HasNoChildren"], messages: [] },
      { path: "[Gmail]", flags: ["\\Noselect"], messages: [] },
      drafts,
      plain,
    ])

    const result = await run()

    expect(result.content[0].text).toMatch(
      /^Draft created successfully for jane@example.com\ndraftId: /,
    )
    expect(plain.messages).toEqual([])
    expect(drafts.messages).toHaveLength(1)
    expect(drafts.messages[0].source).toBe(
      "From: \r\nTo: jane@example.com\r\nSubject: Hi\r\n\r\nHello",
    )
  })

  test("returns a draftId that a keyword search of Drafts finds the draft by", async () => {
    const drafts: FakeFolder = {
      path: "Drafts",
      flags: ["\\Drafts"],
      messages: [],
    }
    const { client, run } = setup([drafts])

    const first = (await run()).content[0].text
    const second = (await run()).content[0].text

    const id = DRAFT_ID.exec(first)?.[1]
    expect(id).toBeDefined()
    expect(DRAFT_ID.exec(second)?.[1]).not.toBe(id)
    expect(drafts.messages[0].flags).toEqual(["\\Draft", `$draftid:${id}`])
    await client.mailboxOpen("Drafts")
    expect(await client.search({ keyword: `$draftid:${id}` })).toEqual([
      drafts.messages[0].uid,
    ])
  })

  test("two calls log in once, on the one shared connection", async () => {
    const { client, createClient, run } = setup([
      { path: "Drafts", flags: ["\\Drafts"], messages: [] },
    ])

    await run()
    await run()

    expect(createClient).toHaveBeenCalledOnce()
    expect(client.connect).toHaveBeenCalledOnce()
    expect(client.logout).not.toHaveBeenCalled()
  })

  test("falls back to INBOX.Drafts or Drafts when no folder is marked \\Drafts", async () => {
    const drafts: FakeFolder = { path: "Drafts", messages: [] }
    const { client, run } = setup([{ path: "INBOX", messages: [] }, drafts])

    await run()

    expect(client.mailboxOpen.mock.calls.map((c) => c[0])).toEqual([
      "INBOX.Drafts",
      "Drafts",
    ])
    expect(drafts.messages).toHaveLength(1)
  })

  test("fails when no drafts folder can be opened", async () => {
    const { client, run } = setup([{ path: "INBOX", messages: [] }])

    await expect(run()).rejects.toThrow("Failed to open drafts folder")
    expect(client.append).not.toHaveBeenCalled()
  })

  test("reports a connection or login failure as a tool error", async () => {
    // imapflow's shape for a server's NO: a generic message, the reason apart
    const connectError = Object.assign(new Error("Command failed"), {
      responseText: "[AUTHENTICATIONFAILED] Invalid credentials",
    })
    const { client, run } = setup([])
    client.connect.mockRejectedValueOnce(connectError)

    await expect(run()).rejects.toThrow(
      "IMAP connection error: [AUTHENTICATIONFAILED] Invalid credentials",
    )
    expect(client.on).toHaveBeenCalledWith("error", expect.any(Function))
    expect(client.list).not.toHaveBeenCalled()
  })
})
