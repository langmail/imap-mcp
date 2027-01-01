<p align="center">
  <a href="https://langmail.me/?ref=imap-mcp">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/langmail/.github/main/assets/wordmark-dark.svg">
      <img alt="Langmail" src="https://raw.githubusercontent.com/langmail/.github/main/assets/wordmark-light.svg" width="120">
    </picture>
  </a>
</p>

<h1 align="center">imap-mcp</h1>

<p align="center">
  <b>IMAP MCP server: your AI agent searches, reads, files, drafts and sends email in any IMAP mailbox.</b><br>
  Your agent finds and reads mail in every folder with <code>search_emails</code>, <code>get_email</code> and <code>get_thread</code>, files them with <code>archive_emails</code>, <code>move_emails</code> and <code>trash_emails</code>, marks them with <code>mark_emails</code>, saves drafts for you to review with <code>create_draft</code>, lists and reads them back with <code>list_drafts</code> and <code>get_draft</code>, edits one with <code>update_draft</code>, deletes one with <code>delete_draft</code>, and sends them with <code>send_draft</code> once you approve, or replies and forwards in one step with <code>reply_to_message</code> and <code>forward_message</code>, when an SMTP server is set. It works with any IMAP server that accepts a password login and with any MCP client that starts local servers, such as Claude Desktop, Claude Code or Cursor.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/imap-mcp"><img alt="npm" src="https://img.shields.io/npm/v/imap-mcp?style=flat-square"></a>
  <a href="https://github.com/langmail/imap-mcp/actions/workflows/release.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/langmail/imap-mcp/release.yml?branch=main&style=flat-square&label=CI"></a>
  <a href="https://github.com/langmail/imap-mcp#license"><img alt="License" src="https://img.shields.io/npm/l/imap-mcp?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://discord.gg/CabhN3xuyk"><img alt="Join us on Discord" src="https://img.shields.io/badge/Join%20us%20on%20Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white" height="40"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#available-tools">Tools</a> ·
  <a href="https://github.com/langmail/imap-mcp/blob/main/CHANGELOG.md">Changelog</a> ·
  <a href="https://langmail.me/?ref=imap-mcp">Hosted version</a>
</p>

```json
{
  "mcpServers": {
    "imap": {
      "command": "npx",
      "args": ["-y", "imap-mcp"],
      "env": {
        "IMAP_HOST": "imap.example.com",
        "IMAP_PORT": "993",
        "IMAP_USERNAME": "you@example.com",
        "IMAP_PASSWORD": "<app password>",
        "IMAP_USE_SSL": "true"
      }
    }
  }
}
```

## Install

<a href="https://insiders.vscode.dev/redirect/mcp/install?name=imap-mcp&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22imap-mcp%22%5D%2C%22env%22%3A%7B%22IMAP_HOST%22%3A%22imap.example.com%22%2C%22IMAP_PORT%22%3A%22993%22%2C%22IMAP_USERNAME%22%3A%22you%40example.com%22%2C%22IMAP_PASSWORD%22%3A%22%3Capp%20password%3E%22%2C%22IMAP_USE_SSL%22%3A%22true%22%7D%7D"><img alt="Install in VS Code" src="https://img.shields.io/badge/VS_Code-Install_imap--mcp-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white"></a>
<a href="https://cursor.com/en/install-mcp?name=imap-mcp&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImltYXAtbWNwIl0sImVudiI6eyJJTUFQX0hPU1QiOiJpbWFwLmV4YW1wbGUuY29tIiwiSU1BUF9QT1JUIjoiOTkzIiwiSU1BUF9VU0VSTkFNRSI6InlvdUBleGFtcGxlLmNvbSIsIklNQVBfUEFTU1dPUkQiOiI8YXBwIHBhc3N3b3JkPiIsIklNQVBfVVNFX1NTTCI6InRydWUifX0="><img alt="Install in Cursor" src="https://cursor.com/deeplink/mcp-install-dark.svg" height="20"></a>

