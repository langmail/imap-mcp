// Sanitizes an email's text/html part for the email-viewer iframe, as
// langmail-mcp's src/email-render/sanitize.ts does. The input is written by
// whoever sent the mail: scripts, event handlers, forms and frames go;
// presentational markup (table layouts, inline styles, <style> blocks) stays,
// so tickets and invoices render as their sender laid them out.
//
// Images never load from the sender's servers. Every <img> src goes through
// the caller's resolvers: `cid:` parts to a link on this server's listener,
// remote URLs to its image proxy. An image neither resolves is dropped. Raster
// `data:image/` URIs stay as they are: an inline QR code has that shape.

import sanitizeHtml from "sanitize-html"

export interface EmailHtmlResolvers {
  /** A link to the part with this Content-ID, or null to drop the image. */
  resolveCid: (cid: string) => string | null
  /** A proxied URL for a remote image, or null to drop the image. */
  resolveRemote: (url: string) => string | null
}

// The tag a refused image becomes; not in allowedTags, so sanitize-html
// removes it in the same pass.
const DROP_TAG = "x-dropped-img"

// Raster subtypes only: data:image/svg+xml can carry markup and script.
export const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif)[;,]/iu
// Case-sensitive, matched against the lowercased src: with the `i` and `u`
// flags together, `s` would also match `ſ` (U+017F).
const REMOTE_RE = /^https?:\/\//u

function resolveImgSrc(
  src: string | undefined,
  resolvers: EmailHtmlResolvers,
): string | null {
  if (!src) return null
  if (src.startsWith("cid:")) return resolvers.resolveCid(src.slice(4))
  if (DATA_IMAGE_RE.test(src)) return src
  if (REMOTE_RE.test(src.toLowerCase())) return resolvers.resolveRemote(src)
  return null
}

// Presentational attributes legacy email HTML leans on, allowed on any tag.
const PRESENTATION_ATTRIBUTES = [
  "align",
  "valign",
  "bgcolor",
  "width",
  "height",
  "border",
  "cellpadding",
  "cellspacing",
  "class",
  "dir",
  "lang",
  "style",
]

export const sanitizeEmailHtml = (
  html: string,
  resolvers: EmailHtmlResolvers,
): string =>
  sanitizeHtml(html, {
    allowedAttributes: {
      "*": PRESENTATION_ATTRIBUTES,
      a: [...PRESENTATION_ATTRIBUTES, "href", "name"],
      img: [...PRESENTATION_ATTRIBUTES, "src", "alt"],
      td: [...PRESENTATION_ATTRIBUTES, "colspan", "rowspan"],
      th: [...PRESENTATION_ATTRIBUTES, "colspan", "rowspan"],
    },
    // Links may point anywhere (the iframe sandbox governs navigation);
    // javascript: and data: hrefs go with the scheme filter.
    allowedSchemes: ["http", "https", "mailto", "tel"],
    // Every img src left after the transform is a raster data: URI or a URL
    // minted on this server's listener, which is http by default.
    allowedSchemesByTag: { img: ["http", "https", "data"] },
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags,
      "img",
      "style",
      "center",
      "font",
      "u",
      "big",
      "small",
    ],
    // <style> is needed for real-world layouts. What it could still do is
    // load url(...)s, and the viewer's script-less sandboxed iframe under the
    // host's CSP allows only the origin the template declares.
    allowVulnerableTags: true,
    transformTags: {
      img: (tagName, attribs) => {
        const src = resolveImgSrc(attribs.src, resolvers)
        if (!src) return { attribs: {}, tagName: DROP_TAG }
        return { attribs: { ...attribs, src }, tagName }
      },
    },
  })
