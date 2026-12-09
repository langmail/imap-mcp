// The links download_attachment, download_email and upload_attachments mint:
// a small node:http listener next to stdio, as in langmail-mcp's self-hosted
// mode, configured by the same MCP_HOST, MCP_PORT and MCP_PUBLIC_URL. The
// unguessable token in each link is its credential, kept in memory and lost
// on a restart.
//
//   GET /attachments/<token>          one attachment, or a whole message's
//                                     source, read from IMAP when fetched.
//   PUT /attachments/uploads/<token>  one file, kept in a temp folder for an
//                                     hour under the blobId the answer names.
//   GET /image-proxy/<token>          a remote image in a message
//                                     preview_email rendered, fetched by this
//                                     server (src/email-render/image-proxy.ts).

import { randomBytes } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { readFile, unlink, writeFile } from "node:fs/promises"
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"

import {
  createImageProxy,
  createImageProxyStore,
  isProxyableImageUrl,
} from "./email-render/image-proxy.js"
import { decodeMessageId, locateMessage, type Imap } from "./tools/imap.js"

/** How long a download link works: langmail-mcp's TICKET_TTL_HOURS. */
export const DOWNLOAD_TTL_HOURS = 24
/** How long an upload link works: langmail-mcp's UPLOAD_TICKET_TTL_MINUTES. */
export const UPLOAD_TTL_MINUTES = 15
/** How long an uploaded file waits for a draft to take it. */
export const UPLOAD_KEEP_MINUTES = 60
/** The most one attachment can be. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
const MAX_MB = MAX_ATTACHMENT_BYTES / (1024 * 1024)

const HOUR = 60 * 60 * 1000
const MINUTE = 60 * 1000

type Env = Record<string, string | undefined>

export interface LinkSettings {
  host: string
  port: number
  /** The base URL links are minted under; else http://<host>:<port>. */
  publicUrl?: string
}

/** MCP_HOST, MCP_PORT and MCP_PUBLIC_URL, with langmail-mcp's defaults. */
export function parseLinkSettings(
  env: Env,
): { ok: true; settings: LinkSettings } | { ok: false; message: string } {
  const host = env.MCP_HOST?.trim() || "127.0.0.1"
  const rawPort = env.MCP_PORT?.trim()
  const port = rawPort ? Number(rawPort) : 0
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    return {
      ok: false,
      message: `imap-mcp cannot start: MCP_PORT: "${rawPort}" is not a port number from 0 to 65535`,
    }
  }
  const rawUrl = env.MCP_PUBLIC_URL?.trim()
  if (rawUrl && !/^https?:\/\/[^/]/i.test(rawUrl)) {
    return {
      ok: false,
      message: `imap-mcp cannot start: MCP_PUBLIC_URL: "${rawUrl}" is not an http(s) URL`,
    }
  }
  return {
    ok: true,
    settings: {
      host,
      port,
      ...(rawUrl ? { publicUrl: rawUrl.replace(/\/+$/, "") } : {}),
    },
  }
}

/** http://<host>:<port>, with a wildcard host as 127.0.0.1. */
export function defaultPublicUrl(host: string, port: number): string {
  const reachable = ["0.0.0.0", "::", "[::]"].includes(host)
    ? "127.0.0.1"
    : host
  const bracketed =
    reachable.includes(":") && !reachable.startsWith("[")
      ? `[${reachable}]`
      : reachable
  return `http://${bracketed}:${port}`
}

/** What a download link serves: one part of a message, or all of it. */
export interface Download {
  messageId: string
  /** The MIME part; the whole message source without one. */
  part?: string
  name: string
  type: string
}

/** Synchronous minting for preview_email's sanitizer, once the listener listens. */
export interface PreviewLinks {
  /** The base URL every link starts with. */
  base: string
  /** An image proxy URL for a remote image, or null when it may not be proxied. */
  image(url: string): string | null
  /** A download URL for an inline part, as `download` mints one. */
  part(file: Download): string
}

export interface Links {
  /** A download URL, valid DOWNLOAD_TTL_HOURS and reusable. */
  download(file: Download): Promise<string>
  /** The minting preview_email needs, once the listener listens. */
  preview(): Promise<PreviewLinks>
  /** A single-use upload URL, valid UPLOAD_TTL_MINUTES. */
  upload(
    filename: string,
    type: string,
  ): Promise<{ url: string; expiresAt: number }>
  /** The bytes uploaded under `blobId`, while they are kept. */
  uploaded(blobId: string): Promise<Buffer | undefined>
  /** Stops the listener and deletes the uploaded files. */
  close(): Promise<void>
}

