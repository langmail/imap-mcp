import { afterEach, describe, expect, test } from "vitest"
import { Client } from "@modelcontextprotocol/client"
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server"

import type { Links, PreviewLinks } from "../links.js"
import { EMAIL_VIEWER_RESOURCE_URI } from "./meta.js"
import { registerEmailViewerResource } from "./viewer-resource.js"

let server: McpServer | undefined
afterEach(async () => {
  await server?.close()
  server = undefined
})

async function connect(links?: Links) {
  server = new McpServer({ name: "test", version: "0" })
  registerEmailViewerResource(server, links)
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: "client", version: "0" })
  await client.connect(clientSide)
  return client
}

const links = {
  preview: async (): Promise<PreviewLinks> => ({
    base: "http://127.0.0.1:4100",
    image: () => null,
    part: () => "",
  }),
} as unknown as Links

describe("email-viewer resource", () => {
  test("is listed as an MCP Apps template", async () => {
    const client = await connect(links)
    const { resources } = await client.listResources()
    expect(resources).toContainEqual(
      expect.objectContaining({
        uri: EMAIL_VIEWER_RESOURCE_URI,
        mimeType: "text/html;profile=mcp-app",
      }),
    )
  })

  test("serves the bundled view, allowing images from the links listener only", async () => {
    const client = await connect(links)
    const { contents } = await client.readResource({
      uri: EMAIL_VIEWER_RESOURCE_URI,
    })
    const [content] = contents as unknown as {
      text: string
      _meta: { ui: { csp: { resourceDomains: string[] } } }
    }[]
    expect(content.text).toContain(
      '<iframe id="frame" sandbox="allow-same-origin"',
    )
    // The App SDK's handshake is bundled in, and no </script> cuts it short.
    expect(content.text).toContain("ui/initialize")
    expect(content.text.match(/<\/script>/g)).toHaveLength(1)
    expect(content._meta.ui.csp.resourceDomains).toEqual([
      "http://127.0.0.1:4100",
    ])
  }, 30_000)

  test("allows no image origin without an account", async () => {
    const client = await connect(undefined)
    const { contents } = await client.readResource({
      uri: EMAIL_VIEWER_RESOURCE_URI,
    })
    const [content] = contents as unknown as {
      _meta: { ui: { csp: { resourceDomains: string[] } } }
    }[]
    expect(content._meta.ui.csp.resourceDomains).toEqual([])
  }, 30_000)
})