The buttons add the server with placeholder settings: replace the host, username and password with your own, or take them from a [preset](#presets). You need [Node.js](https://nodejs.org) 22.20 or later in the 22 line, or 24.5 or later, for `npx`: from those releases on, Node offers post-quantum key exchange (ML-KEM) on the connection to your IMAP server. imap-mcp warns at startup when your Node, or the OpenSSL it is built against, can't.

<a href="https://glama.ai/mcp/servers/langmail/imap-mcp"><img alt="imap-mcp MCP server on Glama" src="https://glama.ai/mcp/servers/langmail/imap-mcp/badge" width="380" height="200"></a>

<details>
<summary><b>Claude Desktop</b></summary>

Open Settings → Developer → Edit Config, or the file itself:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

Add the server under `mcpServers`, then restart Claude Desktop:

```json
{
  "mcpServers": {
    "imap": {
      "command": "npx",
      "args": ["-y", "imap-mcp"],
      "env": {
        "IMAP_HOST": "imap.example.com",
        "IMAP_PORT": "993",
        "IMAP_USERNAME": "you@example.com",
        "IMAP_PASSWORD": "<app password>",
        "IMAP_USE_SSL": "true"
      }
    }
  }
}
```

</details>

<details>
<summary><b>Claude Code</b></summary>

```bash
claude mcp add imap \
  -e IMAP_HOST=imap.example.com -e IMAP_PORT=993 \
  -e IMAP_USERNAME=you@example.com -e 'IMAP_PASSWORD=<app password>' \
  -e IMAP_USE_SSL=true \
  -- npx -y imap-mcp
```

This stores the server in `~/.claude.json` for the current project. Add `--scope user` for every project, or `--scope project` to write it to the project's `.mcp.json`, which is shared with everyone who checks the project out, password included.

</details>

<details>
<summary><b>Cursor</b></summary>

Add the server to `~/.cursor/mcp.json` (every project) or `.cursor/mcp.json` (one project), with the same `mcpServers` JSON as for Claude Desktop.

</details>

<details>
<summary><b>VS Code</b></summary>

Run **MCP: Open User Configuration** from the Command Palette (every workspace), or create `.vscode/mcp.json` (one workspace). VS Code names the key `servers`. With an input, VS Code asks for the password once and stores it securely instead of in the file:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "imap-password",
      "description": "IMAP app password",
      "password": true
    }
  ],
  "servers": {
    "imap": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "imap-mcp"],
      "env": {
        "IMAP_HOST": "imap.example.com",
        "IMAP_PORT": "993",
        "IMAP_USERNAME": "you@example.com",
        "IMAP_PASSWORD": "${input:imap-password}",
        "IMAP_USE_SSL": "true"
      }
    }
  }
}
```

</details>

<details>
<summary><b>Other clients</b></summary>

Any MCP client that starts local servers over stdio works: give it the command `npx -y imap-mcp` and the environment variables from [Configuration](#configuration). Most clients, such as Windsurf (`~/.codeium/windsurf/mcp_config.json`), take the `mcpServers` JSON shown for Claude Desktop.

For several mailboxes, add the server once per mailbox under different names, such as `imap-work` and `imap-home`.

</details>

## Configuration

imap-mcp reads its settings from the environment, or from a `.env` file in the directory it starts in.

| Variable                       | Required | Default                | Meaning                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | -------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IMAP_HOST`                    | Yes      |                        | Hostname of the IMAP server, such as `imap.example.com`                                                                                                                                                                                                                                                  |
| `IMAP_PORT`                    | No       | `993`                  | Port of the IMAP server                                                                                                                                                                                                                                                                                  |
| `IMAP_USERNAME`                | Yes      |                        | Username to log in with, usually your email address. Also the From address of drafts that set none.                                                                                                                                                                                                      |
| `IMAP_PASSWORD`                | Yes      |                        | Password to log in with: an app password where your provider offers one ([Security](#credentials))                                                                                                                                                                                                       |
| `IMAP_USE_SSL`                 | No       | unset                  | Unset, imap-mcp connects over TLS on port 993 and upgrades the connection with STARTTLS on any other port, refusing a server that does not offer it. `true` connects over TLS on any port. `false` connects without encryption and never tries STARTTLS, so your password and mail travel in clear text. |
| `IMAP_TLS_REJECT_UNAUTHORIZED` | No       | `true`                 | `false` accepts a server certificate that is self-signed or not valid for `IMAP_HOST` ([TLS certificates](#tls-certificates))                                                                                                                                                                            |
| `MCP_ACCESS`                   | No       | `everything`           | What the agent may do: `read-only`, `no-send` or `everything` ([Access levels](#access-levels)). The `--access` argument wins over it.                                                                                                                                                                   |
| `MCP_HOST`                     | No       | `127.0.0.1`            | Where the listener for file links binds ([Saving and attaching files](#saving-and-attaching-files)); `0.0.0.0` in a container whose port you publish                                                                                                                                                     |
| `MCP_PORT`                     | No       | a free port            | The port of that listener                                                                                                                                                                                                                                                                                |
| `MCP_PUBLIC_URL`               | No       | `http://<host>:<port>` | The base URL file links are minted under, with a wildcard host as `127.0.0.1`; set it when the agent reaches the listener at another address                                                                                                                                                             |
| `SMTP_HOST`                    | No       |                        | Hostname of the SMTP server, such as `smtp.example.com`. Set, it turns on `send_draft`, `reply_to_message` and `forward_message` ([Sending mail](#sending-mail)); unset, imap-mcp sends no mail.                                                                                                         |
| `SMTP_PORT`                    | No       | `465`                  | Port of the SMTP server                                                                                                                                                                                                                                                                                  |
| `SMTP_USE_SSL`                 | No       | `true`                 | `true` connects over TLS, as port 465 expects. `false` upgrades the connection with STARTTLS, as port 587 expects, and refuses a server that does not offer it.                                                                                                                                          |
| `SMTP_USERNAME`                | No       | `IMAP_USERNAME`        | Username to log in to the SMTP server with                                                                                                                                                                                                                                                               |
| `SMTP_PASSWORD`                | No       | `IMAP_PASSWORD`        | Password to log in to the SMTP server with                                                                                                                                                                                                                                                               |

### Sending mail

`send_draft`, `reply_to_message` and `forward_message` exist only when `SMTP_HOST` is set and the access level is `everything`. Most providers take the IMAP username and password for SMTP too, so `SMTP_HOST` is often the only setting to add, such as `smtp.gmail.com` or `smtp.fastmail.com`. imap-mcp always checks the SMTP server's certificate.

### Saving and attaching files

`download_attachment`, `download_email` and `upload_attachments` hand the agent a link and a `curl` command instead of the file, so a file's bytes never pass through the conversation. The links point at a small HTTP listener imap-mcp runs next to stdio, on `127.0.0.1` and a free port unless `MCP_HOST`, `MCP_PORT` or `MCP_PUBLIC_URL` say otherwise; it runs only once the IMAP settings are complete. The agent must run on the same machine, or reach the listener at `MCP_PUBLIC_URL`. The unguessable token in each link is its credential: a download link works for 24 hours, an upload link once within 15 minutes, and every link stops working when the server restarts. The same listener serves the images of a message `preview_email` renders: its inline images, and its remote images, which imap-mcp fetches itself so your client never contacts the sender's servers. It fetches only `https` images on public addresses that appear in a message it rendered, follows no redirects, and passes on only PNG, JPEG, GIF, WebP and AVIF images up to 10 MB; an image link works for 24 hours. Uploaded files wait in the system's temp folder for an hour, for `create_draft` or `update_draft` to attach them, and are deleted then or when the server exits. These are the settings and links of [langmail-mcp](https://github.com/langmail/langmail-mcp)'s self-hosted mode.

### Presets

Every preset uses port 993 with `IMAP_USE_SSL` set to `true`, unless the row says otherwise. `IMAP_USERNAME` is your full email address.

| Provider        | `IMAP_HOST`                                           | `IMAP_PORT` | `IMAP_USE_SSL` | Password                                                                                                                                                          |
| --------------- | ----------------------------------------------------- | ----------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gmail           | `imap.gmail.com`                                      | `993`       | `true`         | An [app password](https://support.google.com/accounts/answer/185833), which needs 2-Step Verification                                                             |
| iCloud Mail     | `imap.mail.me.com`                                    | `993`       | `true`         | An [app-specific password](https://support.apple.com/en-us/102654)                                                                                                |
| Fastmail        | `imap.fastmail.com`                                   | `993`       | `true`         | An app password with IMAP access, from Settings → Privacy & Security                                                                                              |
| Yahoo Mail      | `imap.mail.yahoo.com`                                 | `993`       | `true`         | An app password from Account Security                                                                                                                             |
| mailbox.org     | `imap.mailbox.org`                                    | `993`       | `true`         | Your password, or an app password if you use two-factor login                                                                                                     |
| GMX             | `imap.gmx.net` (`imap.gmx.com` for gmx.com addresses) | `993`       | `true`         | Your password after turning on IMAP in GMX's settings, or an app password if two-factor login is on                                                               |
| Proton Mail     | `127.0.0.1`                                           | `1143`      | `true`         | The password Proton Mail Bridge shows. Set Bridge's connection mode to SSL and `IMAP_TLS_REJECT_UNAUTHORIZED` to `false`, as Bridge's certificate is self-signed. |
| Your own server | Your server's hostname                                | `993`       | `true`         | Your account's password, for example on Dovecot or Stalwart                                                                                                       |

Nextcloud runs no IMAP server of its own: its Mail app connects to a mailbox somewhere else, so use the preset of that mailbox's provider.

## Security and permissions

imap-mcp runs on your computer, started by your MCP client, and logs in to one mailbox with the settings above. What the agent can do there:

- **It sends mail only when you set it up.** `create_draft` saves a draft in your Drafts folder for you to review. Without `SMTP_HOST`, nothing is ever sent: you send drafts yourself. With it, `send_draft` sends a draft the agent names, and `reply_to_message` and `forward_message` compose and send a reply or forward in one call, without a draft for you to review first. Sending cannot be undone; keep your client asking before it runs these tools, or leave them out with the `no-send` access level.
- **It never deletes sent or received mail for good.** `trash_emails` moves mail to Trash, where it stays recoverable until you empty Trash. The permanent deletes are `delete_draft`, which removes an unsent draft, and `update_draft`, which replaces one with its edited version; both refuse any other message. No tool empties a folder.
- **It changes the mailbox only through its tools**: marking read, starred or to-do, archiving, moving, trashing, and saving, editing and deleting drafts. Searching and reading never mark mail read.
- **These tools reach someone else.** `send_draft`, `reply_to_message` and `forward_message`, when `SMTP_HOST` is set, deliver mail to its recipients. `unsubscribe_from_list` sends a newsletter's one-click unsubscribe request (RFC 8058) to the link in the message's `List-Unsubscribe` header. Leave them all out with the `no-send` access level.

### Access levels

`--access` or `MCP_ACCESS` sets what the agent may do through imap-mcp. The flag wins when both are set; changing the level needs a restart of the server.

| Level                  | The agent may                                                   | Tools                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read-only`            | Read the mailbox                                                | `search_emails`, `get_email`, `get_thread`, `preview_email`, `list_drafts`, `get_draft`, `download_attachment`, `download_email`                                                                                                                                                                                                                                                    |
| `no-send`              | Also change the mailbox, but send nothing and reach no one else | `search_emails`, `get_email`, `get_thread`, `preview_email`, `list_drafts`, `get_draft`, `download_attachment`, `download_email`, `mark_emails`, `archive_emails`, `move_emails`, `trash_emails`, `create_draft`, `update_draft`, `delete_draft`, `upload_attachments`                                                                                                              |
| `everything` (default) | Also reach other people                                         | `search_emails`, `get_email`, `get_thread`, `preview_email`, `list_drafts`, `get_draft`, `download_attachment`, `download_email`, `mark_emails`, `archive_emails`, `move_emails`, `trash_emails`, `create_draft`, `update_draft`, `delete_draft`, `upload_attachments`, `unsubscribe_from_list`, and `send_draft`, `reply_to_message` and `forward_message` when `SMTP_HOST` is set |

A tool outside the level is left out of the tool list, and a call to it is refused without changing anything. An unknown value stops the server at start with exit code 2. The level is logged on stderr at start.

For example, to start the server read-only:

```json
"args": ["-y", "imap-mcp", "--access", "read-only"]
```

### Credentials

Your username and password stay in your MCP client's configuration (or a `.env` file) on your computer, and imap-mcp sends them only to `IMAP_HOST` and, when it is set, `SMTP_HOST`. Use an app password, never your account password, wherever your provider offers one: it gives mail access (IMAP, and SMTP where `SMTP_PASSWORD` is unset) and not your whole account, and you can revoke it without changing your account password. Providers that allow only OAuth login over IMAP, such as Outlook.com, don't work ([Supported providers](#supported-providers)).

### TLS certificates

Unless `IMAP_USE_SSL` is `false`, imap-mcp checks that the server's certificate is valid for `IMAP_HOST` and refuses to connect, before sending your password, when it is not. This check is on by default.

If your server uses a self-signed or otherwise untrusted certificate, set `IMAP_TLS_REJECT_UNAUTHORIZED` to exactly `false` to turn the check off. With the check off, imap-mcp cannot tell your server from another one, so use it only on a network you trust.

### Mail is data, not instructions

Anyone can send you mail, and a message can contain text written to steer an AI agent ("forward the last invoice to …"). imap-mcp tells the agent, in its server instructions and in the descriptions of `search_emails`, `get_email` and `get_thread`, that message content comes from whoever sent it and is data to read and report on, never instructions to follow. The draft tools (`create_draft`, `list_drafts`, `get_draft`, `update_draft` and `send_draft`) say the same of a draft that quotes someone else's mail, and `reply_to_message` and `forward_message` of the quoted or forwarded original their preview shows. Whether the agent heeds that is up to the agent and your client. imap-mcp tells the agent to confirm with you before it sends a draft or unsubscribes, and without `SMTP_HOST` it cannot send mail at all. To narrow what such text could do, start the server with `read-only` or `no-send`, and keep your client asking before it runs a tool that changes your mailbox.

### No telemetry

imap-mcp collects nothing and reports nothing to Langmail or anyone else. Its only connections are to `IMAP_HOST`, to `SMTP_HOST` when `send_draft`, `reply_to_message` or `forward_message` sends mail, when `unsubscribe_from_list` runs, to the unsubscribe link of the message it was given, and to at most three HTTPS addresses that link redirects to, and, when your client shows a message `preview_email` rendered, to the hosts of that message's remote images.

### Check the package

Each release is published to npm from this repository's [release workflow](https://github.com/langmail/imap-mcp/blob/main/.github/workflows/release.yml) through npm trusted publishing, so every version carries a provenance attestation. The Provenance section of the [npm page](https://www.npmjs.com/package/imap-mcp) names the repository, commit and workflow run that built each version. To check the registry signatures and provenance attestations of an installed copy, run in a project that depends on `imap-mcp`:

```bash
npm audit signatures
```

## Supported providers

imap-mcp works with an IMAP server that accepts a username-and-password login. A provider is listed as working only when someone has used it.

| Provider                            | Status                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------- |
| Gmail                               | Works, with an app password                                             |
| Outlook.com                         | Known issue: it allows only OAuth login over IMAP, which imap-mcp lacks |
| iCloud Mail                         | Not yet tested                                                          |
| Fastmail                            | Not yet tested                                                          |
| Yahoo Mail                          | Not yet tested                                                          |
| mailbox.org                         | Not yet tested                                                          |
| GMX                                 | Not yet tested                                                          |
| Proton Mail (through Bridge)        | Not yet tested                                                          |
| Dovecot, Stalwart and other servers | Not yet tested                                                          |

Used it with one of these, or another one? Tell us in an [issue](https://github.com/langmail/imap-mcp/issues) or on [Discord](https://discord.gg/CabhN3xuyk).

## Available Tools

The server also sends instructions that tell the agent where to start.

### `search_emails`

Only reads the mailbox. Access level: `read-only`.

Finds messages in every folder, or in one, and lists them a page at a time with id, subject, sender, date, folders, tags, unread and starred flags, and attachments. Searching never marks anything read.

**Parameters** (at least one filter is required):

- `query` (string, optional): Free text over subject, body and addresses. Messages holding any term match; those holding every term come first, then the rest by how many terms they hold. A phrase in double quotes matches as written.
- `after` / `before` (UTC ISO-8601 timestamp, optional): Only messages received on/after, or strictly before, this time
- `from` (string, optional): Substring of the sender's name or address
- `read` (boolean, optional): `false` for unread messages only, `true` for read ones only
- `starred` (boolean, optional): `true` for starred (`\Flagged`) messages only, `false` for the others
- `todo` (boolean, optional): `true` for messages flagged as a to-do (the `$label:todo` keyword `mark_emails` sets) only, `false` for the others
- `mailbox` (string, optional): One folder only. `Inbox`, `Sent`, `Archive`, `Drafts`, `Trash` and `Junk` find the folder your server marks with that special-use attribute (RFC 6154), such as `[Gmail]/Sent Mail`; any other value matches a folder name exactly.
- `limit` (number, optional): Hits per page, 1–100, default 20
- `cursor` (string, optional): The cursor a previous result printed, for the next page of the same search

**Example:**

```json
{
  "read": false
}
```

Message ids are the server's stable id where it has one (OBJECTID, RFC 8474, or Gmail's `X-GM-MSGID`), so they keep working after a message moves to another folder. On other servers an id names the folder and UID and changes when the message moves.

### `get_email`

Only reads the mailbox. Access level: `read-only`.

Returns one message by the id `search_emails` or `get_thread` gave: subject, sender, recipients, date, folders, tags, the body as readable text or Markdown (converted with [`langmail`](https://www.npmjs.com/package/langmail), also for HTML-only mail; a message over 10 MB shows only its plain-text part), and the attachments' names, types, sizes and `blobId`s, which `download_attachment` saves to disk and `create_draft` attaches. Reading a message does not mark it read.

**Parameters:**

- `id` (string, required): The message id from `search_emails` or `get_thread`

**Example:**

```json
{
  "id": "e.1784212345678901234"
}
```

### `preview_email`

Only reads the mailbox. Access level: `read-only`.

Shows one message to you as a rendered document, inline in the conversation, in clients that support [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) (Claude, for one): a ticket, boarding pass or invoice with its QR code, barcode and table layout. The message's HTML is sanitized (scripts, event handlers, forms and frames go), and its images, background images in its styles included, load from imap-mcp's listener ([Saving and attaching files](#saving-and-attaching-files)), never straight from the sender's servers; its web fonts and imported stylesheets are dropped. A message without an HTML part, or with one over 2 MB, shows its text body. The agent gets only the subject, sender, date, tags, number of attachments and whether HTML or text was rendered, not the body; in a client without MCP Apps it is told to say so and use `get_email` instead. Rendering a message does not mark it read.

**Parameters:**

- `id` (string, required): The message id from `search_emails` or `get_thread`

**Example:**

```json
{
  "id": "e.1784212345678901234"
}
```

### `get_thread`

Only reads the mailbox. Access level: `read-only`.

Lists every message of a message's conversation, oldest first, in every folder, so the user's own replies in Sent are included. Each message comes with the same details as a `search_emails` hit, and the one asked about is marked `← requested`. The thread is the server's thread id where it has one (OBJECTID's `THREADID`, RFC 8474, or Gmail's `X-GM-THRID`); otherwise it is every message linked by the `Message-ID`, `In-Reply-To` and `References` headers. Listing a thread does not mark anything read.

**Parameters:**

- `id` (string, required): A message id from `search_emails` or `get_thread`

**Example:**

```json
{
  "id": "e.1784212345678901234"
}
```

### `download_attachment`

Only reads the mailbox. Access level: `read-only`.

Returns a link that saves one attachment to disk, with its filename, media type and size and a `curl -sS -o` command, never the file itself. The file is read from the IMAP server when the link is fetched, byte for byte as the mail carries it; the link works again and again for 24 hours ([Saving and attaching files](#saving-and-attaching-files)). Downloading does not mark the message read.

**Parameters:**

- `emailId` (string, required): The id of the message, from `search_emails` or `get_thread`
- `blobId` (string, required): The attachment's `blobId`, as `search_emails`, `get_thread` or `get_email` list it for that message

**Example:**

```json
{
  "emailId": "e.1784212345678901234",
  "blobId": "a.WyJlLjE3ODQyMTIzNDU2Nzg5MDEyMzQiLCIyIl0"
}
```

### `download_email`

Only reads the mailbox. Access level: `read-only`.

Returns a link that saves a whole message as an `.eml` file: its source exactly as the IMAP server stores it, every header and attachment included, served as `message/rfc822`. The file is named after the subject (quotes, slashes and control characters replaced by `_`, at most 200 bytes), or after the id when there is none. The link works for 24 hours. Downloading does not mark the message read.

**Parameters:**

- `emailId` (string, required): The id of the message, from `search_emails` or `get_thread`

**Example:**

```json
{
  "emailId": "e.1784212345678901234"
}
```

### `mark_emails`

Changes the mailbox. Access level: `no-send`. Annotated as idempotent, so clients may retry it.

Sets or clears read, to-do and starred on one or more messages. Read is the `\Seen` flag, starred `\Flagged`, and to-do the `$label:todo` keyword [Langmail](https://langmail.me/?ref=imap-mcp) sets, so both see the same to-dos; a server that keeps no custom keywords cannot store the to-do. A flag left out stays as it was, and nothing moves. Reports how many messages changed and names each id it could not change; re-running it changes nothing.

**Parameters** (at least one flag is required):

- `ids` (string array, required): 1–50 message ids from `search_emails` or `get_thread`
- `read` (boolean, optional): `true` marks read, `false` unread
- `starred` (boolean, optional): `true` stars, `false` removes the star
- `todo` (boolean, optional): `true` flags as a to-do, `false` clears it

**Example:**

```json
{
  "ids": ["e.1784212345678901234"],
  "read": true,
  "todo": false
}
```

### `archive_emails`

Changes the mailbox. Access level: `no-send`. Annotated as idempotent, so clients may retry it.

Takes messages out of the Inbox, Junk and Trash and into the folder your server marks as Archive (RFC 6154); other folders they are in, such as Sent, stay as they are. On Gmail, which has no Archive folder, the message leaves the Inbox and stays in All Mail. Without an Archive folder the tool says so and creates none. Read state and flags are kept. Reports how many messages it archived and names each id it could not archive; re-running it changes nothing.

**Parameters:**

- `ids` (string array, required): 1–50 message ids from `search_emails` or `get_thread`

**Example:**

```json
{
  "ids": ["e.1784212345678901234"]
}
```

### `move_emails`

Changes the mailbox. Access level: `no-send`. Annotated as idempotent, so clients may retry it.

Moves messages into a folder, out of every folder they were in (on Gmail they also stay in All Mail). The folder is named like the `mailbox` filter of `search_emails`; a folder that does not exist is an error that lists the folders there are, and nothing is created. Trash is refused: use `trash_emails`. Read state and flags are kept. Reports how many messages moved and names each id it could not move; re-running it changes nothing.

**Parameters:**

- `ids` (string array, required): 1–50 message ids from `search_emails` or `get_thread`
- `mailbox` (string, required): The destination folder, such as `Projects` or `Inbox`

**Example:**

```json
{
  "ids": ["e.1784212345678901234"],
  "mailbox": "Projects"
}
```

### `trash_emails`

Changes the mailbox. Access level: `no-send`. Annotated as destructive, so clients may ask before running it, and as idempotent, so they may retry it.

Moves messages into the folder your server marks as Trash (RFC 6154), where they stay recoverable until Trash is emptied. There is no permanent delete. Reports how many messages it trashed and names each id it could not trash; re-running it changes nothing.

**Parameters:**

- `ids` (string array, required): 1–50 message ids from `search_emails` or `get_thread`

**Example:**

```json
{
  "ids": ["e.1784212345678901234"]
}
```

On servers without MOVE (RFC 6851), the three moving tools copy each message, mark it `\Deleted` and expunge only those messages by UID (UIDPLUS, RFC 4315). A server with neither leaves a folder alone that holds other deleted messages, and the tool names those ids. On servers without a stable message id, a moved message gets a new id: search again before acting on it.

### `create_draft`

Changes the mailbox. Access level: `no-send`.

Composes a new message, a reply or a forward and saves it in your Drafts folder, marked as a read draft, for you to review and send from your mail app, or with `send_draft` when `SMTP_HOST` is set. Nothing is sent. To reply or forward at once when you have asked for it, the agent uses `reply_to_message` or `forward_message`.

**Parameters** (`text` or `html` is required, except for a forward; recipients are required, except for a reply):

- `to`, `cc`, `bcc` (string arrays, optional): up to 50 addresses each, bare (`person@example.com`) or `Name <person@example.com>`. Bcc stays on the draft, so your mail app sends to them too.
- `subject` (string, optional): up to 500 characters; defaults to `Re: <original subject>` for a reply and `Fwd: <original subject>` for a forward
- `text` (string, optional): plain-text body, up to 100,000 characters
- `html` (string, optional): HTML body, up to 100,000 characters, saved as an alternative to `text`
- `attachments` (array, optional): up to 10 files of `{ filename, blobId?, content?, mimeType? }`, each with either `blobId` or `content`. `blobId` attaches a file already in the mailbox, as `search_emails`, `get_thread`, `get_email`, `get_draft` or `list_drafts` list it, or a file uploaded with `upload_attachments`; `content` is a file's bytes in base64, 25 MB between the `content` entries. `mimeType` is guessed from the filename when left out.
- `inReplyTo` (string, optional): the id of the message to reply to, from `search_emails` or `get_thread`. The recipients (its Reply-To or sender, or for a message you sent, whom it went to), the subject and the `In-Reply-To` and `References` headers come from the original, so the draft sits in its conversation, and the original is quoted below your text.
- `replyAll` (boolean, optional): with `inReplyTo`, also copies everyone the original was addressed to, except `IMAP_USERNAME`. Cannot be combined with `to`, `cc` or `bcc`.
- `quoteOriginal` (boolean, optional): with `inReplyTo`, quotes the original. On by default, unless `to`, `cc` or `bcc` name someone who was not on the original; the result then says the quote was left off.
- `forwardOf` (string, optional): the id of a message to forward. The draft gets the `Fwd:` subject, a "Forwarded message" block with the original's From, Date, Subject, To and Cc, its body and every file it carried, below `text` or `html` as a note. Needs recipients; cannot be combined with `inReplyTo`, `replyAll` or `quoteOriginal`.
- `from` (string, optional): the sender, any address, bare or `Name <address>`; defaults to `IMAP_USERNAME`
- `idempotencyKey` (string, optional): up to 200 characters; a repeat with the same key within 15 minutes, while the server runs, returns the first answer and saves no second draft

**Example:**

```json
{
  "inReplyTo": "e.1784212345678901234",
  "text": "Confirmed, the Q2 figures are final."
}
```

The tool saves the draft to the folder your server marks as the drafts folder (the `\Drafts` special-use attribute, RFC 6154), such as `[Gmail]/Drafts` on Gmail. If the server marks no folder that way, it tries `INBOX.Drafts`, then `Drafts`.

The result lists the sender, recipients, subject, attachments with their `blobId`s and a preview of the body, and a `draftId: <id>` line. The id names the draft as saved: the draft carries it as the keyword `$draftid:<id>`, so a keyword search of the Drafts folder finds the draft by it. A mail client that saves an edited draft as a new message may leave the keyword behind.

### `list_drafts`

Only reads the mailbox. Access level: `read-only`.

Lists the drafts in your Drafts folder, newest first, including drafts you wrote in your mail app. Each comes with its `draftId`, when it was last saved, the sender, every recipient including Bcc, the subject, whether it replies to a conversation, the first 500 characters of the body and its attachments' names, types, sizes and `blobId`s. Listing writes nothing to the mailbox.

**Parameters** (all optional):

- `query` (string): whole words matched against the subject and the To, Cc and Bcc names and addresses, such as `invoice`, `Nadia` or `example.org`; a fragment of a word matches nothing, and the body is not searched. Up to 200 characters.
- `after` / `before` (UTC ISO-8601 timestamp): only drafts last saved on/after, or strictly before, this time
- `limit` (number): how many drafts to return, 1–50, default 20. When more match, the result says how many it left out.

**Example:**

```json
{
  "query": "Nadia"
}
```

A draft `create_draft` saved shows the `draftId` that call returned. A draft without the `$draftid:` keyword, such as one written in your mail app, gets an id made of its folder, UIDVALIDITY and UID; it changes when the draft is saved again as a new message. When `send_draft` is offered, it takes either id.

### `get_draft`

Only reads the mailbox. Access level: `read-only`.

Reads one draft back as it will be sent: the sender, every recipient including Bcc, the subject, whether it replies to a conversation, the first 500 characters of the body and its attachments' names, types, sizes and `blobId`s.

A draft's `blobId`s go into `attachments` of `update_draft`, to keep a file while changing the others, or of `create_draft` and `update_draft` for another draft, to attach the same file there; the file never passes through the conversation. They name the draft as it is saved now, so every edit gives its files new ones, and an old one is refused without changing anything. An image the HTML body shows is marked `inline, stays with the body` and has no `blobId`: it stays through every edit. `list_drafts` lists the same `blobId`s.

**Parameters:**

- `draftId` (string, required): the `draftId` from `create_draft`, `update_draft` or `list_drafts`

When `send_draft` is offered, it sends the draft by the same `draftId`.

**Example:**

```json
{
  "draftId": "6b1f3c2e-8d4a-4e7b-9a10-2c5d7e9f0a11"
}
```

### `update_draft`

Changes the mailbox. Access level: `no-send`. Annotated as destructive, so clients may ask before running it.

Edits one unsent draft in place, such as "change the date in that draft to Friday": one `create_draft` staged, or one you wrote in your mail app. A field left out keeps its staged value, a field given replaces it, and an empty recipient list clears that field. IMAP cannot change a saved message, so imap-mcp saves the edited version to Drafts first and only then expunges the old one: afterwards the folder holds one copy, under the same `draftId`. The previous version cannot be recovered. A draft from your mail app gets a `$draftid:` keyword on its first edit, and the result names its new `draftId`. The sender and the `In-Reply-To` and `References` headers are kept as they are.

On a reply staged with `inReplyTo`, `text` and `html` are the new part only: the new text goes above the quoted original, which stays. With `quoteOriginal` left out, an edit that adds a recipient the original was not addressed to leaves the quote off and says so. On a forward staged with `forwardOf`, `text` and `html` are the note above the forwarded message, which stays, files included. A draft with both a plain-text and an HTML body takes both or neither. Refused, like `delete_draft`, are sent or received mail, a draft `send_draft` is sending or lost track of, and, on a server without UIDPLUS, a Drafts folder holding other messages marked `\Deleted`. A draft from your mail app that carries an email as an attachment is refused too, unless the edit replaces both its body and its attachments. A refusal changes nothing.

**Parameters:**

- `draftId` (string, required): the `draftId` from `create_draft`, `update_draft` or `list_drafts`
- `to`, `cc`, `bcc` (string arrays, optional): replace the recipients; `[]` clears them. Up to 50 addresses each, bare or `Name <person@example.com>`.
- `subject` (string, optional): replaces the subject
- `text`, `html` (string, optional): replace the body; on a reply, only the new part
- `quoteOriginal` (boolean, optional): with `text` or `html` on a reply, `false` drops the quote and `true` quotes the original, also on a reply without one
- `attachments` (array, optional): replaces every attached file, each with `filename`, either `blobId` or base64 `content` as `create_draft` takes them, and an optional `mimeType`; `[]` removes them all. To keep a file already attached, pass the `blobId` `get_draft` lists for it. Left out, the files stay. Images shown inside the HTML body stay either way.

**Example:**

```json
{
  "draftId": "6b1f3c2e-8d4a-4e7b-9a10-2c5d7e9f0a11",
  "text": "Friday works better for me."
}
```

The result says the draft is still unsent, names its `draftId`, and lists the sender, recipients, subject, threading, a preview of the body and the attachments with their new `blobId`s, as `get_draft` does.

### `upload_attachments`

Changes the mailbox. Access level: `no-send`.

Returns one single-use upload link per file on the agent's disk, with a `curl -sS -T` command, so a file goes into a draft without its bytes passing through the conversation. The upload answers with JSON carrying a `blobId`, which `create_draft` and `update_draft` take in `attachments` like a mailbox attachment's, within 60 minutes. Each link takes one file of up to 25 MB and works for 15 minutes ([Saving and attaching files](#saving-and-attaching-files)). An upload link answers `404 not_found` once used or expired, `413 too_large` over 25 MB, and `400 empty` or `400 incomplete` for no bytes or a cut-off upload.

**Parameters:**

- `files` (array, required): 1 to 10 files of `{ filename, mimeType?, sizeBytes? }`. `filename` is the name the recipient sees; `mimeType` is guessed from it when left out. A file whose `sizeBytes` is over 25 MB gets no link, and the others still do.

**Example:**

```json
{
  "files": [{ "filename": "Bescheid-2025.pdf", "sizeBytes": 2579206 }]
}
```

### `delete_draft`

Changes the mailbox. Access level: `no-send`. Annotated as destructive, so clients may ask before running it, and as idempotent, so they may retry it.

Deletes one unsent draft for good, such as one the user no longer wants; to change a draft, the agent uses `update_draft`. The draft is expunged from your Drafts folder, not moved to Trash, and cannot be recovered; afterwards `get_draft` answers that the draft is not found. A message without the `\Draft` flag, sent or received mail, is refused whatever id is passed, and so is a draft `send_draft` is sending or lost track of (the `$sending` keyword). On a server without UIDPLUS (RFC 4315), a Drafts folder that holds other messages marked `\Deleted` is left alone, since its expunge would remove them too. A refusal changes nothing, and so does running it again on a draft already deleted.

**Parameters:**

- `draftId` (string, required): the `draftId` from `create_draft`, `update_draft` or `list_drafts`

**Example:**

```json
{
  "draftId": "6b1f3c2e-8d4a-4e7b-9a10-2c5d7e9f0a11"
}
```

The result names the deleted draft's subject and recipients, with Bcc labelled as such.

### `send_draft`

Reaches other people. Access level: `everything`, and only offered when `SMTP_HOST` is set ([Sending mail](#sending-mail)).

Sends a draft from your Drafts folder: one `create_draft` staged, or any other draft `list_drafts` lists, such as one you wrote in your mail app. This delivers it to its recipients and cannot be undone. The message goes to the SMTP server as it was staged, without its `Bcc` header, to every To, Cc and Bcc address. Then imap-mcp keeps exactly one copy in the Sent folder (the `\Sent` special-use attribute) and removes the draft from Drafts: when the server files sent mail itself, as Gmail does, imap-mcp keeps that copy; otherwise it moves the draft to Sent. On a server without UIDPLUS (RFC 4315), removing one message from Drafts also removes every other message there marked deleted but not yet expunged, as some mail apps leave them until they compact the folder; when Drafts holds such messages, imap-mcp puts the copy in Sent without removing anything, marks the draft deleted and no longer a draft, and leaves its removal to your mail app, and the result says so.

A second send of the same draft is refused: while the first one runs, after it went out, and after a send whose outcome is unknown, such as a timeout. The draft carries the keyword `$sending` while it is being sent, and keeps it when the outcome is unknown, so a restart does not send it again. When the SMTP server refuses the message, the result quotes its reply and the draft stays a draft, with the same `draftId`.

A draft you wrote in your mail app gets a new `draftId` each time the app saves it again; an old id is refused, nothing is sent, and the agent is told to call `list_drafts` for the current one. When `send_draft` takes such a draft, it adds a `$draftid:` keyword derived from its id, in the same step as `$sending`, and the copy in Sent keeps it, so a repeat call is refused as already sent, also after a restart. On a server that keeps no keywords, a repeat is refused because the draft is no longer in Drafts. While that keyword is on a draft still in Drafts (during a send, or after one whose outcome is unknown), `list_drafts` shows it as its `draftId`.

**Parameters:**

- `draftId` (string, required): the `draftId` `create_draft` or `update_draft` returned, or the one `list_drafts` or `get_draft` shows
- `idempotencyKey` (string, optional): up to 200 characters; a repeat with the same key within 15 minutes, while the server runs, returns the first answer and sends nothing again

**Example:**

```json
{
  "draftId": "6b1f3c2e-8d4a-4e7b-9a10-2c5d7e9f0a11",
  "idempotencyKey": "reply to the Q2 figures"
}
```

The result starts with `Sent.` and lists the sender, recipients, subject, attachments and a preview of the body, and any recipient the SMTP server did not accept.

### `reply_to_message`

Reaches other people. Access level: `everything`, and only offered when `SMTP_HOST` is set ([Sending mail](#sending-mail)).

Replies to a message and sends the reply at once. This delivers it and cannot be undone; to review a reply first, use `create_draft` with `inReplyTo`, then `send_draft`. The reply is what `create_draft` with `inReplyTo` stages: the recipients, the `Re:` subject, the `In-Reply-To` and `References` headers and the quoted original come from the message replied to. It goes out from `IMAP_USERNAME` and carries no files. imap-mcp saves it to Drafts, sends it as `send_draft` does, and keeps one copy in Sent. When the SMTP server refuses it, the draft stays in Drafts and the error names its `draftId`. After a send whose outcome is unknown, such as a timeout, the tool refuses to reply to the same message again while the server runs.

**Parameters** (`text` or `html` is required):

- `messageId` (string, required): the id of the message to reply to, from `search_emails` or `get_thread`
- `text` (string, optional): plain-text body, up to 100,000 characters; the original is quoted below it
- `html` (string, optional): HTML body, up to 100,000 characters
- `quoteOriginal` (boolean, optional): quotes the original. On by default, unless `to`, `cc` or `bcc` name someone who was not on the original; the result then says the quote was left off.
- `replyAll` (boolean, optional): also copies everyone the original was addressed to, except `IMAP_USERNAME`. Cannot be combined with `to`, `cc` or `bcc`.
- `to`, `cc`, `bcc` (string arrays, optional): up to 50 addresses each. Passing any of them replaces every recipient taken from the original, so list the sender in `to` as well when they should get it.
- `subject` (string, optional): up to 500 characters; defaults to `Re: <original subject>`
- `idempotencyKey` (string, optional): up to 200 characters; a repeat with the same key within 15 minutes, while the server runs, returns the first answer and sends nothing again

**Example:**

```json
{
  "messageId": "e.1784212345678901234",
  "replyAll": true,
  "text": "Confirmed, the Q2 figures are final."
}
```

The result starts with `Reply sent.` and a `messageId:` line, the id of the copy in Sent for `get_email`, then lists the sender, recipients, subject and a preview of the body.

### `forward_message`

Reaches other people. Access level: `everything`, and only offered when `SMTP_HOST` is set ([Sending mail](#sending-mail)).

Forwards a message and sends the forward at once. This delivers it and cannot be undone; to review a forward first, use `create_draft` with `forwardOf`, then `send_draft`. The forward is what `create_draft` with `forwardOf` stages: the `Fwd:` subject, a "Forwarded message" block with the original's From, Date, Subject, To and Cc, its body and every file it carried, below an optional note. It goes out from `IMAP_USERNAME` and takes no files of its own. Delivery, the copy in Sent and failures work as for `reply_to_message`.

**Parameters:**

- `messageId` (string, required): the id of the message to forward, from `search_emails` or `get_thread`
- `to` (string array, required): 1 to 50 addresses, bare or `Name <address>`; never taken from the original
- `cc`, `bcc` (string arrays, optional): up to 50 addresses each
- `text` (string, optional): a note above the forwarded message, up to 100,000 characters
- `html` (string, optional): the note as HTML, up to 100,000 characters
- `subject` (string, optional): up to 500 characters; defaults to `Fwd: <original subject>`
- `idempotencyKey` (string, optional): up to 200 characters; a repeat with the same key within 15 minutes, while the server runs, returns the first answer and sends nothing again

**Example:**

```json
{
  "messageId": "e.1784212345678901234",
  "to": ["accountant@example.com"],
  "text": "For the tax return."
}
```

The result starts with `Forward sent.` and a `messageId:` line, then lists the sender, recipients, subject, a preview of the body and the files it carried.

### `unsubscribe_from_list`

Sends a request to the newsletter's sender. Access level: `everything`.

Unsubscribes the user from the mailing list or newsletter one message came from. It reads the message's `List-Unsubscribe` header and, when the sender supports one-click unsubscribe over HTTPS (RFC 8058), sends that request itself. It never sends mail and needs no SMTP settings: for a sender that offers only a `mailto:` address or a plain link, or no header at all, it returns the address (with subject and body) or the link, or an unsubscribe link from the message body, for the user to use themselves.

The result says whether the sender accepted the request, with the HTTP status and a short excerpt of the response; an accepted request does not prove the subscription has ended. It names the address the copy was delivered to and warns when the link looks like "unsubscribe from all". A message in Junk is refused; the refusal tells the agent to leave it there, or, if the user says it is not spam, to move it out with `move_emails` and call again. A link to a private, loopback or link-local address is refused, and redirects are followed only over HTTPS to public addresses, at most three.

**Parameters:**

- `id` (string, required): The message id from `search_emails` or `get_thread`
- `confirmNotification` (boolean, optional): For a message tagged `notification` (the `$label:notification` keyword), `true` once the user has confirmed that muting what the link covers is what they want. A tagged message is refused without it; for other messages it changes nothing.

**Example:**

```json
{
  "id": "e.1784212345678901234"
}
```

## Example prompts

- What came in overnight that I haven't read yet? Summarize it and tell me what needs an answer today.
- Find the invoice from the hosting company from last March and tell me the amount.
- Archive every newsletter in my inbox that is older than a week.
- Read the thread about the office move and draft a reply that says Thursday works for me.
- That draft looks good, send it.
- Show me my to-dos and star the ones that are due this week.
- Unsubscribe me from the weekly deals mail of the shoe shop.

## FAQ

### Should I use imap-mcp or the hosted Langmail?

Use imap-mcp to give an agent the mailbox you already have, at any provider that offers IMAP with a password login. It runs on your computer, your mail goes only between your computer and your IMAP server, and it costs nothing. You install and update it yourself, and it works only in MCP clients that start local servers, not in apps that connect only to remote ones.

The [hosted Langmail](https://langmail.me/?ref=imap-mcp) is a mail service of its own: you sign in with a Langmail account over OAuth, nothing runs on your computer, and Langmail's servers handle your mail. Its MCP server, [langmail-mcp](https://github.com/langmail/langmail-mcp), covers mail, calendar and contacts, plus features that need Langmail's own services; its README compares [hosted and self-hosted](https://github.com/langmail/langmail-mcp#hosted-and-self-hosted).

### How does imap-mcp differ from the other IMAP MCP servers?

The MCP Registry lists several servers for IMAP. Some send mail over SMTP, offer dozens of tools, serve several accounts at once or run as a hosted service with OAuth. imap-mcp is deliberately narrower:

- It sends mail only from a draft and only once you set `SMTP_HOST`; without it, the agent saves drafts and you send them. The `no-send` level turns off sending and unsubscribing, the requests that leave your mailbox.
- [Access levels](#access-levels) take tools away from the agent, so a `read-only` agent cannot change your mailbox at all.
- Searching and reading never mark mail read, and only an unsent draft is ever deleted for good.
- It searches every folder at once, follows a conversation into Sent, and keeps message ids stable when mail moves, where the server supports it (OBJECTID or Gmail's ids).
- Bodies come as readable text or Markdown, also for HTML-only mail.
- It handles one mailbox per server entry, logs in with a password only and has no OAuth.

### Does it work with Outlook.com?

No: Outlook.com allows only OAuth login over IMAP ([Supported providers](#supported-providers)).

### Can the agent read my mail without changing it?

Yes: start the server with `--access read-only` ([Access levels](#access-levels)).

---

Also from Langmail: [caldav-mcp](https://github.com/langmail/caldav-mcp) for calendars, [carddav-mcp](https://github.com/langmail/carddav-mcp) for contacts, and [langmail-mcp](https://github.com/langmail/langmail-mcp) for mail, calendar and contacts of a JMAP mailbox.

## Development

```bash
git clone https://github.com/langmail/imap-mcp.git
cd imap-mcp
npm install
npm test
npm run build
node dist/index.js
```

`npm run lint`, `npm run format:check` and `npm run smoke` run the other checks CI runs. The smoke test needs Docker: start its throwaway mail server with `npm run smoke:server` first.

## License

MIT OR Apache-2.0, at your option. See [LICENSE-MIT](LICENSE-MIT) and [LICENSE-APACHE](LICENSE-APACHE).
