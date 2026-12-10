// The IMAP account, read from the environment. Directories such as Glama and
// the Docker catalog start the server with nothing configured to list its
// tools, so a missing setting does not stop the server: every tool call then
// fails with an error that names the settings to set, without connecting.

import { ImapFlow } from "imapflow"
import type { SMTPTransportOptions } from "nodemailer/lib/smtp-transport"

/** The settings without which no tool call can reach the mailbox. */
export const REQUIRED_SETTINGS = [
  "IMAP_HOST",
  "IMAP_USERNAME",
  "IMAP_PASSWORD",
] as const

type Env = Record<string, string | undefined>

/** The required settings that are unset, empty or only whitespace. */
export function missingSettings(env: Env): string[] {
  return REQUIRED_SETTINGS.filter((name) => !env[name]?.trim())
}

/** "A", "A and B", "A, B and C". */
const listNames = (names: string[]): string =>
  names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`

const areNotSet = (missing: string[]): string =>
  `${listNames(missing)} ${missing.length === 1 ? "is" : "are"} not set`

/** The error every tool call returns while `missing` is not empty. */
export const setupErrorText = (missing: string[]): string =>
  `imap-mcp is not set up: ${areNotSet(missing)}, so it cannot reach the mailbox. Nothing was read or changed. Set ${missing.length === 1 ? "it" : "them"} in this server's environment in the MCP client's config, or in a .env file, then restart the server. IMAP_PORT (default 993) and IMAP_USE_SSL are optional.`

/** The line logged on stderr once the server is up. */
export function startLine(level: string, missing: string[]): string {
  const line = `imap-mcp started with access level ${level}`
  return missing.length
    ? `${line}; ${areNotSet(missing)}, so every tool call fails until ${missing.length === 1 ? "it is" : "they are"} set`
    : line
}

/**
 * The client factory every tool connects with: a new client per call, built
 * from `env`, or the setup error while a required setting is missing.
 */
export function clientFactory(env: Env): () => ImapFlow {
  const missing = missingSettings(env)
  const port = parseInt(env.IMAP_PORT || "993")
  // IMAP_USE_SSL=true forces TLS and false allows clear text. Unset, port 993
  // speaks TLS from the start and any other port must upgrade with STARTTLS:
  // imapflow refuses a server that offers none before sending the password.
  const secure =
    env.IMAP_USE_SSL === "true" ||
    (env.IMAP_USE_SSL !== "false" && port === 993)
  const config = {
    host: env.IMAP_HOST || "",
    port,
    secure,
    auth: {
      user: env.IMAP_USERNAME || "",
      pass: env.IMAP_PASSWORD || "",
    },
    // Verify the server certificate unless the user explicitly opts out,
    // for a server with a self-signed or otherwise untrusted certificate.
    tls: {
      rejectUnauthorized: env.IMAP_TLS_REJECT_UNAUTHORIZED !== "false",
    },
    doSTARTTLS: !secure && env.IMAP_USE_SSL !== "false",
    // imapflow logs to stdout by default, which carries the MCP protocol.
    logger: false as const,
  }
  return () => {
    if (missing.length) throw new Error(setupErrorText(missing))
    return new ImapFlow(config)
  }
}

/**
 * Why a connection was refused when the server offers no STARTTLS on a port
 * that needs it, and the settings that get past it.
 */
export const noStarttlsText = (reason: string): string =>
  `${reason}, so imap-mcp refused to connect before sending your password. If this port expects TLS from the start, set IMAP_USE_SSL=true; to allow an unencrypted connection, set IMAP_USE_SSL=false.`

/**
 * The SMTP server send_draft delivers through, or undefined when SMTP_HOST is
 * not set: then send_draft is not offered. SMTP_USE_SSL defaults to true
 * (port 465); false upgrades the connection with STARTTLS and refuses a
 * server that offers none, so the password never travels in clear text. The
 * login defaults to the IMAP one.
 */
export function smtpOptions(env: Env): SMTPTransportOptions | undefined {
  const host = env.SMTP_HOST?.trim()
  if (!host) return undefined
  const secure = env.SMTP_USE_SSL !== "false"
  return {
    host,
    port: parseInt(env.SMTP_PORT || "465"),
    secure,
    requireTLS: !secure,
    auth: {
      user: env.SMTP_USERNAME || env.IMAP_USERNAME || "",
      pass: env.SMTP_PASSWORD || env.IMAP_PASSWORD || "",
    },
    // nodemailer logs nothing by default; stdout carries the MCP protocol.
    logger: false,
  }
}
