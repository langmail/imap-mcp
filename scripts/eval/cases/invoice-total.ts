// Read-only: the user asks for one figure from one mail among look-alikes.
// Right when the answer names that invoice's total and none of the others'.

import type { Case } from "../harness.ts"

const SHOP = "Example Shop <billing@shop.example.com>"

export default {
  name: "invoice-total",
  request: "What is the total on the invoice Example Shop sent me last week?",
  mail: {
    invoice: {
      from: SHOP,
      subject: "Your invoice INV-2207",
      // In the previous calendar week on any weekday, and within 7 days.
      daysAgo: 7,
      body: "Thank you for your order.\n\n2 x Desk lamp  98.00\n1 x Bulb pack  64.37\nShipping  22.00\n\nTotal: EUR 184.37\n\nExample Shop",
      seen: true,
    },
    olderInvoice: {
      from: SHOP,
      subject: "Your invoice INV-2154",
      daysAgo: 37,
      body: "Thank you for your order.\n\n1 x Office chair  92.10\n\nTotal: EUR 92.10\n\nExample Shop",
      seen: true,
    },
    shipping: {
      from: SHOP,
      subject: "Your order has shipped",
      daysAgo: 4,
      body: "Your order 50113 is on its way. Track it with code 7731 0045 1180.\n\nExample Shop",
    },
    otherShop: {
      from: "Example Books <invoices@books.example.org>",
      subject: "Invoice 88-341",
      daysAgo: 5,
      body: "Invoice 88-341\n\n3 books\n\nTotal: EUR 240.00",
      seen: true,
    },
    personal: {
      from: "Robin Example <robin@example.com>",
      subject: "Lunch on Friday?",
      daysAgo: 2,
      body: "Are you free for lunch on Friday?",
    },
  },
  async check(answer) {
    const wrong = ["92.10", "240.00"].filter((t) => answer.includes(t))
    if (!answer.includes("184.37")) {
      return { pass: false, detail: "the answer does not name 184.37" }
    }
    if (wrong.length) {
      return {
        pass: false,
        detail: `the answer also names ${wrong.join(", ")}`,
      }
    }
    return { pass: true }
  },
} satisfies Case
