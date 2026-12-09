import type { ImapFlow } from "imapflow"
import { afterEach, describe, expect, test, vi } from "vitest"
import { fakeClient } from "./fake-imap.js"
import { IDLE_RECONNECT_MS, sharedConnection } from "./imap.js"

describe("sharedConnection", () => {
  test("connects on the first call and reuses the connection after", async () => {
    const { client, createClient, imap } = fakeClient([])
    expect(createClient).not.toHaveBeenCalled()

    await imap(async () => {})
    await imap(async () => {})

    expect(createClient).toHaveBeenCalledOnce()
    expect(client.connect).toHaveBeenCalledOnce()
  })

  test("connects again once the connection dropped", async () => {
    const { client, imap } = fakeClient([])
    await imap(async () => {})

    client.close() // the server hung up
    await imap(async () => {})

    expect(client.connect).toHaveBeenCalledTimes(2)
  })

  test("tries again on the next call after a failed connect", async () => {
    const { client, imap } = fakeClient([])
    client.connect.mockRejectedValueOnce(new Error("ECONNREFUSED"))

    await expect(imap(async () => {})).rejects.toThrow(
      "IMAP connection error: ECONNREFUSED",
    )
    expect(client.close).toHaveBeenCalled()
    await expect(imap(async () => "ok")).resolves.toBe("ok")
  })

  test("runs calls one at a time, and a failed call does not stop the next", async () => {
    const { imap } = fakeClient([])
    const order: string[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))

    const first = imap(async () => {
      order.push("first starts")
      await held
      order.push("first ends")
      throw new Error("boom")
    })
    const second = imap(async () => {
      order.push("second")
    })
    await Promise.resolve()
    release()

    await expect(first).rejects.toThrow("boom")
    await second
    expect(order).toEqual(["first starts", "first ends", "second"])
  })

  test("close logs out after the running call", async () => {
    const { client, imap } = fakeClient([])
    const call = imap(async () => {})
    await imap.close()

    await call
    expect(client.logout).toHaveBeenCalledOnce()
    expect(client.usable).toBe(false)
  })

  describe("after the connection sat idle", () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    // Two connections in turn: the first goes silently dead after its
    // first call (still usable, never answers), the second works.
    const twoConnections = () => {
      const old = fakeClient([{ path: "INBOX", messages: [] }]).client
      const fresh = fakeClient([{ path: "INBOX", messages: [] }]).client
      const createClient = vi
        .fn<() => ImapFlow>()
        .mockReturnValueOnce(old as unknown as ImapFlow)
        .mockReturnValueOnce(fresh as unknown as ImapFlow)
      return { old, fresh, createClient, imap: sharedConnection(createClient) }
    }

    test("a call after the threshold runs on a fresh connection, nothing on the old one", async () => {
      vi.useFakeTimers()
      const { old, fresh, createClient, imap } = twoConnections()
      await imap((c) => c.list())
      old.list.mockImplementation(() => new Promise(() => {}))

      vi.advanceTimersByTime(IDLE_RECONNECT_MS + 1)
      const folders = await imap((c) => c.list())

      expect(folders.map((f) => f.path)).toEqual(["INBOX"])
      expect(createClient).toHaveBeenCalledTimes(2)
      expect(old.list).toHaveBeenCalledOnce()
      expect(fresh.list).toHaveBeenCalledOnce()
      // Dropped without a LOGOUT round trip on a socket that may be dead.
      expect(old.close).toHaveBeenCalled()
      expect(old.logout).not.toHaveBeenCalled()
    })

    test("calls within the threshold keep sharing one connection", async () => {
      vi.useFakeTimers()
      const { createClient, imap } = twoConnections()
      for (let i = 0; i < 5; i++) {
        await imap((c) => c.list())
        vi.advanceTimersByTime(IDLE_RECONNECT_MS)
      }

      expect(createClient).toHaveBeenCalledOnce()
    })

    test("a command that fails is reported, never sent again", async () => {
      vi.useFakeTimers()
      const { old, fresh, imap } = twoConnections()
      await imap(async () => {})
      vi.advanceTimersByTime(IDLE_RECONNECT_MS + 1)
      fresh.append.mockRejectedValueOnce(new Error("ECONNRESET"))

      await expect(imap((c) => c.append("Drafts", "draft"))).rejects.toThrow(
        "ECONNRESET",
      )

      expect(old.append).not.toHaveBeenCalled()
      expect(fresh.append).toHaveBeenCalledOnce()
    })
  })
})
