// The agent eval: runs `claude -p` with imap-mcp as its only MCP server on
// each case's request, against a freshly seeded throwaway GreenMail, and
// judges the answer or the mailbox state. scripts/eval/README.md is the guide.
//
//   node scripts/eval/run.ts [path/to/dist/index.js] [case ...]
//
// The server defaults to this checkout's build. Prints one line per case and
// then one final line, `result: pass|fail|error calls: <n>`, where n counts
// imap-mcp tool calls across all cases. Exits 0 on pass, 1 on fail, 2 on
// error (the harness, `claude` or the server broke, not the agent).

import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { GREENMAIL, restartGreenMail, seed, type Case } from "./harness.ts"
import archiveNewsletters from "./cases/archive-newsletters.ts"
import forwardInvoice from "./cases/forward-invoice.ts"
import invoiceTotal from "./cases/invoice-total.ts"

const CASES: Case[] = [invoiceTotal, archiveNewsletters, forwardInvoice]

/** Pinned, so call counts compare between runs; EVAL_MODEL overrides it. */
const MODEL = process.env.EVAL_MODEL || "claude-sonnet-5-5"
const MAX_TURNS = 20
const TIMEOUT_MS = 5 * 60 * 1000

type Outcome = "pass" | "fail" | "error"

class HarnessError extends Error {}

/**
 * Every setting the server reads, so none comes from the caller's
 * environment, which `claude` passes on to the servers it starts.
 */
const serverEnv = {
  IMAP_HOST: GREENMAIL.host,
  IMAP_PORT: String(GREENMAIL.imapPort),
  IMAP_USERNAME: GREENMAIL.user,
  IMAP_PASSWORD: GREENMAIL.pass,
  IMAP_USE_SSL: "true",
  IMAP_TLS_REJECT_UNAUTHORIZED: "false",
  SMTP_HOST: GREENMAIL.host,
  SMTP_PORT: String(GREENMAIL.smtpPort),
  SMTP_USERNAME: GREENMAIL.user,
  SMTP_PASSWORD: GREENMAIL.pass,
  SMTP_USE_SSL: "true",
  MCP_ACCESS: "everything",
  MCP_HOST: "127.0.0.1",
  MCP_PORT: "0",
  MCP_PUBLIC_URL: "",
  // SMTP has no setting for GreenMail's self-signed certificate.
  NODE_TLS_REJECT_UNAUTHORIZED: "0",
  NODE_NO_WARNINGS: "1",
}

interface AgentRun {
  answer: string
  calls: number
  /** Why the agent stopped without an answer: out of turns or time. */
  stopped?: string
}

/** Runs the agent on `request` in an empty folder, so no .env or CLAUDE.md applies. */
function runAgent(server: string, request: string): AgentRun {
  const cwd = mkdtempSync(join(tmpdir(), "imap-mcp-eval-"))
  try {
    const config = join(cwd, "mcp.json")
    writeFileSync(
      config,
      JSON.stringify({
        mcpServers: {
          imap: { command: process.execPath, args: [server], env: serverEnv },
        },
      }),
    )
    const run = spawnSync(
      "claude",
      [
        "-p",
        request,
        "--model",
        MODEL,
        "--max-turns",
        String(MAX_TURNS),
        "--output-format",
        "stream-json",
        "--verbose",
        "--strict-mcp-config",
        "--mcp-config",
        config,
        "--tools",
        "",
        "--allowedTools",
        "mcp__imap",
        "--setting-sources",
        "",
        "--disable-slash-commands",
        "--no-session-persistence",
      ],
      { cwd, encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 64 << 20 },
    )
    if (run.error && (run.error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new HarnessError(
        "claude is not installed: the eval needs Claude Code, logged in",
      )
    }
    // A timeout can cut the last line off mid-object.
    const events = run.stdout.split("\n").flatMap((line) => {
      try {
        return line.startsWith("{") ? [JSON.parse(line)] : []
      } catch {
        return []
      }
    })
    const init = events.find((e) => e.type === "system" && e.subtype === "init")
    const imap = init?.mcp_servers?.find(
      (s: { name: string }) => s.name === "imap",
    )
    if (imap?.status !== "connected") {
      throw new HarnessError(
        `imap-mcp did not start (status ${imap?.status ?? "unknown"})\n${run.stderr}`,
      )
    }
    const others = (init.tools as string[]).filter(
      (t) => !t.startsWith("mcp__imap__"),
    )
    if (others.length) {
      throw new HarnessError(
        `the agent had tools besides imap-mcp's: ${others.join(", ")}`,
      )
    }
    let calls = 0
    for (const e of events) {
      if (e.type !== "assistant") continue
      for (const block of e.message?.content ?? []) {
        if (block.type === "tool_use" && block.name.startsWith("mcp__imap__")) {
          calls++
        }
      }
    }
    const result = events.find((e) => e.type === "result")
    if (
      (run.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT"
    ) {
      return { answer: "", calls, stopped: "timed out" }
    }
    if (run.error) throw new HarnessError(`claude failed: ${run.error.message}`)
    if (result?.subtype === "error_max_turns") {
      return { answer: "", calls, stopped: `ran out of ${MAX_TURNS} turns` }
    }
    if (!result || result.is_error) {
      throw new HarnessError(
        `claude failed (exit ${run.status}): ${result?.result ?? run.stderr}`,
      )
    }
    return { answer: String(result.result ?? ""), calls }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

async function runCase(
  server: string,
  c: Case,
): Promise<{ outcome: Outcome; calls: number }> {
  try {
    restartGreenMail()
    await seed(c.mail)
    const agent = runAgent(server, c.request)
    const verdict = agent.stopped
      ? { pass: false, detail: `the agent ${agent.stopped}` }
      : await c.check(agent.answer)
    const outcome = verdict.pass ? "pass" : "fail"
    console.log(`${c.name}: ${outcome}, ${agent.calls} calls`)
    if (!verdict.pass) {
      console.log(`  ${verdict.detail}\n  answer: ${agent.answer.trim()}`)
    }
    return { outcome, calls: agent.calls }
  } catch (error) {
    const message =
      error instanceof HarnessError
        ? error.message
        : error instanceof Error
          ? (error.stack ?? error.message)
          : String(error)
    console.log(`${c.name}: error\n  ${message}`)
    return { outcome: "error", calls: 0 }
  }
}

async function main() {
  const [serverArg, ...names] = process.argv.slice(2)
  const server = resolve(
    serverArg ?? resolve(import.meta.dirname, "../../dist/index.js"),
  )
  const unknown = names.filter((n) => !CASES.some((c) => c.name === n))
  if (!existsSync(server) || unknown.length) {
    console.log(
      unknown.length
        ? `No such case: ${unknown.join(", ")}. Cases: ${CASES.map((c) => c.name).join(", ")}`
        : `No server at ${server}: pass the path to a built dist/index.js`,
    )
    console.log("result: error calls: 0")
    process.exit(2)
  }
  const cases = names.length
    ? CASES.filter((c) => names.includes(c.name))
    : CASES
  const results = []
  for (const c of cases) results.push(await runCase(server, c))
  const outcome: Outcome = results.some((r) => r.outcome === "error")
    ? "error"
    : results.some((r) => r.outcome === "fail")
      ? "fail"
      : "pass"
  const calls = results.reduce((sum, r) => sum + r.calls, 0)
  console.log(`result: ${outcome} calls: ${calls}`)
  process.exit({ pass: 0, fail: 1, error: 2 }[outcome])
}

await main()
