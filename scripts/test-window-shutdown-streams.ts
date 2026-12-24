import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { subscribeRuntime } from "@mako/host/transport/connection"
import { startWebHost } from "@mako/host/transport/server"
import { localHost } from "../packages/client/src/transport.ts"

/**
 * What the host makes of each reader of its events (docs/updates-and-exit.md). A stopping host waits for windows: a
 * desk that says it's one, or a desk from an older build, which says nothing and asks for history as every desk did.
 * Everything else is followed and never waited for: a follower (`@mako/client`, the CLI; this build says so), an older
 * script that says nothing and asks for no history, and an observer, which also holds nothing. Before this, a host
 * waited at quit for every stream not marked an observer, so one `events()` from `@mako/client` held a quit for the
 * 15 s timeout and then failed it ("A Mako window could not save and close safely").
 */
const root = await mkdtemp(join(tmpdir(), "mako-shutdown-streams-"))
const socket = join(root, "host.sock")
const host = await startWebHost(socket, async () => "null", async () => new Response(""), undefined, { protocol: 1, instanceId: randomUUID(), pid: process.pid, version: "fixture", methods: [] })
const stops: (() => void)[] = []
const left: string[] = []
stops.push(host.olderLeft((client) => left.push(client)))
/**
 * A reader from an older build: it sends no role, as none did; a desk asked for history. `id` opens another stream for
 * a desk already open (a reload), and a `stalled` one stops reading once it has heard the host is stopping.
 */
function older(history: boolean, { id = randomUUID(), stalled = false } = {}) {
  const heard = { text: "" }
  const sent = request({ agent: false, socketPath: socket, path: "/events", method: "POST", headers: { "x-mako-window": id, ...history && { "x-mako-history": "1" } } }, (response) => {
    response.setEncoding("utf8").on("data", (chunk: string) => {
      heard.text += chunk
      if (stalled && heard.text.includes("app-shutdown")) response.pause()
    })
    response.on("error", () => {})
  })
  sent.on("error", () => {})
  sent.end()
  stops.push(() => sent.destroy())
  return { id, client: `web:${id}`, request: sent, get text() { return heard.text } }
}
/** A reader of this build in `role`; one that doesn't say is a follower, even when it asks for history as a dev script may. */
function current(role?: "window" | "observer") {
  const id = randomUUID()
  const state = { client: `web:${id}`, ready: false }
  stops.push(subscribeRuntime(socket, id, (packet) => { if (packet.channel === "ready") state.ready = true }, () => undefined, { role, history: true }))
  return state
}
try {
  const script = localHost({ socket })
  const heard: string[] = []
  stops.push(script.events((event) => heard.push(event.type)), () => script.close())
  const window = current("window")
  const observer = current("observer")
  const historyFollower = current()
  const olderDesk = older(true)
  const reloaded = older(true)
  const reload = older(true, { id: reloaded.id })
  const stalledDesk = older(true, { stalled: true })
  const olderScript = older(false)
  const olders = [olderDesk, reloaded, reload, stalledDesk, olderScript]
  for (let tries = 0; !(window.ready && observer.ready && historyFollower.ready && heard.includes("notice") && olders.every((reader) => reader.text.includes("notice"))); tries++) {
    assert.ok(tries < 400, "every reader attaches")
    host.event({ type: "notice", level: "info", message: "attached" })
    await delay(5)
  }

  assert.deepEqual(new Set(host.windows()), new Set([window.client, olderDesk.client, reloaded.client, stalledDesk.client]), "a declared window and older desks are waited for")
  assert.ok(!host.windows().includes(olderScript.client), "an older script that asked for no history isn't")
  assert.ok(!host.windows().includes(historyFollower.client), "nor is a reader of this build that says no role, though it asked for history")
  assert.ok(host.clients().includes(historyFollower.client), "it holds the host up as a follower")
  assert.equal(new Set(host.clients()).size, 7, "the window, the script, the history-asking follower, the three older desks and the older script hold the host up")
  assert.ok(!host.clients().includes(observer.client), "an observer doesn't")
  assert.equal(host.windowStream(olderDesk.client) !== undefined, true, "an older desk owns its sampling demand, as a window")

  host.event({ type: "app-shutdown", requestId: "fixture-request", action: "quit" })
  for (let tries = 0; !(heard.includes("app-shutdown") && olders.every((reader) => reader.text.includes("app-shutdown"))); tries++) {
    assert.ok(tries < 400, "every reader hears the host is stopping")
    await delay(5)
  }

  // A desk that stops reading is let go by the host (64 MiB queued). That isn't the desk's word: it may still be saving.
  const filler = "x".repeat(1024 * 1024)
  for (let tries = 0; host.windows().includes(stalledDesk.client); tries++) {
    assert.ok(tries < 200, "the host lets go of a desk that stopped reading")
    host.event({ type: "notice", level: "info", message: filler }, stalledDesk.client)
    await delay(1)
  }
  await delay(20)
  assert.deepEqual(left, [], "a stream the host let go isn't the older desk's word")

  // A reload opens the desk's next stream before its last ends: it has gone only once its last stream has.
  reloaded.request.destroy()
  await delay(50)
  assert.deepEqual(left, [], "an older desk that reloads hasn't gone")
  reload.request.destroy()
  for (let tries = 0; !left.length; tries++) {
    assert.ok(tries < 400, "the host hears the reloaded desk went")
    await delay(5)
  }
  assert.deepEqual(left, [reloaded.client], "its going is told once its last stream ends")
  left.length = 0

  // An older desk that goes can't answer: the host hears it went, once its last stream has ended.
  assert.deepEqual(left, [])
  olderScript.request.destroy()
  olderDesk.request.destroy()
  for (let tries = 0; !left.length; tries++) {
    assert.ok(tries < 400, "the host hears the older desk went")
    await delay(5)
  }
  await delay(20)
  assert.deepEqual(left, [olderDesk.client], "only the older desk's going is told, not the older script's")
  assert.deepEqual(host.windows(), [window.client])
  console.log("Event readers: a declared window and an older desk (no role, history) are waited for at quit; an older desk's going is told once its last stream ends, never when the host let it go for not reading; a @mako/client follower, a follower of this build that asks for history and an older script are followed and never waited for; an observer holds nothing; every reader hears app-shutdown")
} finally {
  for (const stop of stops) stop()
  host.close()
  await rm(root, { recursive: true, force: true })
}
