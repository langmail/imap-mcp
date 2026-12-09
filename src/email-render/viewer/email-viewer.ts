// The email-viewer view, langmail-mcp's: runs in the host's sandboxed
// iframe, not on the server. viewer-build.ts bundles it into one inline
// <script>.
//
// The host forwards preview_email's whole result through
// ui/notifications/tool-result; this view takes the sanitized document from
// the result's _meta and the header from structuredContent, and renders the
// document into a nested, script-less iframe. That iframe keeps
// `allow-same-origin` (and nothing else) so this shell can measure its
// height; without scripts the grant is inert.

import { App } from "@modelcontextprotocol/ext-apps"

import {
  emailDocument,
  PREVIEW_META_KEY,
  type PreviewPayload,
} from "../meta.js"

interface HeaderFields {
  date?: string
  from?: string
  subject?: string
}

// Case-sensitive, matched against the lowercased href: with the `i` and `u`
// flags together, `s` would also match `ſ` (U+017F).
const FORWARDABLE_HREF_RE = /^(?:https?|mailto|tel):/u

const el = (id: string): HTMLElement => {
  const node = document.querySelector<HTMLElement>(`#${id}`)
  if (!node) throw new Error(`viewer shell is missing #${id}`)
  return node
}

const renderHeader = (fields: HeaderFields) => {
  el("subject").textContent = fields.subject ?? "(no subject)"
  el("from").textContent = fields.from ?? ""
  el("date").textContent = fields.date
    ? new Date(fields.date).toLocaleString()
    : ""
}

// The document has no scripts and the sandbox blocks its navigation, so
// this shell catches link clicks and asks the host to open the URL
// (ui/open-link).
const forwardLinkClicks = (doc: Document) => {
  doc.addEventListener("click", (event) => {
    const anchor = (event.target as Element | null)?.closest(
      "a[href]",
    ) as HTMLAnchorElement | null
    if (!anchor) return
    // Fragment links stay in-document navigation, which the sandbox allows.
    if (anchor.getAttribute("href")?.startsWith("#")) return
    event.preventDefault()
    // The raw attribute, not the resolved .href: a relative href would
    // resolve against the shell's own URL. Only absolute schemes go out.
    const href = (anchor.getAttribute("href") ?? "").toLowerCase()
    if (FORWARDABLE_HREF_RE.test(href)) {
      app.openLink({ url: anchor.href }).catch(() => {
        // A host without open-link support: nothing to do in the view.
      })
    }
  })
}

const renderBody = (payload: PreviewPayload) => {
  const frame = el("frame") as HTMLIFrameElement
  // A property, not addEventListener: a second result replaces the handler
  // rather than forwarding every click twice.
  frame.onload = () => {
    const doc = frame.contentDocument
    if (!doc) return
    forwardLinkClicks(doc)
    // The email at its natural height; autoResize reports it to the host.
    frame.style.height = `${Math.min(doc.documentElement.scrollHeight + 24, 4000)}px`
  }
  frame.srcdoc = emailDocument(payload.html)
}

const app = new App(
  { name: "imap-mcp-email-viewer", version: "0.1.0" },
  {},
  { autoResize: true },
)

app.addEventListener("toolresult", (result) => {
  const meta = (result._meta ?? {}) as Record<string, unknown>
  const payload = meta[PREVIEW_META_KEY] as PreviewPayload | undefined
  renderHeader((result.structuredContent ?? {}) as HeaderFields)
  if (payload?.html) {
    renderBody(payload)
  } else {
    el("subject").textContent = "No preview data received."
  }
})

app.connect().catch(() => {
  el("subject").textContent = "Could not connect to the host."
})
