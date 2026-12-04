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
  <b>IMAP MCP server: your AI agent searches, reads, files and drafts email in any IMAP mailbox.</b><br>
  Your agent finds and reads mail in every folder with <code>search_emails</code>, <code>get_email</code> and <code>get_thread</code>, files them with <code>archive_emails</code>, <code>move_emails</code> and <code>trash_emails</code>, marks them with <code>mark_emails</code>, and saves drafts for you to review and send with <code>create_draft</code>. It works with any IMAP server that accepts a password login and with any MCP client that starts local servers, such as Claude Desktop, Claude Code or Cursor.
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
  <a href="#available-tools">Tools</a> ·
  <a href="https://github.com/langmail/imap-mcp/blob/main/CHANGELOG.md">Changelog</a> ·
  <a href="https://langmail.me/?ref=imap-mcp">Hosted version</a>
</p>

```json
{
  "mcpServers": {
    "imap": {
      "command": "npx",
      "args": ["imap-mcp"],
      "env": {
        "IMAP_HOST": "<IMAP host>",
        "IMAP_PORT": "<IMAP port>",
        "IMAP_USERNAME": "<IMAP username>",
        "IMAP_PASSWORD": "<IMAP password>",
        "IMAP_USE_SSL": "<true or false>"
      }
    }
  }
}
```

## ✨ Features

- **Search and Read**: Find mail in every folder by text, sender, date, read state, star or to-do, and read it as clean text, without marking it read
- **Unsubscribe**: Unsubscribe from a newsletter with the sender's one-click request, or get the link or address to do it yourself; never sends mail
- **Email Draft Creation**: Create draft emails that are saved to your IMAP server's drafts folder
- **IMAP Integration**: Connect to an IMAP server that accepts username-and-password login, such as Gmail with an [app password](https://support.google.com/accounts/answer/185833) instead of your account password. Providers that allow only OAuth login over IMAP, such as Outlook.com, don't work.
- **Secure Authentication**: Uses environment variables for secure credential management
- **MCP Compatible**: Works with Claude and other AI assistants that support the Model Context Protocol
- **TypeScript**: Full TypeScript support with proper type definitions

## Usage

1. Compile TypeScript to JavaScript:

```bash
npx tsc
```

2. Run the MCP server:

```bash
node dist/index.js
```

## TLS certificates

With `IMAP_USE_SSL` set to `true`, imap-mcp checks that the server's certificate is valid for `IMAP_HOST` and refuses to connect, before sending your password, when it is not. This check is on by default.

If your server uses a self-signed or otherwise untrusted certificate, set `IMAP_TLS_REJECT_UNAUTHORIZED` to exactly `false` to turn the check off. With the check off, imap-mcp cannot tell your server from another one, so use it only on a network you trust.

## Access levels

`--access` or `MCP_ACCESS` sets what the agent may do through imap-mcp. The flag wins when both are set; changing the level needs a restart of the server.

| Level                  | The agent may                                                   | Tools                                                                                                                                               |
| ---------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read-only`            | Read the mailbox                                                | `search_emails`, `get_email`, `get_thread`                                                                                                          |
| `no-send`              | Also change the mailbox, but send nothing and reach no one else | `search_emails`, `get_email`, `get_thread`, `mark_emails`, `archive_emails`, `move_emails`, `trash_emails`, `create_draft`                          |
| `everything` (default) | Also reach other people                                         | `search_emails`, `get_email`, `get_thread`, `mark_emails`, `archive_emails`, `move_emails`, `trash_emails`, `create_draft`, `unsubscribe_from_list` |

A tool outside the level is left out of the tool list, and a call to it is refused without changing anything. An unknown value stops the server at start with exit code 2. The level is logged on stderr at start.

For example, to start the server read-only:

```json
"args": ["imap-mcp", "--access", "read-only"]
```

## Available Tools

The server also sends instructions that tell the agent where to start.

### `search_emails`

Access level: `read-only`.

Finds messages in every folder, or in one, and lists them a page at a time with id, subject, sender, date, folders, tags, unread and starred flags, and attachments. Searching never marks anything read.

**Parameters** (at least one filter is required):

- `query` (string, optional): Free text over subject, body and addresses. Messages holding any term match; those holding every term come first, then the rest by how many terms they hold. A phrase in double quotes matches as written.
- `after` / `before` (UTC ISO-8601 timestamp, optional): Only messages received on/after, or strictly before, this time
- `from` (string, optional): Substring of the sender's name or address
- `read` (boolean, optional): `false` for unread messages only, `true` for read ones only
- `starred` (boolean, optional): `true` for starred (`\Flagged`) messages only, `false` for the others
- `todo` (boolean, optional): `true` for messages flagged as a to-do (the `$label:todo` keyword [Langmail](https://langmail.me/?ref=imap-mcp) sets) only, `false` for the others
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

Access level: `read-only`.

Returns one message by the id `search_emails` or `get_thread` gave: subject, sender, recipients, date, folders, tags, the body as readable text or Markdown (converted with [`langmail`](https://www.npmjs.com/package/langmail), also for HTML-only mail; a message over 10 MB shows only its plain-text part), and the attachments' names, types and sizes. Reading a message does not mark it read.

**Parameters:**

- `id` (string, required): The message id from `search_emails` or `get_thread`

**Example:**

```json
{
  "id": "e.1784212345678901234"
}
```

### `get_thread`

Access level: `read-only`.

Lists every message of a message's conversation, oldest first, in every folder, so the user's own replies in Sent are included. Each message comes with the same details as a `search_emails` hit, and the one asked about is marked `← requested`. The thread is the server's thread id where it has one (OBJECTID's `THREADID`, RFC 8474, or Gmail's `X-GM-THRID`); otherwise it is every message linked by the `Message-ID`, `In-Reply-To` and `References` headers. Listing a thread does not mark anything read.

**Parameters:**

- `id` (string, required): A message id from `search_emails` or `get_thread`

**Example:**

```json
{
  "id": "e.1784212345678901234"
}
```

### `mark_emails`

Access level: `no-send`.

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

Access level: `no-send`.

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

Access level: `no-send`.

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

Access level: `no-send`. Annotated as destructive, so clients may ask before running it.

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

Access level: `no-send`.

Creates a draft email message and saves it to the IMAP server's drafts folder.

**Parameters:**

- `to` (string, required): The recipient's email address
- `subject` (string, required): The email subject line
- `body` (string, required): The email body content
- `from` (string, optional): The sender's email address (defaults to IMAP_USERNAME)

**Example:**

```json
{
  "to": "recipient@example.com",
  "subject": "Meeting Reminder",
  "body": "Don't forget about our meeting tomorrow at 2 PM.",
  "from": "sender@example.com"
}
```

The tool saves the draft to the folder your server marks as the drafts folder (the `\Drafts` special-use attribute, RFC 6154), such as `[Gmail]/Drafts` on Gmail. If the server marks no folder that way, it tries `INBOX.Drafts`, then `Drafts`.

### `unsubscribe_from_list`

Access level: `everything`.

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

## License

MIT OR Apache-2.0, at your option. See [LICENSE-MIT](LICENSE-MIT) and [LICENSE-APACHE](LICENSE-APACHE).
