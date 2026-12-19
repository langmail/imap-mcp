// Drives the built server over stdio against the throwaway GreenMail that
// scripts/smoke-server.sh starts (`npm run smoke:server`): seeds the mailbox
// over IMAP, calls every tool the server offers at access level `everything`
// with SMTP set, and checks each answer and, after every write, what the mail
// server holds. A failed check exits non-zero and names the tool.
//
// It never reaches a real mailbox: it reads no `.env` (the server runs in an
// empty folder with only the settings below), and it refuses an IMAP or SMTP
// host other than this machine. Run with Node's type stripping: `npm run
// smoke`.

import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Client } from "@modelcontextprotocol/client"
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio"
import { ImapFlow } from "imapflow"
import { simpleParser } from "mailparser"

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1"]

// GreenMail's accounts and ports as scripts/smoke-server.sh and the CI job
// set them up; the environment may move the ports or name another account.
const env = (name: string, fallback: string) => process.env[name] || fallback
const settings = {
  IMAP_HOST: env("IMAP_HOST", "127.0.0.1"),
  IMAP_PORT: env("IMAP_PORT", "3993"),
  IMAP_USERNAME: env("IMAP_USERNAME", "smoke@localhost"),
  IMAP_PASSWORD: env("IMAP_PASSWORD", "smoke-pass"),
  SMTP_HOST: env("SMTP_HOST", "127.0.0.1"),
  SMTP_PORT: env("SMTP_PORT", "3465"),
}
/** A second account on the same server: who the smoke test sends mail to. */
const alice = { user: "alice@example.com", pass: "alice-pass" }

/** The tools the server offers at `everything` with SMTP set. */
const TOOLS = [
  "archive_emails",
  "create_draft",
  "delete_draft",
  "download_attachment",
  "download_email",
  "forward_message",
  "get_draft",
  "get_email",
  "get_thread",
  "list_drafts",
  "mark_emails",
  "move_emails",
  "preview_email",
  "reply_to_message",
  "search_emails",
  "send_draft",
  "trash_emails",
  "unsubscribe_from_list",
  "update_draft",
  "upload_attachments",
]

class CheckFailed extends Error {}

/** The tool being called or checked, named when anything fails. */
let step = "seeding the mailbox"

function check(tool: string, ok: unknown, what: string, detail?: unknown) {
  if (ok) return
  const suffix = detail === undefined ? "" : `\n${String(detail)}`
  throw new CheckFailed(`${tool}: ${what}${suffix}`)
}

const log = (line: string) => console.log(`✔ ${line}`)

// --- the mail server, read and seeded directly ------------------------------

async function connect(user: string, pass: string): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: settings.IMAP_HOST,
    port: Number(settings.IMAP_PORT),
    secure: true,
    auth: { user, pass },
    // GreenMail's certificate is self-signed.
    tls: { rejectUnauthorized: false },
    logger: false,
  })
  await client.connect()
  return client
}

/**
 * The first connection, retried for up to a minute: in CI, GreenMail runs as
 * a service container that nothing waits for.
 */
async function firstConnect(): Promise<ImapFlow> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await connect(settings.IMAP_USERNAME, settings.IMAP_PASSWORD)
    } catch (error) {
      if (attempt >= 60) throw error
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
}

interface Stored {
  uid: number
  subject: string
  flags: Set<string>
  source: string
}

/** The messages in `folder` whose subject contains `token`. */
async function messages(
  user: string,
  pass: string,
  folder: string,
  token: string,
): Promise<Stored[]> {
  const client = await connect(user, pass)
  try {
    const lock = await client.getMailboxLock(folder)
    try {
      const found: Stored[] = []
      if (!(client.mailbox && client.mailbox.exists)) return found
      for await (const m of client.fetch("1:*", {
        uid: true,
        flags: true,
        envelope: true,
        source: true,
      })) {
        const subject = m.envelope?.subject ?? ""
        if (subject.includes(token)) {
          found.push({
            uid: m.uid,
            subject,
            flags: m.flags ?? new Set(),
            source: m.source?.toString() ?? "",
          })
        }
      }
      return found
    } finally {
      lock.release()
    }
  } finally {
    await client.logout()
  }
}

