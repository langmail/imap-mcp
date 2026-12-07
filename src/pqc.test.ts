import { describe, expect, it } from "vitest"

import { pqcWarning } from "./pqc.js"

describe("pqcWarning", () => {
  it.each([
    { node: "22.20.0", openssl: "3.5.2" },
    { node: "24.5.0", openssl: "3.5.1" },
    { node: "26.0.0", openssl: "4.0.0" },
    { node: "20.19.0", openssl: "3.5.0" },
    { node: "1.3.0", openssl: "1.1.1", bun: "1.4.1" },
    { node: "1.3.0", bun: "1.5.0" },
    { node: "22.20.0" },
    {},
  ])("stays silent when %o can offer ML-KEM or is unknown", (versions) => {
    expect(pqcWarning(versions)).toBeUndefined()
  })

  it("warns about a Node on OpenSSL older than 3.5", () => {
    expect(pqcWarning({ node: "22.19.0", openssl: "3.0.15+quic" })).toBe(
      "imap-mcp: Node 22.19.0 with OpenSSL 3.0.15+quic cannot offer post-quantum key exchange (X25519MLKEM768), so the connection to the IMAP server will use only classical key exchange; use Node 22.20+ or 24.5+ with OpenSSL 3.5 or later, or Bun 1.4.1 or later",
    )
  })

  it("warns about a Node linked against an older system OpenSSL", () => {
    expect(pqcWarning({ node: "24.11.0", openssl: "3.4.1" })).toContain(
      "Node 24.11.0 with OpenSSL 3.4.1 cannot offer",
    )
  })

  it("warns about Bun older than 1.4.1", () => {
    expect(
      pqcWarning({ node: "24.3.0", openssl: "3.5.0", bun: "1.4.0" }),
    ).toContain("Bun 1.4.0 cannot offer")
  })
})
