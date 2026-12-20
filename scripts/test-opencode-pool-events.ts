// A shared OpenCode server's events reach only the conversation they belong to (`OpenCodeEventRoute`), and one stream
// feeds every conversation on the server (`OpenCodeEventFanout`), in `packages/host/src/harnesses/opencode/pool.ts`.
import assert from "node:assert/strict"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import type { JsonObject } from "@mako/host/contracts/json"
import { OpenCodeEventFanout, OpenCodeEventRoute, type RoutedEvent } from "@mako/host/harnesses/opencode/pool"

/** An event as the stream gives it, as far as routing reads it: its type, the folder it names, its data. */
function event(type: string, data: JsonObject, directory?: string): RoutedEvent {
  return { type, data, ...directory && { location: { directory } } }
}
const Session = z.object({ sessionID: z.string() })

const root = await realpath(await mkdtemp(join(tmpdir(), "mako-opencode-pool-events-")))
try {
  const folderA = join(root, "a")
  const folderB = join(root, "b")

  // Routing.
  const a = new OpenCodeEventRoute(folderA)
  const b = new OpenCodeEventRoute(folderB)
  a.adopt("ses_a")
  b.adopt("ses_b")
  const both = (e: RoutedEvent) => [a.accepts(e), b.accepts(e)]
  // Session events: by the session alone, whatever location they carry, and whether or not they carry one.
  assert.deepEqual(both(event("session.text.delta", { sessionID: "ses_a", delta: "hi" }, folderA)), [true, false])
  assert.deepEqual(both(event("session.execution.started", { sessionID: "ses_b" })), [false, true])
  assert.deepEqual(both(event("session.usage.updated", { sessionID: "ses_a" })), [true, false])
  // A session in A's folder that isn't A's (one an earlier conversation there left running) is nobody's.
  assert.deepEqual(both(event("session.text.delta", { sessionID: "ses_old" }, folderA)), [false, false])
  // A subagent becomes its parent's conversation's when it is created, and so do its own subagents.
  assert.deepEqual(both(event("session.created", { sessionID: "ses_a1", parentID: "ses_a" }, folderA)), [true, false])
  assert.deepEqual(both(event("session.tool.called", { sessionID: "ses_a1" })), [true, false])
  assert.deepEqual(both(event("session.created", { sessionID: "ses_a2", parentID: "ses_a1" }, folderA)), [true, false])
  assert.deepEqual(both(event("permission.asked", { sessionID: "ses_a2" })), [true, false])
  // B's subagent stays B's.
  assert.deepEqual(both(event("session.created", { sessionID: "ses_b1", parentID: "ses_b" }, folderB)), [false, true])
  assert.deepEqual(both(event("session.step.ended", { sessionID: "ses_b1" })), [false, true])
  // Folder events: by the folder, as given or by its real path.
  assert.deepEqual(both(event("shell.created", { info: { id: "sh_1" } }, folderB)), [false, true])
  assert.deepEqual(both(event("plugin.updated", {}, folderA)), [true, false])
  assert.deepEqual(both(event("mcp.status.changed", { server: "mako" }, join(folderA, "..", "a"))), [true, false])
  // Neither a session nor a folder: nobody's.
  assert.deepEqual(both(event("experimental.job.updated", { info: {} })), [false, false])
  assert.deepEqual(both(event("installation.updated", { version: "2.5.2" })), [false, false])

  // Fan-out: one stream for every conversation on the server.
  const hello = event("server.connected", {})
  let opened = 0
  let push: (e: RoutedEvent) => void = () => {}
  let fail: (error: Error) => void = () => {}
  const fanout = new OpenCodeEventFanout<RoutedEvent>(async function* (signal) {
    opened++
    const queue: RoutedEvent[] = [hello]
    let wake = () => {}
    let failed: Error | undefined
    push = (e) => { queue.push(e); wake() }
    fail = (error) => { failed = error; wake() }
    while (!signal.aborted) {
      const next = queue.shift()
      if (next) { yield next; continue }
      if (failed) throw failed
      await new Promise<void>((resolve) => { wake = resolve; signal.addEventListener("abort", () => resolve(), { once: true }) })
    }
  })
  const read = (route: OpenCodeEventRoute, signal: AbortSignal) => {
    const seen: string[] = []
    const done = (async () => {
      for await (const e of fanout.subscribe((x) => route.accepts(x), signal)) {
        const session = Session.safeParse(e.data)
        seen.push(`${e.type}${session.success ? ` ${session.data.sessionID}` : ""}`)
      }
    })()
    return { seen, done }
  }
  const tick = () => new Promise((resolve) => setTimeout(resolve, 10))
  const stopA = new AbortController()
  const stopB = new AbortController()
  const readA = read(a, stopA.signal)
  await tick()
  const readB = read(b, stopB.signal)
  await tick()
  assert.equal(opened, 1, "the second conversation joins the stream the first opened")
  push(event("session.text.delta", { sessionID: "ses_a" }))
  push(event("session.text.delta", { sessionID: "ses_b" }))
  push(event("session.text.delta", { sessionID: "ses_other" }))
  await tick()
  assert.deepEqual(readA.seen, ["server.connected", "session.text.delta ses_a"])
  assert.deepEqual(readB.seen, ["server.connected", "session.text.delta ses_b"], "a late subscriber still starts with server.connected")

  // One conversation leaving doesn't end the others' stream.
  stopA.abort(new Error("closed"))
  await assert.rejects(readA.done, /closed/)
  push(event("session.text.delta", { sessionID: "ses_b" }))
  await tick()
  assert.equal(readB.seen.length, 3)

  // The stream failing ends every subscription with its error; the next subscriber opens another.
  fail(new Error("stream lost"))
  await assert.rejects(readB.done, /stream lost/)
  const again = read(b, new AbortController().signal)
  await tick()
  assert.equal(opened, 2)
  assert.deepEqual(again.seen, ["server.connected"])
  console.log("opencode pool events: ok")
} finally {
  await rm(root, { recursive: true, force: true })
}
