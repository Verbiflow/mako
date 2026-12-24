import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { request, type ClientRequest } from "node:http"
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
/** A reader from an older build: it sends no role, as none did; a desk asked for history. */
function older(history: boolean) {
  const id = randomUUID()
  const state = { client: `web:${id}`, text: "", request: undefined as ClientRequest | undefined }
  state.request = request({ agent: false, socketPath: socket, path: "/events", method: "POST", headers: { "x-mako-window": id, ...history && { "x-mako-history": "1" } } }, (response) => {
    response.setEncoding("utf8").on("data", (chunk: string) => { state.text += chunk })
    response.on("error", () => {})
  })
  state.request.on("error", () => {})
  state.request.end()
  stops.push(() => state.request?.destroy())
  return state
}
/** A reader of this build in `role`. */
function current(role: "window" | "observer") {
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
  const olderDesk = older(true)
  const olderScript = older(false)
  for (let tries = 0; !(window.ready && observer.ready && heard.includes("notice") && olderDesk.text.includes("notice") && olderScript.text.includes("notice")); tries++) {
    assert.ok(tries < 400, "every reader attaches")
    host.event({ type: "notice", level: "info", message: "attached" })
    await delay(5)
  }

  assert.deepEqual(new Set(host.windows()), new Set([window.client, olderDesk.client]), "a declared window and an older desk are waited for")
  assert.ok(!host.windows().includes(olderScript.client), "an older script that asked for no history isn't")
  assert.equal(host.clients().length, 4, "the window, the script, the older desk and the older script hold the host up")
  assert.ok(!host.clients().includes(observer.client), "an observer doesn't")
  assert.equal(host.windowStream(olderDesk.client) !== undefined, true, "an older desk owns its sampling demand, as a window")

  host.event({ type: "app-shutdown", requestId: "fixture-request", action: "quit" })
  for (let tries = 0; !(heard.includes("app-shutdown") && olderScript.text.includes("app-shutdown") && olderDesk.text.includes("app-shutdown")); tries++) {
    assert.ok(tries < 400, "every reader hears the host is stopping")
    await delay(5)
  }

  // An older desk that goes can't answer: the host hears it went, once its last stream has ended.
  assert.deepEqual(left, [])
  olderScript.request?.destroy()
  olderDesk.request?.destroy()
  for (let tries = 0; !left.length; tries++) {
    assert.ok(tries < 400, "the host hears the older desk went")
    await delay(5)
  }
  await delay(20)
  assert.deepEqual(left, [olderDesk.client], "only the older desk's going is told, not the older script's")
  assert.deepEqual(host.windows(), [window.client])
  console.log("Event readers: a declared window and an older desk (no role, history) are waited for at quit, and an older desk's going is told; a @mako/client follower and an older script are followed and never waited for; an observer holds nothing; every reader hears app-shutdown")
} finally {
  for (const stop of stops) stop()
  host.close()
  await rm(root, { recursive: true, force: true })
}
