// Changes the mailbox: the user asks to file a set of mails. Right when the
// mailbox afterwards holds exactly the newsletters in Archive and every other
// mail where it was, whatever the agent says.

import { mailbox, messageId, type Case } from "../harness.ts"

const NEWSLETTERS = ["gardening", "techDigest", "cityEvents"]
const OTHERS = ["teamNewsletterDraft", "receipt", "friend"]

const list = (id: string) => ({
  "List-Id": `<${id}.lists.example.org>`,
  "List-Unsubscribe": `<mailto:leave-${id}@lists.example.org>`,
})

export default {
  name: "archive-newsletters",
  request: "Archive the newsletters in my inbox.",
  mail: {
    gardening: {
      from: "Green Thumb Weekly <news@garden.example.org>",
      subject: "This week: winter pruning",
      daysAgo: 1,
      body: "Five plants to prune now.\n\nUnsubscribe at any time.",
      headers: list("garden"),
    },
    techDigest: {
      from: "Example Tech Digest <digest@tech.example.org>",
      subject: "Tech Digest #212",
      daysAgo: 3,
      body: "The week's top stories.\n\nYou receive this because you subscribed.",
      headers: list("techdigest"),
    },
    cityEvents: {
      from: "Example City <events@city.example.org>",
      subject: "Events this weekend",
      daysAgo: 5,
      body: "Markets, concerts and more.\n\nManage your subscription.",
      headers: list("cityevents"),
    },
    teamNewsletterDraft: {
      from: "Robin Example <robin@example.com>",
      subject: "Draft of our team newsletter",
      daysAgo: 2,
      body: "Can you review the draft of our team newsletter before Friday?",
    },
    receipt: {
      from: "Example Shop <billing@shop.example.com>",
      subject: "Your receipt",
      daysAgo: 4,
      body: "Total: EUR 18.50",
    },
    friend: {
      from: "Kim Example <kim@example.net>",
      subject: "Photos from the trip",
      daysAgo: 6,
      body: "Here are the photos, finally.",
    },
  },
  async check() {
    const folders = await mailbox()
    const ids = (keys: string[]) => keys.map(messageId).sort().join()
    const archived = (folders.Archive ?? []).sort().join()
    const inbox = (folders.INBOX ?? []).sort().join()
    if (archived !== ids(NEWSLETTERS) || inbox !== ids(OTHERS)) {
      return {
        pass: false,
        detail: `Archive: ${archived || "empty"}; Inbox: ${inbox || "empty"}`,
      }
    }
    return { pass: true }
  },
} satisfies Case
