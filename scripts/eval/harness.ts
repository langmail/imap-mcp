// What every eval case shares: the throwaway GreenMail it runs against, the
// IMAP calls that seed and read its mailbox, and the shape of a case.
// scripts/eval/README.md says how to add one.

import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import { ImapFlow } from "imapflow"

/**
 * The account on the throwaway GreenMail that scripts/smoke-server.sh starts,
 * fixed here and never taken from the environment, so no setting a developer
 * exported points the eval at a real mailbox.
 */
export const GREENMAIL = {
  host: "127.0.0.1",
  imapPort: 3993,
  smtpPort: 3465,
  user: "smoke@localhost",
  pass: "smoke-pass",
}

/** The folders a typical mailbox has; the server finds Archive and Trash by name. */
const FOLDERS = ["Archive", "Drafts", "Junk", "Sent", "Trash"]

/** Restarts GreenMail empty, so every case starts from the same mailbox. */
export function restartGreenMail() {
  execFileSync("sh", [resolve(import.meta.dirname, "../smoke-server.sh")], {
    stdio: ["ignore", "ignore", "inherit"],
  })
}

export async function connect(): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: GREENMAIL.host,
    port: GREENMAIL.imapPort,
    secure: true,
    auth: { user: GREENMAIL.user, pass: GREENMAIL.pass },
    // GreenMail's certificate is self-signed.
    tls: { rejectUnauthorized: false },
    logger: false,
  })
  await client.connect()
  return client
}

export interface Seed {
  from: string
  subject: string
  /** Days before now that the mail arrived. */
  daysAgo: number
  body: string
  /** Extra headers, such as List-Id. */
  headers?: Record<string, string>
  /** The folder it sits in; Inbox when left out. */
  folder?: string
  /** Read already; unread when left out. */
  seen?: boolean
}

/** The Message-ID a seeded mail gets, which checks find it by. */
export const messageId = (key: string) => `<${key}@eval.example.com>`

/**
 * Creates the usual folders and stores each mail, keyed by the name a check
 * uses for it, dated relative to now in both its Date header and its arrival
 * time.
 */
export async function seed(mail: Record<string, Seed>) {
  const client = await connect()
  try {
    for (const folder of FOLDERS) await client.mailboxCreate(folder)
    for (const [key, m] of Object.entries(mail)) {
      const date = new Date(Date.now() - m.daysAgo * 24 * 60 * 60 * 1000)
      const headers = {
        From: m.from,
        To: `Sam Example <${GREENMAIL.user}>`,
        Subject: m.subject,
        Date: date.toUTCString().replace("GMT", "+0000"),
        "Message-ID": messageId(key),
        "MIME-Version": "1.0",
        "Content-Type": "text/plain; charset=utf-8",
        ...m.headers,
      }
      const source = [
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        "",
        m.body,
        "",
      ].join("\r\n")
      await client.append(
        m.folder ?? "INBOX",
        source,
        m.seen ? ["\\Seen"] : [],
        date,
      )
    }
  } finally {
    await client.logout()
  }
}

/** The Message-IDs of the mail in each folder. */
export async function mailbox(): Promise<Record<string, string[]>> {
  const client = await connect()
  try {
    const found: Record<string, string[]> = {}
    for (const { path } of await client.list()) {
      const lock = await client.getMailboxLock(path)
      try {
        found[path] = []
        if (!(client.mailbox && client.mailbox.exists)) continue
        for await (const m of client.fetch("1:*", { envelope: true })) {
          found[path].push(m.envelope?.messageId ?? "")
        }
      } finally {
        lock.release()
      }
    }
    return found
  } finally {
    await client.logout()
  }
}

export interface Verdict {
  pass: boolean
  /** Why, when it failed. */
  detail?: string
}

export interface Case {
  /** The name the command line selects it by. */
  name: string
  /** What the user asks the agent, as they would type it. */
  request: string
  /** The mail the mailbox holds before the agent starts. */
  mail: Record<string, Seed>
  /** Judges the agent's final answer, or the mailbox state afterwards. */
  check(answer: string): Promise<Verdict>
}
