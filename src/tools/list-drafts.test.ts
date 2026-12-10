import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"

import { createDraft } from "./create-draft.js"
import { fakeClient, type FakeFolder, type FakeMessage } from "./fake-imap.js"
import { attachmentBlobId, encodeMessageId, READ_ONLY } from "./imap.js"
import {
  listDrafts,
  listDraftsShape,
  registerListDrafts,
} from "./list-drafts.js"

const args = (input: Record<string, unknown> = {}) =>
  z.object(listDraftsShape).parse(input)

// A reply written in a mail app: no $draftid: keyword, a Bcc, a text and an
// HTML part, and a PDF.
const APP_DRAFT = [
  "From: Dana Example <dana@example.com>",
  "To: Nadia Bram <nadia@example.org>",
  "Bcc: archive@example.org",
  "Subject: Re: Quarterly numbers",
  "In-Reply-To: <q2@example.org>",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="b1"',
  "",
  "--b1",
  'Content-Type: multipart/alternative; boundary="b2"',
  "",
  "--b2",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Confirmed — the Q2 figures are final.",
  "--b2",
  "Content-Type: text/html; charset=utf-8",
  "",
  "<p>Confirmed — the Q2 figures are final.</p>",
  "--b2--",
  "--b1",
  'Content-Type: application/pdf; name="Q2-figures.pdf"',
  'Content-Disposition: attachment; filename="Q2-figures.pdf"',
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("%PDF-1.4 figures").toString("base64"),
  "--b1--",
  "",
].join("\r\n")

const appDraft: FakeMessage = {
  uid: 3,
  date: "2026-10-07T12:00:00Z",
  subject: "Re: Quarterly numbers",
  from: "dana@example.com",
  to: "Nadia Bram <nadia@example.org>",
  bcc: "archive@example.org",
  flags: ["\\Draft", "\\Seen"],
  source: APP_DRAFT,
  bodyStructure: {
    type: "multipart/mixed",
    childNodes: [
      {
        type: "multipart/alternative",
        childNodes: [
          { type: "text/plain", part: "1.1" },
          { type: "text/html", part: "1.2" },
        ],
      },
      {
        type: "application/pdf",
        part: "2",
        disposition: "attachment",
      },
    ],
  },
}

const simple = (
  uid: number,
  date: string,
  subject: string,
  to: string,
  extra: Partial<FakeMessage> = {},
): FakeMessage => ({
  uid,
  date,
  subject,
  from: "dana@example.com",
  to,
  flags: ["\\Draft", "\\Seen", `$draftid:id-${uid}`],
  source: [
    "From: dana@example.com",
    `To: ${to}`,
    `Subject: ${subject}`,
    "Content-Type: text/plain",
    "",
    `Body of ${subject}`,
  ].join("\r\n"),
  bodyStructure: { type: "text/plain", part: "1" },
  ...extra,
})

const folders = (messages: FakeMessage[]): FakeFolder[] => [
  { path: "INBOX", messages: [] },
  { path: "Drafts", flags: ["\\Drafts"], uidValidity: 7, messages },
]

