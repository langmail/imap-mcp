import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = fileURLToPath(new URL("..", import.meta.url))

/** The non-test TypeScript under src/, joined into one string. */
function sourceText(): string {
  return readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map((file) => readFileSync(join(root, "src", file), "utf8"))
    .join("\n")
}

describe("AGENTS.md", () => {
  it("names only code symbols and settings that src/ has", () => {
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8")
    const spans = [...agents.matchAll(/`([^`\n]+)`/g)].map((match) => match[1])
    // A class or type, such as `McpServer`, or a setting, such as `IMAP_HOST`.
    const symbols = spans.filter((span) =>
      /^(?:[A-Z][a-z]+[A-Z][A-Za-z]*|[A-Z][A-Z0-9]*_[A-Z0-9_]+)$/.test(span),
    )
    const source = sourceText()
    expect(symbols.filter((symbol) => !source.includes(symbol))).toEqual([])
  })
})

describe("README.md", () => {
  it("names every npm script the CI workflows run in Development", () => {
    const readme = readFileSync(join(root, "README.md"), "utf8")
    const development = readme.split(/^## Development$/m)[1].split(/^## /m)[0]
    const workflows = join(root, ".github", "workflows")
    const commands = readdirSync(workflows)
      .map((file) => readFileSync(join(workflows, file), "utf8"))
      .flatMap((yaml) => [
        ...yaml.matchAll(/\brun: (npm (?:run [\w:-]+|test))$/gm),
      ])
      .map((match) => match[1])
    expect(
      [...new Set(commands)].filter(
        (command) => !new RegExp(`${command}(?![\\w:-])`).test(development),
      ),
    ).toEqual([])
  })
})
