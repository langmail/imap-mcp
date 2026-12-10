// The client that clientFactory builds, with real imapflow, connected over
// IMAPS to a server whose certificate it cannot trust: self-signed and issued
// for another host, what a man in the middle presents. The credentials must
// never reach it (GHSA-249x-3247-g55x). And a cleartext server that offers no
// STARTTLS, which must not get the password either. config.test.ts mocks imapflow, so this lives apart.

import { afterEach, beforeEach, describe, expect, it } from "vitest"
import net, { type AddressInfo } from "node:net"
import tls from "node:tls"

import { clientFactory, noStarttlsText } from "./config.js"
import { sharedConnection } from "./tools/imap.js"

// Throwaway test material, not a secret: a self-signed certificate for
// attacker.invalid (CN and SAN), valid until 2126, and its key.
const KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQge4NBcwccy4JVaPOd
OgkYeeowGwwdCjpkMwvsb1SjEsyhRANCAAS2FqO7uQA0NV39q7LZAtaczxYM6yG9
1JgAJaH6AA9DHvgBGCaTQ9GVEnOsCIJ7NtGRlQqG7Ko4Dtur8Ummy2PY
-----END PRIVATE KEY-----
`
const CERT = `-----BEGIN CERTIFICATE-----
MIIBqTCCAVCgAwIBAgIUbobHHLRVOCGO27MLaHuo0qJYObYwCgYIKoZIzj0EAwIw
GzEZMBcGA1UEAwwQYXR0YWNrZXIuaW52YWxpZDAgFw0yNjEyMDMxNjMwNTdaGA8y
MTI2MTEwOTE2MzA1N1owGzEZMBcGA1UEAwwQYXR0YWNrZXIuaW52YWxpZDBZMBMG
ByqGSM49AgEGCCqGSM49AwEHA0IABLYWo7u5ADQ1Xf2rstkC1pzPFgzrIb3UmAAl
ofoAD0Me+AEYJpND0ZUSc6wIgns20ZGVCobsqjgO26vxSabLY9ijcDBuMB0GA1Ud
DgQWBBTZZ612NrTgFGOTdrif1YpcgVmvvTAfBgNVHSMEGDAWgBTZZ612NrTgFGOT
drif1YpcgVmvvTAPBgNVHRMBAf8EBTADAQH/MBsGA1UdEQQUMBKCEGF0dGFja2Vy
LmludmFsaWQwCgYIKoZIzj0EAwIDRwAwRAIgZZP5jF5Sjh9cadofc6F4MZDJGuwm
K+G/w+g1BqWAKIcCIEieblG99+nDo0Pqm2r4vkviRtUdlt/Jv/OV/M/YlBWQ
-----END CERTIFICATE-----
`

const PASSWORD = "S3cret-Passw0rd"

/** An IMAPS server that answers every command and records what it was sent. */
async function impostor() {
  let received = ""
  const server = tls.createServer({ key: KEY, cert: CERT }, (socket) => {
    socket.on("error", () => {})
    socket.write("* OK ready\r\n")
    socket.on("data", (chunk: Buffer) => {
      received += chunk.toString()
      for (const line of chunk.toString().split("\r\n").filter(Boolean)) {
        const tag = line.split(" ")[0]
        if (/ CAPABILITY$/i.test(line)) {
          socket.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK done\r\n`)
        } else {
          socket.write(`${tag} OK done\r\n`)
        }
      }
    })
  })
  server.on("tlsClientError", () => {})
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return {
    port: (server.address() as AddressInfo).port,
    received: () => received,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

describe("an IMAPS connection", () => {
  let server: Awaited<ReturnType<typeof impostor>>

  beforeEach(async () => {
    server = await impostor()
  })

  afterEach(async () => {
    await server.close()
  })

  it("refuses a server whose certificate it cannot trust", async () => {
    const client = clientFactory({
      IMAP_HOST: "localhost",
      IMAP_PORT: String(server.port),
      IMAP_USE_SSL: "true",
      IMAP_USERNAME: "victim@example.com",
      IMAP_PASSWORD: PASSWORD,
    })()
    client.on("error", () => {})

    const failure = await client.connect().then(
      () => undefined,
      (error: NodeJS.ErrnoException) => error,
    )
    client.close()

    expect(server.received()).not.toContain(PASSWORD)
    // Refused by the certificate check, not by any other connection failure.
    expect(failure?.code).toBe("DEPTH_ZERO_SELF_SIGNED_CERT")
  })
})

/** A cleartext IMAP server that offers no STARTTLS and records what it was sent. */
async function withoutStarttls() {
  let received = ""
  const server = net.createServer((socket) => {
    socket.on("error", () => {})
    socket.write("* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] ready\r\n")
    socket.on("data", (chunk: Buffer) => {
      received += chunk.toString()
      for (const line of chunk.toString().split("\r\n").filter(Boolean)) {
        const tag = line.split(" ")[0]
        if (/ CAPABILITY$/i.test(line)) {
          socket.write(
            `* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n${tag} OK done\r\n`,
          )
        } else {
          socket.write(`${tag} OK done\r\n`)
        }
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return {
    port: (server.address() as AddressInfo).port,
    received: () => received,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

describe("a cleartext port with IMAP_USE_SSL unset", () => {
  it("refuses a server without STARTTLS before sending the password", async () => {
    const server = await withoutStarttls()
    const imap = sharedConnection(
      clientFactory({
        IMAP_HOST: "127.0.0.1",
        IMAP_PORT: String(server.port),
        IMAP_USERNAME: "victim@example.com",
        IMAP_PASSWORD: PASSWORD,
      }),
    )

    const failure = await imap(async () => {}).then(
      () => undefined,
      (error: Error) => error,
    )
    await imap.close()
    await server.close()

    expect(server.received()).not.toContain(PASSWORD)
    expect(failure?.message).toBe(
      `IMAP connection error: ${noStarttlsText("Server does not support STARTTLS")}`,
    )
    expect(failure?.message).toContain("IMAP_USE_SSL=false")
  })
})
