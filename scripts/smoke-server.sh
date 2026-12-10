#!/bin/sh
# Starts the throwaway GreenMail that `npm run smoke` runs against, replacing
# any one already running: GreenMail keeps mail in memory, so every start is
# an empty mail server. Needs Docker. The CI smoke job in
# .github/workflows/release.yml starts the same image with the same options.
set -eu

name=imap-mcp-smoke
image=greenmail/standalone:2.1.17

docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" \
  -p 127.0.0.1:3993:3993 -p 127.0.0.1:3465:3465 \
  -e GREENMAIL_OPTS="-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=smoke:smoke-pass@localhost,alice:alice-pass@example.com -Dgreenmail.users.login=email" \
  "$image" >/dev/null

for _ in $(seq 1 60); do
  # The IMAP greeting, not only an open port: Docker's proxy accepts
  # connections before GreenMail listens.
  if node -e '
    const s = require("tls").connect({ host: "127.0.0.1", port: 3993, rejectUnauthorized: false })
    s.on("data", (d) => process.exit(d.toString().startsWith("* OK") ? 0 : 1))
    s.setTimeout(2000, () => process.exit(1))
    s.on("error", () => process.exit(1))
    s.on("close", () => process.exit(1))
  ' 2>/dev/null; then
    echo "GreenMail is up: IMAPS on 127.0.0.1:3993, SMTPS on 127.0.0.1:3465"
    exit 0
  fi
  sleep 1
done
docker logs "$name" >&2 || true
echo "GreenMail did not start within 60 seconds" >&2
exit 1
