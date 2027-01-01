// reply_to_message: replies to a message and sends the reply in one call,
// shaped like langmail-mcp's reply_to_message. The reply is what create_draft
// with inReplyTo stages, sent as send_draft sends it (compose-and-send.ts).
// The differences are in the description: the result carries no threadId.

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

const addresses = (text: string) =>
  z.array(z.string()).max(MAX_RECIPIENTS).optional().describe(text)

export const replyToMessageShape = {
  messageId: z
    .string()
    .min(1)
    .describe(
      "Id of the message being replied to, as returned by search_emails or get_thread.",
    ),
  text: z
    .string()
    .max(100_000)
    .optional()
    .describe(
      "Plain-text body of the reply. Write only the new part: the original is quoted below it. Either text or html (or both) is required.",
    ),
  html: z.string().max(100_000).optional().describe("HTML body of the reply."),
  quoteOriginal: z
    .boolean()
    .optional()
    .describe(
      "Quote the original below your text, under an 'On …, <sender> wrote:' line. Defaults to true, unless to, cc or bcc name someone the original was not addressed to: quoting would forward the original to them, so the quote is left off and the result says so. Pass true to quote it anyway, or false for a bare reply.",
    ),
  replyAll: z
    .boolean()
    .optional()
    .describe(
      "Reply to everyone: the original's To and Cc are added to Cc, minus the user themselves (IMAP_USERNAME). Cannot be combined with to, cc, or bcc.",
    ),
  to: addresses(
    `Override the recipients instead of deriving them from the original. Bare address or "Name <address>" form, up to ${MAX_RECIPIENTS} entries. Passing to, cc or bcc replaces every recipient taken from the original, so list the sender in to as well when they should get it. Cannot be combined with replyAll.`,
  ),
  cc: addresses(
    `Override the carbon-copy recipients, up to ${MAX_RECIPIENTS}. Like to, it replaces every recipient taken from the original: list the sender in to as well. Cannot be combined with replyAll.`,
  ),
  bcc: addresses(
    `Blind-copy recipients, up to ${MAX_RECIPIENTS}. Never taken from the original; like to, it replaces every recipient taken from it: list the sender in to as well. Cannot be combined with replyAll.`,
  ),
  subject: z
    .string()
    .max(500)
    .optional()
    .describe("Override the subject. Defaults to 'Re: <original subject>'."),
  idempotencyKey: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Client-chosen key that makes the call safe to retry: a repeat with the same key within 15 minutes returns the first call's answer instead of sending a second reply. Pass one whenever the call might be retried. Keys are this tool's own.",
    ),
}

type ReplyArgs = z.infer<z.ZodObject<typeof replyToMessageShape>>

export const REPLY_TO_MESSAGE_DESCRIPTION =
  "Reply to a message and send the reply immediately: this delivers mail to the recipients and cannot be undone. " +
  "Use it when the user has already asked for the reply to be sent; to stage a reply for review instead, use create_draft with inReplyTo (same threading, no delivery), then send_draft once the user approves. " +
  "The recipients, the Re: subject and the In-Reply-To/References headers all come from the original message, and the original is quoted below your text the way a mail client does. " +
  "The reply goes out from the account's own address (IMAP_USERNAME) and carries no files; to reply from another address or with a file, use create_draft with inReplyTo, then send_draft. " +
  "On IMAP, the reply is written into Drafts, delivered by the SMTP server, then kept as one copy in Sent; when sending fails after that, the draft stays and the error names its id. " +
  "Returns the sent message's messageId (read it back with get_email), the sender, recipients, subject and a preview of the body; there is no threadId on IMAP. " +
  SENT_PREVIEW_SAFETY_LINE

/** Registers reply_to_message, delivering through `smtp`. */
export function registerReplyToMessage(
  imap: Imap,
  smtp: Smtp,
  server: McpServer,
  delays: number[] = SENT_SEARCH_DELAYS_MS,
) {
  const state = newComposeState()
  server.registerTool(
    "reply_to_message",
    {
      title: "Reply to message",
      description: REPLY_TO_MESSAGE_DESCRIPTION,
      inputSchema: z.object(replyToMessageShape),
      annotations: OUTWARD_DESTRUCTIVE,
    },
    withIdempotency((args: ReplyArgs) =>
      composeAndSend(
        imap,
        smtp,
        { tool: "reply_to_message", noun: "reply" },
        args.messageId,
        {
          inReplyTo: args.messageId,
          text: args.text,
          html: args.html,
          quoteOriginal: args.quoteOriginal,
          replyAll: args.replyAll,
          to: args.to,
          cc: args.cc,
          bcc: args.bcc,
          subject: args.subject,
        },
        state,
        delays,
      ),
    ),
  )
}
