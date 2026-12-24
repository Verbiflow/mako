import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { WindowShutdown } from "@mako/host/application/window-shutdown"
import { invokeRuntime, subscribeRuntime } from "@mako/host/transport/connection"
import { startWebHost } from "@mako/host/transport/server"
import { localHost } from "../packages/client/src/transport.ts"

/**
 * A stopping host asks every reader to save and close, and waits only for its desk windows; who holds the host up is a
 * separate question. A reader that says nothing about itself (a `@mako/client` script, the CLI following a
 * conversation, a desk from before windows said so) follows the host: it holds it up as a client, hears the request,
 * and its word is taken but never waited for. An observer (another host, an agent view) holds nothing. Before this, a
 * host waited at quit for every stream not marked an observer, so one `events()` from `@mako/client` held a quit for
 * the 15 s timeout and then failed it ("A Mako window could not save and close safely").
 */
const root = await mkdtemp(join(tmpdir(), "mako-shutdown-streams-"))
const socket = join(root, "host.sock")
const shutdown = new WindowShutdown()
const acknowledged: string[] = []
const host = await startWebHost(socket, async (channel, args, client) => {
  if (channel !== "mako:shutdown-ack" || !client) return "null"
  // As the host's own handler (`application/index.ts`): a word it won't take is an error the window shows.
  if (!shutdown.acknowledge(String(args[0]), client)) throw new Error("The shutdown request is no longer active.")
  acknowledged.push(client)
  return "null"
}, async () => new Response(""), undefined, { protocol: 1, instanceId: randomUUID(), pid: process.pid, version: "fixture", methods: [] })
const stops: (() => void)[] = []
const ackFailures: string[] = []
/** A reader that saves and acknowledges when asked, as a desk does: `role` says whether it declares itself. */
const desk = (role?: "window") => {
  const client = randomUUID()
  const state = { client: `web:${client}`, ready: false, asked: 0 }
  stops.push(subscribeRuntime(socket, client, (packet) => {
    if (packet.channel === "ready") state.ready = true
    else if (packet.type === "app-shutdown") {
      state.asked++
      invokeRuntime(socket, client, "mako:shutdown-ack", [JSON.parse(packet.payload).requestId])
        .catch((error: unknown) => ackFailures.push(`${state.client}: ${String(error)}`))
    }
  }, () => undefined, { history: true, ...role && { role } }))
  return state
}
try {
  // A script following the host through @mako/client, as the CLI does.
  const script = localHost({ socket })
  const heard: string[] = []
  stops.push(script.events((event) => heard.push(event.type)), () => script.close())
  // A desk from before windows said so: it says nothing, and acknowledges when asked.
  const older = desk()
  // Another host watching for its own windows: an observer.
  const observer = randomUUID()
  let observerReady = false
  stops.push(subscribeRuntime(socket, observer, (packet) => { if (packet.channel === "ready") observerReady = true }, () => undefined, { role: "observer" }))

  for (let tries = 0; !(older.ready && observerReady && heard.includes("notice")); tries++) {
    assert.ok(tries < 400, "every reader attaches")
    host.event({ type: "notice", level: "info", message: "attached" })
    await delay(5)
  }
  assert.deepEqual(host.windows(), [], "no stream said it's a window")
  assert.equal(host.clients().length, 2, "the script and the older desk hold the host up")
  assert.ok(!host.clients().includes(`web:${observer}`), "an observer doesn't")

  // With no window, the host goes on at once, and every reader still hears it's stopping.
  let began = performance.now()
  await shutdown.request(host.windows(), (requestId) => host.event({ type: "app-shutdown", requestId, action: "quit" }))
  assert.ok(performance.now() - began < 100, "nothing is waited for")
  for (let tries = 0; !(heard.includes("app-shutdown") && acknowledged.includes(older.client)); tries++) {
    assert.ok(tries < 400, `the script and the older desk hear the request, and the older desk's word is taken (${ackFailures.join("; ")})`)
    await delay(5)
  }

  // Beside a window that says so, the older desk is asked too, and its word doesn't fail.
  const window = desk("window")
  for (let tries = 0; !window.ready; tries++) {
    assert.ok(tries < 400, "the window attaches")
    await delay(5)
  }
  assert.deepEqual(host.windows(), [window.client], "only the stream that said it's a window is one")
  acknowledged.length = 0
  began = performance.now()
  await shutdown.request(host.windows(), (requestId) => host.event({ type: "app-shutdown", requestId, action: "quit" }))
  const tookMs = performance.now() - began
  assert.ok(acknowledged.includes(window.client), "the quit went on when the window said it had saved")
  assert.ok(tookMs < 2_000, `the quit waited only for the window, not the script or the older desk (${Math.round(tookMs)} ms)`)
  for (let tries = 0; !acknowledged.includes(older.client); tries++) {
    assert.ok(tries < 400, `the older desk's word is taken beside the window's (${ackFailures.join("; ")})`)
    await delay(5)
  }
  assert.deepEqual(ackFailures, [], "no reader's word was refused")
  console.log(`Window shutdown over the host socket: every reader hears the request, with or without a window; only a declared window is waited for (${Math.round(tookMs)} ms); an older desk's word is taken, never refused; a @mako/client stream and an older desk hold the host as clients, an observer holds nothing`)
} finally {
  for (const stop of stops) stop()
  host.close()
  await rm(root, { recursive: true, force: true })
}
