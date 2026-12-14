# Agent eval

Checks that an agent given a user's mail request finds the right mail and
does the right thing with it, and counts the imap-mcp tool calls it took.

## Running it

It needs Docker and Claude Code (`claude`), logged in. Each case restarts the
throwaway GreenMail (`scripts/smoke-server.sh`) empty, seeds it, and runs
`claude -p` on the case's request with imap-mcp as its only MCP server and no
other tools.

```bash
npm run eval                                   # this checkout's build, every case
node scripts/eval/run.ts <path/to/dist/index.js> [case ...]
```

To compare a branch with `main`, build `main` in a worktree and run this
checkout's script against both builds:

```bash
git worktree add ../imap-mcp-main origin/main
(cd ../imap-mcp-main && npm ci && npm run build)
node scripts/eval/run.ts ../imap-mcp-main/dist/index.js
npm run build && node scripts/eval/run.ts dist/index.js
```

Each run prints a line per case and ends with one final line,
`result: pass|fail|error calls: <n>`. `fail` means the agent got a case wrong,
ran out of turns or time; `error` means the harness, `claude` or the server
broke. The model is pinned in `run.ts` so call counts compare; `EVAL_MODEL`
overrides it.

## Adding a case

Add `cases/<name>.ts` exporting a `Case` (`harness.ts`) and list it in `CASES`
in `run.ts`:

- `request`: what the user types, in their words, never naming a tool.
- `mail`: the mailbox before the agent starts. Put the right mail among
  look-alikes (same sender, same kind of mail, other dates), dated relative to
  now. Senders are invented, on `example.com`, `example.org` or `example.net`.
- `check`: for a question, look for the expected fact in the answer and for
  the distractors' facts not being there; for a change, read the mailbox over
  IMAP (`mailbox()`) and ignore what the agent says.

## What an eval never reaches

Only the GreenMail that `scripts/smoke-server.sh` starts on this machine: its
account is fixed in `harness.ts`, and the server gets every setting explicitly
and runs in an empty folder, so no `.env`, exported setting or real mailbox
is ever used. The eval never runs in CI, so pull requests spend no tokens.
