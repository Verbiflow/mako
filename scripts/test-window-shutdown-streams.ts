import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { WindowShutdown } from "@mako/host/application/window-shutdown"
import { invokeRuntime, subscribeRuntime } from "@mako/host/transport/connection"
import { startWebHost } from "@mako/host/transport/server"
import { localHost } from "../packages/client/src/transport.ts"

/**
 * A stopping host asks only its desk windows to save their drafts, while who holds the host up is a separate question.
 * A reader that says nothing about itself (a `@mako/client` script, the CLI following a conversation, a reader older
 * than the window's own word) follows the host: it holds it up as a client, and a quit never waits for it. An observer
 * (another host, an agent view) does neither. Before this, a host waited at quit for every stream not marked an
 * observer, so one `events()` from `@mako/client` held a quit for the 15 s timeout and then failed it ("A Mako window
 * could not save and close safely").
 */
const root = await mkdtemp(join(tmpdir(), "mako-shutdown-streams-"))
const socket = join(root, "host.sock")
const shutdown = new WindowShutdown()
const host = await startWebHost(socket, async (channel, args, client) => {
  if (channel !== "mako:shutdown-ack") return "null"
  assert.ok(client && shutdown.acknowledge(String(args[0]), client), "the window acknowledges the request it was sent")
  return "null"
}, async () => new Response(""), undefined, { protocol: 1, instanceId: randomUUID(), pid: process.pid, version: "fixture", methods: [] })
const stops: (() => void)[] = []
try {
  // A script following the host through @mako/client, as the CLI does.
  const script = localHost({ socket })
  const heard: string[] = []
  stops.push(script.events((event) => heard.push(event.type)), () => script.close())

  // A reader that says nothing about itself, as one from before windows said so.
  let older = ""
  const bare = request({ agent: false, socketPath: socket, path: "/events", method: "POST", headers: { "x-mako-window": randomUUID() } }, (response) => {
    response.setEncoding("utf8").on("data", (chunk: string) => { older += chunk })
    response.on("error", () => {})
  })
  bare.on("error", () => {})
  bare.end()
  stops.push(() => bare.destroy())

  // Another host watching for its own windows: an observer, which holds nothing.
  const observer = randomUUID()
  let observerReady = false
  stops.push(subscribeRuntime(socket, observer, (packet) => { if (packet.channel === "ready") observerReady = true }, () => undefined, { role: "observer" }))

  // A desk window: it says so, and saves its drafts and acknowledges when asked.
  const window = randomUUID()
  let windowReady = false
  stops.push(subscribeRuntime(socket, window, (packet) => {
    if (packet.channel === "ready") windowReady = true
    else if (packet.type === "app-shutdown")
      void invokeRuntime(socket, window, "mako:shutdown-ack", [JSON.parse(packet.payload).requestId])
  }, () => undefined, { role: "window", history: true }))

  // Every reader is attached once each has heard an event sent after it subscribed.
  for (let tries = 0; !(windowReady && observerReady && heard.includes("notice") && older.includes("\"notice\"")); tries++) {
    assert.ok(tries < 400, "every reader attaches")
    host.event({ type: "notice", level: "info", message: "attached" })
    await delay(5)
  }

  assert.deepEqual(host.windows(), [`web:${window}`], "only the stream that said it's a window is one")
  assert.equal(host.clients().length, 3, "the window, the script and the older reader hold the host up")
  assert.ok(!host.clients().includes(`web:${observer}`), "an observer doesn't")

  const began = performance.now()
  await shutdown.request(host.windows(), (requestId) => host.event({ type: "app-shutdown", requestId, action: "quit" }))
  const tookMs = performance.now() - began
  assert.ok(tookMs < 2_000, `the quit waited only for the window, not the script or the older reader (${Math.round(tookMs)} ms)`)
  await delay(20)
  assert.ok(heard.includes("app-shutdown"), "the script still hears the host is stopping")
  console.log(`Window shutdown over the host socket: only a declared window is asked to save; a @mako/client stream and a reader that says nothing hold the host as clients and are never waited on (${Math.round(tookMs)} ms); an observer holds nothing`)
} finally {
  for (const stop of stops) stop()
  host.close()
  await rm(root, { recursive: true, force: true })
}
