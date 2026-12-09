import { describe, expect, test, vi } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"

import type { Links } from "../links.js"
import { ACCOUNT_WRITE } from "./imap.js"
import {
  registerUploadAttachments,
  uploadAttachments,
} from "./upload-attachments.js"

const fakeLinks = () => ({
  download: vi.fn(async () => "http://127.0.0.1:4100/attachments/TOKEN"),
  upload: vi.fn(async () => ({
    url: "http://127.0.0.1:4100/attachments/uploads/UPTOKEN",
    expiresAt: Date.UTC(2026, 9, 26, 9, 15),
  })),
  uploaded: vi.fn(async () => undefined),
  preview: vi.fn(),
  close: vi.fn(async () => {}),
})

const text = (r: { content: { text: string }[] }) => r.content[0].text

describe("upload_attachments", () => {
  test("registers as an account write", () => {
    const server = { registerTool: vi.fn() }
    registerUploadAttachments(undefined, server as unknown as McpServer)
    expect(server.registerTool).toHaveBeenCalledWith(
      "upload_attachments",
      expect.objectContaining({
        title: "Upload attachments",
        annotations: ACCOUNT_WRITE,
      }),
      expect.any(Function),
    )
  })

  test("mints one URL per file and names the oversized one", async () => {
    const links = fakeLinks()
    const result = await uploadAttachments(links as Links, {
      files: [
        { filename: "Bescheid-2025.pdf", sizeBytes: 2_579_206 },
        { filename: "huge.mov", sizeBytes: 30 * 1024 * 1024 },
      ],
    })
    expect(result.isError).toBeUndefined()
    expect(links.upload).toHaveBeenCalledOnce()
    expect(links.upload).toHaveBeenCalledWith(
      "Bescheid-2025.pdf",
      "application/pdf",
    )
    expect(text(result)).toContain(
      "Upload URLs for 1 of 2 file(s), each single use, up to 25 MB, valid 15 minutes:\n\n" +
        "Bescheid-2025.pdf (application/pdf), expires 2026-10-26T09:15:00.000Z:\n" +
        "  curl -sS -T '<path to Bescheid-2025.pdf>' 'http://127.0.0.1:4100/attachments/uploads/UPTOKEN'\n" +
        '  then attach: {"blobId":"<blobId>","filename":"Bescheid-2025.pdf","mimeType":"application/pdf"}\n\n' +
        "Not uploadable (1): huge.mov (30.0 MB) — over the 25 MB an attachment can be.",
    )
  })

  test("is an error when no file fits", async () => {
    const links = fakeLinks()
    const result = await uploadAttachments(links as Links, {
      files: [{ filename: "huge.mov", sizeBytes: 30 * 1024 * 1024 }],
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toMatch(/No upload URL was issued\.$/)
    expect(links.upload).not.toHaveBeenCalled()
  })
})