/** An upload's blobId: told apart from a mailbox attachment's `a.` id. */
export const isUploadBlobId = (blobId: string) => blobId.startsWith("up.")

const token = (bytes: number) => randomBytes(bytes).toString("base64url")

/** Answers a link whose token is unknown, used or expired. */
const notFound = (res: ServerResponse) => {
  res.writeHead(404, { "content-type": "text/plain" })
  res.end("not found\n")
}

const json = (res: ServerResponse, status: number, body: object) => {
  res.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json",
  })
  res.end(`${JSON.stringify(body)}\n`)
}

/** The `attachments` entry create_draft takes for an uploaded file. */
export const attachEntry = (blobId: string, filename: string, type: string) =>
  JSON.stringify({ blobId, filename, mimeType: type })

const USED_NOW = "This URL is now used; call upload_attachments for a new one."

const tooLarge = (res: ServerResponse, spent: boolean) =>
  json(res, 413, {
    error: "too_large",
    message:
      `The file is over the ${MAX_MB} MB an attachment can be. Nothing was stored. ` +
      (spent ? USED_NOW : "Retry this URL with a smaller file."),
  })

// Quotes, backslashes and controls go (header smuggling); the real name rides
// in filename* (RFC 6266/5987), an ASCII stand-in in filename.
function contentDisposition(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\u0000-\u001f\u007f"\\]/g, "").trim()
  const safe = cleaned || "attachment"
  const ascii = safe.replace(/[^ -~]/g, "_")
  const encoded = encodeURIComponent(safe).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

/** The request body, or null once it runs past `limit`. */
async function readCapped(
  req: IncomingMessage,
  limit: number,
): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    total += (chunk as Buffer).length
    if (total > limit) {
      req.resume()
      return null
    }
    chunks.push(chunk as Buffer)
  }
  if (!req.complete) throw new Error("upload cut off")
  return Buffer.concat(chunks)
}

/**
 * Starts the listener and returns the link minting. It binds at once; a
 * link is minted only once it listens, and `onError` hears when it cannot.
 */
