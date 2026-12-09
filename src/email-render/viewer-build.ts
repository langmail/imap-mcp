// Bundles the email viewer (viewer/email-viewer + the ext-apps App SDK) into
// one self-contained HTML document with esbuild, a devDependency.
//
// `npm run build` runs this module as a script, which writes the document
// next to it as email-viewer.html in dist, so the package needs no bundler.
// From source (tests), viewer-resource.ts calls it at first use.

import { existsSync, realpathSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"

/** The prebuilt document's file, next to the compiled module. */
export const VIEWER_HTML_FILE = fileURLToPath(
  new URL("./email-viewer.html", import.meta.url),
)

// The shell the bundled script fills in. Colors that hold on light and dark
// hosts; the email itself renders on white inside the nested iframe.
const shell = (script: string): string =>
  `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; }
  body { font: 14px/1.5 ui-sans-serif, system-ui, sans-serif; }
  #header { padding: 12px 16px 10px; border-bottom: 1px solid rgba(128,128,128,.35); }
  #subject { font-weight: 600; font-size: 15px; margin-bottom: 2px; }
  #from, #date { font-size: 12.5px; opacity: .75; }
  #frame { display: block; width: 100%; border: 0; background: #fff; }
</style>
</head>
<body>
<div id="header"><div id="subject"></div><div id="from"></div><div id="date"></div></div>
<iframe id="frame" sandbox="allow-same-origin" referrerpolicy="no-referrer" title="Email"></iframe>
<script type="module">${script}</script>
</body>
</html>
`

/** The view's entry: the TypeScript source, or its compiled JS in dist. */
function entryPoint(): string {
  const ts = fileURLToPath(new URL("./viewer/email-viewer.ts", import.meta.url))
  return existsSync(ts)
    ? ts
    : fileURLToPath(new URL("./viewer/email-viewer.js", import.meta.url))
}

export async function buildViewerHtml(): Promise<string> {
  const { build } = await import("esbuild")
  const result = await build({
    entryPoints: [entryPoint()],
    bundle: true,
    format: "esm",
    minify: true,
    platform: "browser",
    write: false,
    logLevel: "silent",
  })
  const js = result.outputFiles[0].text
  // "</script>" inside a string literal would end the inline tag.
  return shell(js.replaceAll("</script>", "<\\/script>"))
}

// Run as a script by `npm run build`, never on import.
const script = process.argv[1]
if (script && realpathSync(script) === fileURLToPath(import.meta.url)) {
  await writeFile(VIEWER_HTML_FILE, await buildViewerHtml())
}
