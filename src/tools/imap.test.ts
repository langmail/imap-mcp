import { describe, expect, test } from "vitest"
import { fakeClient } from "./fake-imap.js"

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
})
