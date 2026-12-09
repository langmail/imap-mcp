// What download_attachment, download_email and upload_attachments share:
// the error without an account, file names safe to put in a curl command,
// and the media type guessed from a filename.

import { detectMimeType } from "nodemailer/lib/mime-funcs"

import { missingSettings, setupErrorText } from "../config.js"
import { errorResult, type ToolResult } from "./imap.js"

/**
 * The difference from langmail-mcp each description states: the links point
 * at this server's own listener, by default on the user's machine.
 */
export const LOCAL_LINK_NOTE =
  "Unlike langmail-mcp's, the URL is http://127.0.0.1 on the machine this server runs on (or MCP_PUBLIC_URL when the user set one), not HTTPS."

/** The tool error while the IMAP settings are incomplete and no link is served. */
export const notSetUp = (): ToolResult =>
  errorResult(setupErrorText(missingSettings(process.env)))

// Characters that could break out of a single-quoted curl example or steer
// the write path: quotes (typographic single quotes too), backslashes, path
// separators, controls and format characters. Adapted from langmail-mcp's
// shellSafeFilename; here a leading "-" goes as well, since curl reads
// `-o -` as stdout and would print the file into the conversation.
const SHELL_UNSAFE = /[\p{Cc}\p{Cf}'‘’‚‛"\\/]/gu

/** A name from an email, safe inside a curl command; `fallback` when empty. */
export const shellSafeFilename = (name: string, fallback: string): string =>
  name
    .replace(SHELL_UNSAFE, "_")
    .trim()
    .replace(/^[\s.-]+/, "")
    .trim() || fallback

const utf8 = new TextEncoder()

/** The longest prefix of whole code points within `maxBytes` of UTF-8. */
export function capUtf8(text: string, maxBytes: number): string {
  let out = ""
  let bytes = 0
  for (const ch of text) {
    bytes += utf8.encode(ch).length
    if (bytes > maxBytes) break
    out += ch
  }
  return out
}

/** The given media type, or the one the filename's extension suggests. */
export const mimeTypeFor = (filename: string, mimeType?: string): string =>
  mimeType || detectMimeType(filename) || "application/octet-stream"