/** The content of the file named `filename` a stored message carries. */
async function attached(source: string | undefined, filename: string) {
  if (!source) return undefined
  const parsed = await simpleParser(source)
  return parsed.attachments
    .find((a) => a.filename === filename)
    ?.content.toString()
}

const mine = (folder: string, token: string) =>
  messages(settings.IMAP_USERNAME, settings.IMAP_PASSWORD, folder, token)
const alices = (token: string) =>
  messages(alice.user, alice.pass, "INBOX", token)

/** Waits up to 10 seconds for SMTP delivery to Alice's Inbox. */
async function delivered(token: string): Promise<Stored[]> {
  for (let i = 0; i < 20; i++) {
    const found = await alices(token)
    if (found.length) return found
    await new Promise((r) => setTimeout(r, 500))
  }
  return []
}

const FOLDERS = ["Archive", "Drafts", "Junk", "Projects", "Sent", "Trash"]

function mail(headers: Record<string, string>, body: string): string {
  const lines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`)
  return [...lines, "", body, ""].join("\r\n")
}

const CSV = "quarter,amount\r\nQ3,1200\r\nQ4,1500\r\n"

/**
 * Seeds the account's Inbox with a report from Alice carrying a file, a reply
 * in its thread, a newsletter and a reminder, each subject marked with `run`.
 */
async function seed(run: string) {
  const client = await firstConnect()
  try {
    for (const folder of FOLDERS) {
      await client.mailboxCreate(folder).catch(() => {
        // already there from an earlier run
      })
    }
    const date = "Tue, 08 Dec 2026 10:00:00 +0000"
    const report = `<report-${run}@example.com>`
    await client.append(
      "INBOX",
      mail(
        {
          From: `Alice Example <${alice.user}>`,
          To: settings.IMAP_USERNAME,
          Subject: `Quarterly report ${run}`,
          Date: date,
          "Message-ID": report,
          "MIME-Version": "1.0",
          "Content-Type": 'multipart/mixed; boundary="smoke"',
        },
        [
          "--smoke",
          "Content-Type: text/html; charset=utf-8",
          "",
          "<p>Here are the <b>numbers</b> for the quarter.</p>",
          "--smoke",
          'Content-Type: text/csv; name="numbers.csv"',
          'Content-Disposition: attachment; filename="numbers.csv"',
          "",
          CSV,
          "--smoke--",
        ].join("\r\n"),
      ),
    )
    await client.append(
      "INBOX",
      mail(
        {
          From: `Bob Example <bob@example.com>`,
          To: `${settings.IMAP_USERNAME}, ${alice.user}`,
          Subject: `Re: Quarterly report ${run}`,
          Date: "Tue, 08 Dec 2026 11:00:00 +0000",
          "Message-ID": `<reply-${run}@example.com>`,
          "In-Reply-To": report,
          References: report,
        },
        "Looks good to me.",
      ),
    )
    await client.append(
      "INBOX",
      mail(
        {
          From: "Weekly News <news@example.org>",
          To: settings.IMAP_USERNAME,
          Subject: `Weekly news ${run}`,
          Date: date,
          "Message-ID": `<news-${run}@example.org>`,
          "List-Unsubscribe": "<mailto:leave@example.org?subject=unsubscribe>",
        },
        "This week's news.",
      ),
    )
    await client.append(
      "INBOX",
      mail(
        {
          From: "Calendar <calendar@example.org>",
          To: settings.IMAP_USERNAME,
          Subject: `Old reminder ${run}`,
          Date: date,
          "Message-ID": `<reminder-${run}@example.org>`,
        },
        "A reminder that is no longer needed.",
      ),
    )
  } finally {
    await client.logout()
  }
}

// --- the server over stdio ---------------------------------------------------

interface Result {
  text: string
  structured: Record<string, unknown> | undefined
  meta: Record<string, unknown> | undefined
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Result> {
  step = name
  const result = await client.callTool({ name, arguments: args })
  const content = (result.content ?? []) as { type: string; text?: string }[]
  const text = content.map((c) => c.text ?? "").join("\n")
  check(name, !result.isError, "returned an error", text)
  return {
    text,
    structured: result.structuredContent as Record<string, unknown> | undefined,
    meta: result._meta,
  }
}

/** The value printed after `label:` on the first line that has one. */
function field(tool: string, text: string, label: string): string {
  const match = new RegExp(`${label}:\\s*(\\S+)`).exec(text)
  check(tool, match, `printed no ${label}`, text)
  return match![1]
}

/** The id search_emails prints for the hit with exactly this subject. */
function idOf(text: string, subject: string): string {
  const hit = text
    .split(/\n(?=\d+\. )/)
    .find((block) => block.split("\n")[0].replace(/^\d+\. /, "") === subject)
  check("search_emails", hit, `did not find "${subject}"`, text)
  return field("search_emails", hit!, "id")
}

/** The first http(s) URL in `text`. */
function link(tool: string, text: string): string {
  const match = /https?:\/\/[^\s'"<>]+/.exec(text)
  check(tool, match, "printed no link", text)
  return match![0].replace(/[)>.,]+$/, "")
}

async function smoke(client: Client, run: string) {
  step = "tools/list"
  const { tools } = await client.listTools()
  const offered = tools.map((t) => t.name).sort()
  check(
    "tools/list",
    offered.join() === TOOLS.join(),
    "does not offer exactly the expected tools",
    offered.join(", "),
  )
  log(`tools/list offers all ${TOOLS.length} tools`)

  // Reads.
  const search = await call(client, "search_emails", { query: run })
  const report = idOf(search.text, `Quarterly report ${run}`)
  const reply = idOf(search.text, `Re: Quarterly report ${run}`)
  const news = idOf(search.text, `Weekly news ${run}`)
  const reminder = idOf(search.text, `Old reminder ${run}`)
  const blobId = field("search_emails", search.text, "blobId")
  log("search_emails found the four seeded messages")

  const email = await call(client, "get_email", { id: report })
  check(
    "get_email",
    email.text.includes("numbers"),
    "lacks the body",
    email.text,
  )
  check(
    "get_email",
    email.text.includes("numbers.csv"),
    "lacks the attachment",
    email.text,
  )
  log("get_email read the report")

  const preview = await call(client, "preview_email", { id: report })
  check(
    "preview_email",
    JSON.stringify(preview.meta ?? {}).includes("<b>numbers</b>"),
    "did not hand the client the HTML body",
    preview.text,
  )
  log("preview_email rendered the report")

  const thread = await call(client, "get_thread", { id: report })
  check(
    "get_thread",
    thread.text.startsWith("2 message(s)") && thread.text.includes(reply),
    "lacks the reply in the thread",
    thread.text,
  )
  log("get_thread returned the report with its reply")

  const attachment = await call(client, "download_attachment", {
    emailId: report,
    blobId,
  })
  const file = await fetch(link("download_attachment", attachment.text))
  const bytes = await file.text()
  check(
    "download_attachment",
    file.ok && bytes.replace(/\r\n/g, "\n") === CSV.replace(/\r\n/g, "\n"),
    "link did not serve the file",
    `${file.status} ${bytes}`,
  )
  log("download_attachment linked the file's bytes")

  const download = await call(client, "download_email", { emailId: report })
  const raw = await fetch(link("download_email", download.text))
  const source = await raw.text()
  check(
    "download_email",
    raw.ok && source.includes(`Subject: Quarterly report ${run}`),
    "link did not serve the message",
    `${raw.status} ${source.slice(0, 500)}`,
  )
  log("download_email linked the message source")

  const unsubscribe = await call(client, "unsubscribe_from_list", { id: news })
  check(
    "unsubscribe_from_list",
    unsubscribe.text.includes("leave@example.org"),
    "did not hand back the mailto address",
    unsubscribe.text,
  )
  log("unsubscribe_from_list handed back the mailto address")

  // Writes to the mailbox.
  await call(client, "mark_emails", {
    ids: [report],
    read: true,
    starred: true,
    todo: true,
  })
  const [marked] = await mine("INBOX", `Quarterly report ${run}`)
  const flags = [...(marked?.flags ?? [])].map((f) => f.toLowerCase())
  check(
    "mark_emails",
    ["\\seen", "\\flagged", "$label:todo"].every((f) => flags.includes(f)),
    "did not set read, starred and todo on the server",
    flags.join(" "),
  )
  log("mark_emails set \\Seen, \\Flagged and $label:todo")

  await call(client, "move_emails", { ids: [reply], mailbox: "Projects" })
  check(
    "move_emails",
    (await mine("Projects", `Re: Quarterly report ${run}`)).length === 1 &&
      (await mine("INBOX", `Re: Quarterly report ${run}`)).length === 0,
    "did not move the reply from Inbox to Projects",
  )
  log("move_emails moved the reply to Projects")

  await call(client, "archive_emails", { ids: [news] })
  check(
    "archive_emails",
    (await mine("Archive", `Weekly news ${run}`)).length === 1 &&
      (await mine("INBOX", `Weekly news ${run}`)).length === 0,
    "did not move the newsletter from Inbox to Archive",
  )
  log("archive_emails moved the newsletter to Archive")

  await call(client, "trash_emails", { ids: [reminder] })
  check(
    "trash_emails",
    (await mine("Trash", `Old reminder ${run}`)).length === 1 &&
      (await mine("INBOX", `Old reminder ${run}`)).length === 0,
    "did not move the reminder from Inbox to Trash",
  )
  log("trash_emails moved the reminder to Trash")

  // Drafts.
  const upload = await call(client, "upload_attachments", {
    files: [{ filename: "notes.txt", mimeType: "text/plain" }],
  })
  const put = await fetch(link("upload_attachments", upload.text), {
    method: "PUT",
    body: `notes ${run}\n`,
  })
  const putText = await put.text()
  check("upload_attachments", put.ok, "link refused the file", putText)
  const uploaded = /blobId\W+([\w.:-]+)/.exec(`${putText}\n${upload.text}`)
  check("upload_attachments", uploaded, "named no blobId", putText)
  log("upload_attachments took a file")

  const draftSubject = `Plan ${run}`
  const created = await call(client, "create_draft", {
    to: [alice.user],
    subject: draftSubject,
    text: "A first draft.",
    attachments: [{ blobId: uploaded![1], filename: "notes.txt" }],
  })
  const draftId = field("create_draft", created.text, "draftId")
  const [staged, ...extra] = await mine("Drafts", draftSubject)
  check(
    "create_draft",
    !extra.length &&
      Boolean(staged?.flags.has(`$draftid:${draftId}`)) &&
      (await attached(staged?.source, "notes.txt")) === `notes ${run}\n`,
    "did not stage one draft carrying the file and its $draftid: keyword in Drafts",
    staged?.source,
  )
  log("create_draft staged the draft with the uploaded file")

  const listed = await call(client, "list_drafts", { query: run })
  check(
    "list_drafts",
    listed.text.includes(draftId),
    "lacks the draft",
    listed.text,
  )
  log("list_drafts listed the draft")

  const got = await call(client, "get_draft", { draftId })
  check(
    "get_draft",
    got.text.includes(draftSubject) && got.text.includes("notes.txt"),
    "lacks the subject or the file",
    got.text,
  )
  log("get_draft read the draft")

  const finalSubject = `Final plan ${run}`
  const updated = await call(client, "update_draft", {
    draftId,
    subject: finalSubject,
    text: "The final draft.",
  })
  const drafts = await mine("Drafts", run)
  check(
    "update_draft",
    drafts.length === 1 &&
      drafts[0].subject === finalSubject &&
      drafts[0].flags.has(`$draftid:${draftId}`) &&
      field("update_draft", updated.text, "draftId") === draftId,
    "did not leave one draft with the new subject and the same draftId in Drafts",
    updated.text,
  )
  log("update_draft replaced the draft")

  const spare = await call(client, "create_draft", {
    to: [alice.user],
    subject: `Spare ${run}`,
    text: "Never sent.",
  })
  check(
    "create_draft",
    (await mine("Drafts", `Spare ${run}`)).length === 1,
    "did not stage the second draft in Drafts",
  )
  await call(client, "delete_draft", {
    draftId: field("create_draft", spare.text, "draftId"),
  })
  check(
    "delete_draft",
    (await mine("Drafts", `Spare ${run}`)).length === 0,
    "left the draft in Drafts",
  )
  log("delete_draft removed the draft")

  // Sending.
  await call(client, "send_draft", { draftId })
  const sentDraft = await delivered(finalSubject)
  check(
    "send_draft",
    sentDraft.length === 1 &&
      (await attached(sentDraft[0].source, "notes.txt")) === `notes ${run}\n`,
    "did not deliver the draft with its file to the recipient",
  )
  check(
    "send_draft",
    (await mine("Sent", finalSubject)).length === 1 &&
      (await mine("Drafts", finalSubject)).length === 0,
    "did not leave one copy in Sent and none in Drafts",
  )
  log("send_draft delivered the draft and filed it in Sent")

  await call(client, "reply_to_message", {
    messageId: report,
    text: `Thanks, Alice. ${run}`,
  })
  const replies = await delivered(`Re: Quarterly report ${run}`)
  const parsedReply = replies[0] && (await simpleParser(replies[0].source))
  check(
    "reply_to_message",
    replies.length === 1 &&
      parsedReply &&
      parsedReply.inReplyTo === `<report-${run}@example.com>`,
    "did not deliver a reply threaded to the report",
    replies[0]?.source.slice(0, 800),
  )
  check(
    "reply_to_message",
    (await mine("Sent", `Re: Quarterly report ${run}`)).length === 1,
    "left no copy in Sent",
  )
  log("reply_to_message delivered a threaded reply")

  await call(client, "forward_message", {
    messageId: report,
    to: [alice.user],
    text: `For your records. ${run}`,
  })
  const forwards = await delivered(`Fwd: Quarterly report ${run}`)
  check(
    "forward_message",
    forwards.length === 1 &&
      (await attached(forwards[0].source, "numbers.csv"))?.includes("Q4,1500"),
    "did not deliver the forward with the original's file",
    forwards[0]?.source.slice(0, 800),
  )
  check(
    "forward_message",
    (await mine("Sent", `Fwd: Quarterly report ${run}`)).length === 1,
    "left no copy in Sent",
  )
  log("forward_message delivered the report with its file")
}

function refuseRemoteHosts() {
  for (const name of ["IMAP_HOST", "SMTP_HOST"] as const) {
    if (!LOCAL_HOSTS.includes(settings[name].trim().toLowerCase())) {
      console.error(
        `Refusing to run: ${name} is ${settings[name]}, not this machine. The smoke test runs only against the throwaway GreenMail (npm run smoke:server), never a real mailbox.`,
      )
      process.exit(2)
    }
  }
}

async function main() {
  refuseRemoteHosts()
  const run = randomUUID().slice(0, 8)
  await seed(run)
  // An empty folder, so the server's dotenv finds no .env to read.
  const cwd = mkdtempSync(join(tmpdir(), "imap-mcp-smoke-"))
  const client = new Client({ name: "imap-mcp-smoke", version: "0.0.0" })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve(import.meta.dirname, "../dist/index.js")],
      cwd,
      env: {
        PATH: process.env.PATH ?? "",
        ...settings,
        IMAP_USE_SSL: "true",
        IMAP_TLS_REJECT_UNAUTHORIZED: "false",
        SMTP_USE_SSL: "true",
        MCP_ACCESS: "everything",
        MCP_PORT: "0",
        // SMTP has no setting for GreenMail's self-signed certificate.
        NODE_TLS_REJECT_UNAUTHORIZED: "0",
        NODE_NO_WARNINGS: "1",
      },
      stderr: "inherit",
    }),
  )
  try {
    await smoke(client, run)
  } finally {
    await client.close()
    rmSync(cwd, { recursive: true, force: true })
  }
  console.log("\nSmoke test passed.")
}

main().catch((error: unknown) => {
  console.error(
    `\nSmoke test failed: ${error instanceof CheckFailed ? error.message : `${step}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`}`,
  )
  process.exit(1)
})
