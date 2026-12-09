// Shared between the preview_email tool (server) and the email-viewer view
// (browser bundle): keep this module dependency-free so the view bundle
// stays lean. Ported from langmail-mcp's src/email-render/meta.ts.

/**
 * The MCP Apps template (SEP-1865) preview_email binds to through
 * `_meta.ui.resourceUri`. langmail-mcp's is ui://langmail/email-viewer.
 */
export const EMAIL_VIEWER_RESOURCE_URI = "ui://imap-mcp/email-viewer"

/**
 * The result `_meta` key that carries the sanitized document from the tool to
 * the view, langmail-mcp's. Hosts forward `_meta` to the view but keep it out
 * of the model's context, which is the point: the body can be huge.
 */
export const PREVIEW_META_KEY = "me.langmail/email-preview"

export interface PreviewPayload {
  html: string
  renderSource: "html" | "text"
}

/**
 * The srcdoc document around the sanitized body. It forces a light canvas:
 * without a declaration of its own, a srcdoc document inherits the host's
 * color-scheme, and email HTML is written for a white page.
 */
export const emailDocument = (body: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light">` +
  `<style>body{margin:12px;background:#fff;color:#000}</style></head><body>${body}</body></html>`
