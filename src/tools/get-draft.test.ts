import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"

import { createDraft } from "./create-draft.js"
import { fakeClient, type FakeFolder } from "./fake-imap.js"
import { getDraft, registerGetDraft } from "./get-draft.js"
import { attachmentBlobId, encodeMessageId, READ_ONLY } from "./imap.js"

const APP_DRAFT = [
  "From: dana@example.com",
  "To: nadia@example.org",
  "Cc: Carl <carl@example.org>",
  "Subject: Lunch",
  "Content-Type: text/plain",
  "",
  "x".repeat(600),
].join("\r\n")

const folders = (): FakeFolder[] => [
  { path: "INBOX", messages: [] },
  {
    path: "Drafts",
    flags: ["\\Drafts"],
    uidValidity: 7,
    messages: [
      {
        uid: 5,
        date: "2026-10-07T12:00:00Z",
        subject: "Lunch",
        from: "dana@example.com",
        flags: ["\\Draft"],
        source: APP_DRAFT,
      },
    ],
  },
]

const appId = (uidValidity = "7") =>
  encodeMessageId({ kind: "uid", path: "Drafts", uidValidity, uid: 5 })

describe("get_draft", () => {
  test("registers as a read-only tool named get_draft", () => {
    const server = { registerTool: vi.fn() }
    registerGetDraft(fakeClient([]).imap, server as unknown as McpServer)
    expect(server.registerTool).toHaveBeenCalledWith(
      "get_draft",
      expect.objectContaining({ annotations: READ_ONLY }),
      expect.any(Function),
    )
  })

  test("reads back what create_draft staged by the draftId it returned", async () => {
    const { client, imap } = fakeClient(folders())
    const staged = await createDraft(imap, {
      from: "Dana <dana@example.com>",
      to: ["nadia@example.org"],
      cc: ["carl@example.org"],
      bcc: ["archive@example.org"],
      subject: "Plans",
      text: "See you Friday",
      attachments: [
        {
          filename: "notes.txt",
          content: Buffer.from("hello").toString("base64"),
        },
      ],
    })
    const draftId = /draftId: (.*)/.exec(staged.content[0].text)![1]
    client.commands.length = 0
    client.mailboxOpen.mockClear()

    const out = (await getDraft(imap, draftId)).content[0].text
    expect(out).toBe(
      [
        "Draft (not sent):",
        `draftId: ${draftId}`,
        "from: Dana <dana@example.com>",
        "to: nadia@example.org",
        "cc: carl@example.org",
        "bcc: archive@example.org",
        "subject: Plans",
        "body (text): See you Friday",
        "attachments (1):",
        `  1. notes.txt — text/plain — 5 B — blobId: ${attachmentBlobId(
          encodeMessageId({
            kind: "uid",
            path: "Drafts",
            uidValidity: "7",
            uid: 6,
          }),
          "2",
        )}`,
      ].join("\n"),
    )
    expect(
      client.mailboxOpen.mock.calls.every((c) => c[1]?.readOnly === true),
    ).toBe(true)
    expect(client.commands).toEqual([])
  })

  test("reads a mail app's draft by the id list_drafts gave it, body cut at 500 characters", async () => {
    const { imap } = fakeClient(folders())
    const out = (await getDraft(imap, appId())).content[0].text
    expect(out).toContain(`draftId: ${appId()}`)
    expect(out).toContain("cc: Carl <carl@example.org>")
    expect(out).toContain(`body (text): ${"x".repeat(500)}…`)
  })

  test("a blank text part next to HTML is previewed from the HTML", async () => {
    const source = [
      "From: dana@example.com",
      "To: nadia@example.org",
      "Subject: Blank",
      'Content-Type: multipart/alternative; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain",
      "",
      " ",
      "--b",
      "Content-Type: text/html",
      "",
      "<style>p { color: red }</style><p>Hello&nbsp;there</p>",
      "--b--",
      "",
    ].join("\r\n")
    const drafts = folders()
    drafts[1].messages = [
      {
        uid: 5,
        date: "2026-10-07T12:00:00Z",
        subject: "Blank",
        from: "dana@example.com",
        source,
        bodyStructure: {
          type: "multipart/alternative",
          childNodes: [
            { type: "text/plain", part: "1" },
            { type: "text/html", part: "2" },
          ],
        },
      },
    ]
    const out = (await getDraft(fakeClient(drafts).imap, appId())).content[0]
      .text
    expect(out).toContain(
      "body (text + html, text part blank, shown from html): Hello there",
    )
  })

  test("prints the draft's own id when named by its message id", async () => {
    const drafts = folders()
    drafts[1].messages[0].flags = ["\\Draft", "$draftid:keyed-1"]
    const out = (await getDraft(fakeClient(drafts).imap, appId())).content[0]
      .text
    expect(out).toContain("draftId: keyed-1\n")
  })

  test("an unknown id, or a UID id from another UIDVALIDITY, is not found", async () => {
    for (const id of ["no-such-draft", appId("6"), "bad id!"]) {
      const result = await getDraft(fakeClient(folders()).imap, id)
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toBe(
        `Draft not found: ${id}. Find it with list_drafts.`,
      )
    }
  })
})
