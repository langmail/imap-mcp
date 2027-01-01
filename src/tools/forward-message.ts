// forward_message: forwards a message and sends the forward in one call,
// shaped like langmail-mcp's forward_message. The forward is what
// create_draft with forwardOf stages, sent as send_draft sends it
// (compose-and-send.ts). The differences are in the description: files go
// along as their bytes (IMAP has no blobs) and the result carries no
// threadId or blobId.

import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/server"

import {
  composeAndSend,
  newComposeState,
  withIdempotency,
} from "./compose-and-send.js"
import {
  OUTWARD_DESTRUCTIVE,
  SENT_PREVIEW_SAFETY_LINE,
  type Imap,
} from "./imap.js"
import { SENT_SEARCH_DELAYS_MS, type Smtp } from "./send-draft.js"

const MAX_RECIPIENTS = 50

export const forwardMessageShape = {
  messageId: z
    .string()
    .min(1)
    .describe(
      "Id of the message to forward, as returned by search_emails or get_thread.",
    ),
  to: z
    .array(z.string())
    .min(1)
    .max(MAX_RECIPIENTS)
    .describe(
      `Recipients, 1 to ${MAX_RECIPIENTS}. A bare address (person@example.com) or "Name <person@example.com>". Recipients are never taken from the original.`,
    ),
  cc: z
    .array(z.string())
    .max(MAX_RECIPIENTS)
    .optional()
    .describe(
      `Carbon-copy recipients, same forms as to, up to ${MAX_RECIPIENTS}. Never taken from the original.`,
    ),
  bcc: z
    .array(z.string())
    .max(MAX_RECIPIENTS)
    .optional()
    .describe(
      `Blind-copy recipients, same forms as to, up to ${MAX_RECIPIENTS}. Never taken from the original.`,
    ),
  text: z
    .string()
    .max(100_000)
    .optional()
    .describe(
      "Optional note above the forwarded message, in plain text. Write only the note: the original follows it.",
    ),
  html: z
    .string()
    .max(100_000)
    .optional()
    .describe(
      "HTML version of the note. Either form alone is enough: the other part is derived from it.",
    ),
  subject: z
    .string()
    .max(500)
    .optional()
    .describe("Override the subject. Defaults to 'Fwd: <original subject>'."),
  idempotencyKey: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Client-chosen key that makes the call safe to retry: a repeat with the same key within 15 minutes returns the first call's answer instead of sending a second forward. Pass one whenever the call might be retried. Keys are this tool's own.",
    ),
}

type ForwardArgs = z.infer<z.ZodObject<typeof forwardMessageShape>>

export const FORWARD_MESSAGE_DESCRIPTION =
  "Forward a message, with its attachments, formatting and headers, and send the forward immediately: this delivers mail to the recipients and cannot be undone. " +
  "Use it when the user has already asked for the message to be forwarded; to stage a forward for review instead, use create_draft with forwardOf (the same forward, no delivery), then send_draft once the user approves. To answer the sender, use reply_to_message. " +
  "The recipient gets what a mail client sends: the optional note on top, a Forwarded message block with the original's From, Date, Subject, To and Cc, the original body, and every file the original carried, inline images included. The subject is Fwd: <original subject>. " +
  "The forward goes out from the account's own address (IMAP_USERNAME) and takes no files of its own; for either, use create_draft with forwardOf, then send_draft. " +
  "On IMAP, the forward is written into Drafts, delivered by the SMTP server, then kept as one copy in Sent; when sending fails after that, the draft stays and the error names its id. " +
  "Returns the sent message's messageId (read it back with get_email), the sender, recipients, subject, a preview of the body and the files it carried; there is no threadId or blobId on IMAP. " +
  SENT_PREVIEW_SAFETY_LINE

/** Registers forward_message, delivering through `smtp`. */
export function registerForwardMessage(
  imap: Imap,
  smtp: Smtp,
  server: McpServer,
  delays: number[] = SENT_SEARCH_DELAYS_MS,
) {
  const state = newComposeState()
  server.registerTool(
    "forward_message",
    {
      title: "Forward message",
      description: FORWARD_MESSAGE_DESCRIPTION,
      inputSchema: z.object(forwardMessageShape),
      annotations: OUTWARD_DESTRUCTIVE,
    },
    withIdempotency((args: ForwardArgs) =>
      composeAndSend(
        imap,
        smtp,
        { tool: "forward_message", noun: "forward" },
        args.messageId,
        {
          forwardOf: args.messageId,
          to: args.to,
          cc: args.cc,
          bcc: args.bcc,
          text: args.text,
          html: args.html,
          subject: args.subject,
        },
        state,
        delays,
      ),
    ),
  )
}