export function startLinks(
  imap: Imap,
  settings: LinkSettings,
  onError: (error: Error) => void,
  now: () => number = Date.now,
): Links {
  const downloads = new Map<string, Download & { expiresAt: number }>()
  const uploadTickets = new Map<
    string,
    { filename: string; type: string; expiresAt: number }
  >()
  const files = new Map<string, { path: string; expiresAt: number }>()
  const images = createImageProxyStore(now)
  const imageProxy = createImageProxy(images)
  const dir = mkdtempSync(join(tmpdir(), "imap-mcp-uploads-"))

  const sweep = () => {
    const t = now()
    for (const [k, v] of downloads) if (v.expiresAt <= t) downloads.delete(k)
    for (const [k, v] of uploadTickets) {
      if (v.expiresAt <= t) uploadTickets.delete(k)
    }
    for (const [k, v] of files) {
      if (v.expiresAt <= t) {
        files.delete(k)
        void unlink(v.path).catch(() => {})
      }
    }
  }

  const serveDownload = async (file: Download, res: ServerResponse) => {
    const ref = decodeMessageId(file.messageId)
    if (!ref) return notFound(res)
    await imap(async (client) => {
      const located = await locateMessage(client, ref)
      if (!located) return notFound(res)
      // Read-only, and imapflow fetches with BODY.PEEK: \Seen stays as it was.
      await client.mailboxOpen(located.path, { readOnly: true })
      const { content } = await client.download(
        String(located.uid),
        file.part,
        // The bytes as they are, not a text part converted to UTF-8.
        { uid: true, decodeText: false },
      )
      if (!content) return notFound(res)
      res.writeHead(200, {
        "cache-control": "no-store",
        "content-disposition": contentDisposition(file.name),
        "content-type": file.type,
      })
      await pipeline(content, res)
    })
  }

  const serveUpload = async (
    tokenValue: string,
    req: IncomingMessage,
    res: ServerResponse,
  ) => {
    sweep()
    if (!uploadTickets.has(tokenValue)) {
      return json(res, 404, {
        error: "not_found",
        message:
          "This upload URL is unknown, expired, or already used. Call upload_attachments for a new one.",
      })
    }
    // Refused before the URL is spent, so the right file can follow.
    if (Number(req.headers["content-length"] ?? 0) > MAX_ATTACHMENT_BYTES) {
      return tooLarge(res, false)
    }
    const ticket = uploadTickets.get(tokenValue)!
    uploadTickets.delete(tokenValue)
    let bytes: Buffer | null
    try {
      bytes = await readCapped(req, MAX_ATTACHMENT_BYTES)
    } catch {
      return json(res, 400, {
        error: "incomplete",
        message: `The upload was cut off before it finished, so nothing was stored. ${USED_NOW}`,
      })
    }
    if (!bytes) return tooLarge(res, true)
    if (bytes.length === 0) {
      return json(res, 400, {
        error: "empty",
        message:
          "The upload had no bytes, so nothing was stored. Send the file as the request body, e.g. " +
          `curl -T '<file>' '<url>'. ${USED_NOW}`,
      })
    }
    const blobId = `up.${token(16)}`
    const path = join(dir, blobId)
    await writeFile(path, bytes)
    files.set(blobId, { path, expiresAt: now() + UPLOAD_KEEP_MINUTES * MINUTE })
    json(res, 200, {
      blobId,
      filename: ticket.filename,
      mimeType: ticket.type,
      next:
        `Attach it within ${UPLOAD_KEEP_MINUTES} minutes by passing ` +
        `${attachEntry(blobId, ticket.filename, ticket.type)} in the \`attachments\` of ` +
        "create_draft or update_draft. An upload no draft references by then is discarded.",
      size: bytes.length,
    })
  }

  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0]
    const respond = async () => {
      if (path.startsWith("/image-proxy/")) {
        const imageToken = path.slice("/image-proxy/".length)
        if (req.method !== "GET" || !imageToken || imageToken.includes("/")) {
          return notFound(res)
        }
        return imageProxy(imageToken, res)
      }
      const uploadToken = path.startsWith("/attachments/uploads/")
        ? path.slice("/attachments/uploads/".length)
        : undefined
      if (uploadToken !== undefined) {
        if (req.method === "PUT" && uploadToken && !uploadToken.includes("/")) {
          return serveUpload(uploadToken, req, res)
        }
        return notFound(res)
      }
      const downloadToken = path.startsWith("/attachments/")
        ? path.slice("/attachments/".length)
        : ""
      if (
        req.method !== "GET" ||
        !downloadToken ||
        downloadToken.includes("/")
      ) {
        return notFound(res)
      }
      sweep()
      const file = downloads.get(downloadToken)
      if (!file) return notFound(res)
      return serveDownload(file, res)
    }
    respond().catch(() => {
      if (res.headersSent) {
        res.destroy()
        return
      }
      res.writeHead(502, { "content-type": "text/plain" })
      res.end("upstream error\n")
    })
  })

  const listening = new Promise<string>((resolve, reject) => {
    server.once("error", reject)
    server.listen(settings.port, settings.host, () => {
      const { port } = server.address() as AddressInfo
      resolve(settings.publicUrl ?? defaultPublicUrl(settings.host, port))
    })
  })
  listening.catch((err: Error) => onError(err))

  const removeDir = () => rmSync(dir, { recursive: true, force: true })
  process.once("exit", removeDir)

  const mintDownload = (base: string, file: Download) => {
    sweep()
    const t = token(32)
    downloads.set(t, {
      ...file,
      expiresAt: now() + DOWNLOAD_TTL_HOURS * HOUR,
    })
    return `${base}/attachments/${t}`
  }

  return {
    async download(file) {
      return mintDownload(await listening, file)
    },
    async preview() {
      const base = await listening
      return {
        base,
        image: (url) =>
          isProxyableImageUrl(url)
            ? `${base}/image-proxy/${images.mint(url)}`
            : null,
        part: (file) => mintDownload(base, file),
      }
    },
    async upload(filename, type) {
      const base = await listening
      sweep()
      const t = token(32)
      const expiresAt = now() + UPLOAD_TTL_MINUTES * MINUTE
      uploadTickets.set(t, { filename, type, expiresAt })
      return { url: `${base}/attachments/uploads/${t}`, expiresAt }
    },
    async uploaded(blobId) {
      sweep()
      const file = files.get(blobId)
      return file ? readFile(file.path).catch(() => undefined) : undefined
    },
    async close() {
      process.removeListener("exit", removeDir)
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      removeDir()
    },
  }
}
