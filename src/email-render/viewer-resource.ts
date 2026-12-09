// The email-viewer template preview_email renders into, as langmail-mcp's
// src/email-render/viewer-resource.ts registers it: one self-contained HTML
// document, declared as an MCP resource so hosts can prefetch and review it
// before any tool runs (SEP-1865). No email's data is in it: that arrives
// with the tool result.

import { readFile } from "node:fs/promises"
import type { McpUiResourceMeta } from "@modelcontextprotocol/ext-apps"
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
} from "@modelcontextprotocol/ext-apps/server"
import type { McpServer } from "@modelcontextprotocol/server"

import type { Links } from "../links.js"
import { EMAIL_VIEWER_RESOURCE_URI } from "./meta.js"

// The promise, so concurrent first readers share one read or build.
let cached: Promise<string> | null = null

/**
 * The document `npm run build` wrote into dist; run from source (tests), the
 * view is bundled at first use. The bundler is a devDependency, so it is
 * imported only then.
 */
async function loadViewerHtml(): Promise<string> {
  const html = new URL("./email-viewer.html", import.meta.url)
  try {
    return await readFile(html, "utf8")
  } catch {
    const { buildViewerHtml } = await import("./viewer-build.js")
    return buildViewerHtml()
  }
}

export const emailViewerHtml = (): Promise<string> => {
  cached ??= loadViewerHtml().catch((err) => {
    // A failed load must not poison every later read.
    cached = null
    throw err
  })
  return cached
}

/**
 * Registers the template. Its images (inline parts and proxied remote ones)
 * load from the links listener only, whose origin is known once it listens,
 * so the CSP is in the read result; without an account no listener runs
 * and no image loads.
 */
export function registerEmailViewerResource(
  server: McpServer,
  links: Links | undefined,
) {
  registerAppResource(
    server,
    "email-viewer",
    EMAIL_VIEWER_RESOURCE_URI,
    {
      _meta: { ui: { prefersBorder: true } },
      description:
        "Inline full-fidelity rendering of one email, fed by the preview_email tool.",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => {
      const ui: McpUiResourceMeta = {
        // No connectDomains: the view makes no fetches.
        csp: {
          resourceDomains: links
            ? [new URL((await links.preview()).base).origin]
            : [],
        },
        prefersBorder: true,
      }
      return {
        contents: [
          {
            _meta: { ui },
            mimeType: RESOURCE_MIME_TYPE,
            text: await emailViewerHtml(),
            uri: EMAIL_VIEWER_RESOURCE_URI,
          },
        ],
      }
    },
  )
}
