// Sanitizes an email's text/html part for the email-viewer iframe, as
// langmail-mcp's src/email-render/sanitize.ts does. The input is written by
// whoever sent the mail: scripts, event handlers, forms and frames go;
// presentational markup (table layouts, inline styles, <style> blocks) stays,
// so tickets and invoices render as their sender laid them out.
//
// Images never load from the sender's servers, whether or not the host
// enforces the viewer's CSP. Every <img> src, and every CSS url() in a `style`
// attribute or <style> block, goes through the caller's resolvers: `cid:` parts
// to a link on this server's listener, remote URLs to its image proxy. An
// image neither resolves is dropped. Raster `data:image/` URIs stay as they
// are: an inline QR code has that shape. @import rules and @font-face blocks
// are removed, since the proxy passes only images.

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

// CSS from the sender: each url() goes through resolveImgSrc, and whatever it
// refuses becomes `none`. Functions that take an image as a bare string
// (image-set() and kin) become `none`, and @import rules and @font-face
// blocks go.
//
// Escapes are normalized first, so that the text matched here is the text a
// browser tokenizes: an escaped letter, `-`, `_` or non-ASCII character is
// written as itself (`u\72l(` becomes `url(`), and any other escaped
// character as a canonical hex escape (`\28 `), which a browser reads as part
// of a name or string, never as a parenthesis, quote or comment. Comments are
// removed after that, so `u/**/rl(` becomes `url(` too.

// A CSS escape: up to six hex digits and one optional whitespace, an escaped
// newline (a string continuation), any other escaped character, or a lone
// backslash at the end.
const ESCAPE_RE =
  /\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|(\r\n|[\r\n\f])|([\s\S])|$)/giu

function decodeEscape(hex: string | undefined, char: string | undefined) {
  if (hex === undefined) return char ?? ""
  const code = Number.parseInt(hex, 16)
  const valid =
    code !== 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
  return valid ? String.fromCodePoint(code) : "\uFFFD"
}

const normalizeEscapes = (css: string): string =>
  css.replace(
    ESCAPE_RE,
    (_, hex: string | undefined, _newline, char: string | undefined) => {
      const decoded = decodeEscape(hex, char)
      if (decoded === "" || /^[a-z_-]$/iu.test(decoded) || decoded > "\x7f") {
        return decoded
      }
      return `\\${decoded.charCodeAt(0).toString(16)} `
    },
  )

// Replaces each call of a function `nameRe` matches (ending in `\(`, with the
// `g` flag) by `none`, up to its matching parenthesis or the end.
function replaceCalls(css: string, nameRe: RegExp): string {
  let out = ""
  let from = 0
  for (const match of css.matchAll(nameRe)) {
    if (match.index < from) continue
    let depth = 1
    let end = match.index + match[0].length
    while (end < css.length && depth > 0) {
      if (css[end] === "(") depth++
      else if (css[end] === ")") depth--
      end++
    }
    out += css.slice(from, match.index) + "none"
    from = end
  }
  return out + css.slice(from)
}

// Functions that load an image named by a bare string, not only by url();
// `src()` is a url() that takes var(). A vendor prefix stays in front of the
// `none` and voids the declaration.
const STRING_IMAGE_FUNCTIONS_RE =
  /(?<![a-z0-9_])(?:image-set|image|cross-fade|src)\(/giu

// url( and its argument: quoted, or everything up to the next `)`. The
// closing parenthesis is optional: a browser closes an unclosed url().
const URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)?/giu

// Percent-encoded in a URL written back into a quoted url(): none of them
// may end the string or start an escape or a tag.
const URL_UNSAFE_RE = /["'\\<>\r\n\f]/gu

function rewriteUrl(raw: string, resolvers: EmailHtmlResolvers): string {
  const decoded = raw.replace(
    ESCAPE_RE,
    (_, hex: string | undefined, _newline, char: string | undefined) =>
      decodeEscape(hex, char),
  )
  const url = resolveImgSrc(decoded.trim(), resolvers)
  if (!url) return "none"
  const safe = url.replace(
    URL_UNSAFE_RE,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  )
  return `url("${safe}")`
}

export function rewriteCss(css: string, resolvers: EmailHtmlResolvers): string {
  const normalized = normalizeEscapes(css)
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/gu, "")
    // A space, not "": the text either side of a removed rule must not join
    // into a new at-rule name (`@imp@import;ort`).
    .replace(/@import\b[^;]*;?/giu, " ")
    .replace(/@font-face\b[^{}]*(?:\{[^}]*\}?)?/giu, " ")
  return (
    replaceCalls(normalized, STRING_IMAGE_FUNCTIONS_RE)
      .replace(
        URL_RE,
        (
          _,
          double: string | undefined,
          single: string | undefined,
          bare = "",
        ) => rewriteUrl(double ?? single ?? bare, resolvers),
      )
      // A literal `<` could close a <style> block; as an escape it means the
      // same in CSS and is no markup.
      .replaceAll("<", "\\3c ")
  )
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
    // load url(...)s and fonts: rewriteCss sends every url() through the
    // resolvers and drops @import and @font-face, here for <style> blocks and
    // in transformTags for `style` attributes. The host's CSP, which allows
    // only the listener's origin, stays as a second layer.
    allowVulnerableTags: true,
    transformTags: {
      img: (tagName, attribs) => {
        const src = resolveImgSrc(attribs.src, resolvers)
        if (!src) return { attribs: {}, tagName: DROP_TAG }
        return { attribs: { ...attribs, src }, tagName }
      },
      "*": (tagName, attribs) =>
        attribs.style === undefined
          ? { attribs, tagName }
          : {
              attribs: {
                ...attribs,
                style: rewriteCss(attribs.style, resolvers),
              },
              tagName,
            },
    },
  }).replace(
    // sanitize-html passes <style> text through as it is; its output holds
    // no "</style" inside a block, so the lazy match is exactly one block.
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/giu,
    (_, open: string, css: string, close: string) =>
      open + rewriteCss(css, resolvers) + close,
  )