describe("list_drafts", () => {
  test("registers as a read-only tool named list_drafts", () => {
    const server = { registerTool: vi.fn() }
    registerListDrafts(fakeClient([]).imap, server as unknown as McpServer)
    expect(server.registerTool).toHaveBeenCalledWith(
      "list_drafts",
      expect.objectContaining({ annotations: READ_ONLY }),
      expect.any(Function),
    )
  })

  test("lists a mail app's draft in full, with an id built from folder and UID", async () => {
    const { client, imap } = fakeClient(folders([appDraft]))
    const out = (await listDrafts(imap, args())).content[0].text
    const id = encodeMessageId({
      kind: "uid",
      path: "Drafts",
      uidValidity: "7",
      uid: 3,
    })
    expect(out).toBe(
      [
        "1 draft(s) (not sent), newest first:",
        "",
        `1. draftId: ${id}`,
        "   last staged: 2026-10-07T12:00:00Z",
        "   from: Dana Example <dana@example.com>",
        "   to: Nadia Bram <nadia@example.org>",
        "   bcc: archive@example.org",
        "   subject: Re: Quarterly numbers",
        "   threading: In-Reply-To/References set — this message continues an existing conversation",
        "   body (text + html): Confirmed — the Q2 figures are final.",
        "   attachments (1):",
        `     1. Q2-figures.pdf — application/pdf — 16 B — blobId: ${attachmentBlobId(id, "2")}`,
      ].join("\n"),
    )
    // Read-only: EXAMINE only, and nothing stored or appended.
    expect(
      client.mailboxOpen.mock.calls.every((c) => c[1]?.readOnly === true),
    ).toBe(true)
    expect(client.commands).toEqual([])
  })

  test("lists newest first, skips deleted drafts and shows create_draft's draftId", async () => {
    const { imap } = fakeClient(
      folders([
        simple(1, "2026-10-01T09:00:00Z", "Older", "a@example.org"),
        simple(2, "2026-10-05T09:00:00Z", "Newer", "b@example.org"),
        simple(4, "2026-10-06T09:00:00Z", "Gone", "c@example.org", {
          flags: ["\\Draft", "\\Deleted"],
        }),
      ]),
    )
    const out = (await listDrafts(imap, args())).content[0].text
    expect(out).toMatch(/^2 draft\(s\)/)
    expect(out.indexOf("Newer")).toBeLessThan(out.indexOf("Older"))
    expect(out).toContain("1. draftId: id-2")
    expect(out).toContain("2. draftId: id-1")
    expect(out).not.toContain("Gone")
  })

  test("query matches whole words in subject and recipients, not fragments or the body", async () => {
    const drafts = [
      simple(1, "2026-10-01T09:00:00Z", "Invoice October", "a@example.org"),
      simple(
        2,
        "2026-10-02T09:00:00Z",
        "Lunch",
        "Nadia Bram <nadia@example.org>",
      ),
    ]
    const run = async (query: string) =>
      (await listDrafts(fakeClient(folders(drafts)).imap, args({ query })))
        .content[0].text
    expect(await run("invoice")).toContain("Invoice October")
    expect(await run("invo")).toBe("No drafts matched.")
    expect(await run("Nadia")).toContain("Lunch")
    expect(await run("example.org")).toMatch(/^2 draft\(s\)/)
    expect(await run("nadia@example.org")).toContain("Lunch")
    expect(await run("Body")).toBe("No drafts matched.")
  })

  test("after is inclusive and before exclusive, to the second", async () => {
    const { imap } = fakeClient(
      folders([
        simple(1, "2026-10-01T09:00:00Z", "One", "a@example.org"),
        simple(2, "2026-10-01T10:00:00Z", "Two", "a@example.org"),
        simple(3, "2026-10-01T11:00:00Z", "Three", "a@example.org"),
      ]),
    )
    const out = (
      await listDrafts(
        imap,
        args({ after: "2026-10-01T10:00:00Z", before: "2026-10-01T11:00:00Z" }),
      )
    ).content[0].text
    expect(out).toMatch(/^1 draft\(s\)/)
    expect(out).toContain("subject: Two")
  })

  test("says how many it left out when more match than limit", async () => {
    const { imap } = fakeClient(
      folders([
        simple(1, "2026-10-01T09:00:00Z", "One", "a@example.org"),
        simple(2, "2026-10-02T09:00:00Z", "Two", "a@example.org"),
        simple(3, "2026-10-03T09:00:00Z", "Three", "a@example.org"),
      ]),
    )
    const out = (await listDrafts(imap, args({ limit: 2 }))).content[0].text
    expect(out).toMatch(/^Showing the newest 2 of 3 draft\(s\) \(not sent\):/)
    expect(out).toMatch(
      /\n\n1 more draft\(s\) not shown\. Narrow with query or after\/before, or raise limit\.$/,
    )
    expect(out).not.toContain("subject: One")
  })

  test("an empty folder and a filter that matched nothing say so differently", async () => {
    const empty = (await listDrafts(fakeClient(folders([])).imap, args()))
      .content[0].text
    expect(empty).toBe("The Drafts folder is empty.")
    const none = await listDrafts(
      fakeClient(folders([])).imap,
      args({ query: "x" }),
    )
    expect(none.content[0].text).toBe("No drafts matched.")
  })

  test("an account without a Drafts folder is an error", async () => {
    const result = await listDrafts(
      fakeClient([{ path: "INBOX", messages: [] }]).imap,
      args(),
    )
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe(
      "This account has no Drafts folder, so there are no staged drafts to list.",
    )
  })

  test("lists a draft create_draft staged, Bcc and HTML body included", async () => {
    const { imap } = fakeClient(folders([]))
    const staged = await createDraft(imap, {
      from: "dana@example.com",
      to: ["Nadia Bram <nadia@example.org>"],
      bcc: ["archive@example.org"],
      subject: "Plans",
      html: "<p>See you <b>Friday</b> &amp; Saturday</p>",
      // An attachment nests the HTML inside multipart/mixed, where
      // mailparser derives no text from it.
      attachments: [
        {
          filename: "notes.txt",
          content: Buffer.from("hi").toString("base64"),
        },
      ],
    })
    const draftId = /draftId: (.*)/.exec(staged.content[0].text)?.[1]
    const out = (await listDrafts(imap, args())).content[0].text
    expect(out).toContain(`1. draftId: ${draftId}`)
    expect(out).toContain("   bcc: archive@example.org")
    expect(out).toContain("   body (html): See you Friday & Saturday")
    expect(out).toContain("     1. notes.txt — text/plain — 2 B")
  })
})
