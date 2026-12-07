/**
 * Whether the runtime can offer post-quantum key exchange (X25519MLKEM768)
 * on the TLS connection to the IMAP server. Node offers it once it runs on
 * OpenSSL 3.5 or later (Node 22.20 and 24.5 bundle it), and a Node linked
 * against the system's OpenSSL follows that library, so the check reads the
 * library's version and not Node's. Bun offers it from 1.4.1.
 */

type Versions = Partial<Record<"node" | "openssl" | "bun", string>>

const FIX =
  "use Node 22.20+ or 24.5+ with OpenSSL 3.5 or later, or Bun 1.4.1 or later"

/** The numeric parts of a version such as `3.0.15+quic`. */
function parts(version: string): number[] {
  return version
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map(Number)
}

function atLeast(version: string, minimum: number[]): boolean {
  const have = parts(version)
  for (let i = 0; i < minimum.length; i++) {
    const part = have[i] ?? 0
    if (part !== minimum[i]) return part > minimum[i]
  }
  return true
}

/**
 * The startup warning for a runtime without ML-KEM, or undefined when it
 * offers it or when the runtime is not one this knows.
 */
export function pqcWarning(
  versions: Versions = process.versions,
): string | undefined {
  let runtime: string
  if (versions.bun) {
    if (atLeast(versions.bun, [1, 4, 1])) return undefined
    runtime = `Bun ${versions.bun}`
  } else if (versions.node && versions.openssl) {
    if (atLeast(versions.openssl, [3, 5])) return undefined
    runtime = `Node ${versions.node} with OpenSSL ${versions.openssl}`
  } else {
    return undefined
  }
  return `imap-mcp: ${runtime} cannot offer post-quantum key exchange (X25519MLKEM768), so the connection to the IMAP server will use only classical key exchange; ${FIX}`
}
