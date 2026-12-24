import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { request } from "node:http"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { invokeRuntime } from "@mako/host/transport/connection"
import { startDevHost } from "./lib/dev-host.mjs"

/**
 * On real profile hosts (throwaway ones, built from this checkout), what a quit waits for (docs/updates-and-exit.md):
 * - A `@mako/client` stream following the host holds it up as a client, so the host doesn't stop for idleness under a
 *   script or the CLI mid-stream, and a quit never waits for it. Until 2026-12-24 the same stream made the quit wait
 *   15 s and fail.
 * - A desk from an older build (no role, history) is waited for: the quit goes on when it has saved and said so, or
 *   when its stream ends, and its word reaches a host that's still up.
 * - A script from an older build (no role, no history) that never answers is never waited for.
 * - A window whose stream is lost before it reads the request hears it again on its next stream, and its word ends the
 *   wait. Until this, the request went once, so such a window never answered and the quit failed at 15 s.
 * What holds the host is read from its own idle watch line (`host.log`), written each time that changes.
 */
const { localHost } = await import("@mako/client")
const ANSWER_MS = 300

/** A reader from an older build: no role. A desk asks for history and, `answerMs` after the quit's request, says it saved or goes. */
function older(socket, { desk, answer }) {
  const id = randomUUID()
  const state = { said: undefined, text: "" }
  const asked = request({ agent: false, socketPath: socket, path: "/events", method: "POST", headers: { "x-mako-window": id, ...desk && { "x-mako-history": "1" } } }, (response) => {
    response.setEncoding("utf8").on("data", (chunk) => {
      state.text += chunk
      const requestId = /app-shutdown[^\n]*?requestId\\?":\\?"([0-9a-f-]{36})/.exec(state.text)?.[1]
      if (!desk || !requestId || state.said !== undefined) return
      state.said = "pending"
      setTimeout(() => {
        if (answer === "close") { asked.destroy(); state.said = "closed"; return }
        invokeRuntime(socket, id, "mako:shutdown-ack", [requestId]).then(() => { state.said = "taken" }, (error) => { state.said = `refused: ${error.message}` })
      }, ANSWER_MS)
    })
    response.on("error", () => {})
  })
  asked.on("error", () => {})
  asked.end()
  return { state, stop: () => asked.destroy() }
}

async function quit(host) {
  const began = performance.now()
  const state = await host.call("mako:lifecycle-command", { kind: "wait", action: "quit" })
  return { operation: state.operation, tookMs: Math.round(performance.now() - began) }
}

const said = []
{
  const host = await startDevHost({ name: "quit-readers" })
  const log = join(host.paths.data, "logs", "host.log")
  const holds = () => existsSync(log)
    ? readFileSync(log, "utf8").split("\n").filter((line) => line.includes("idle watch")).map((line) => /holds="([^"]*)"/.exec(line)?.[1] ?? "")
    : []
  const until = async (test, what, ms = 20_000) => {
    for (const end = Date.now() + ms; !test(); await delay(100)) if (Date.now() > end) throw new Error(`${what}; the idle watch said: ${JSON.stringify(holds())}`)
  }
  const readers = []
  let client
  try {
    await until(() => holds().length > 0, "the idle watch speaks")
    assert.ok(!holds().at(-1).includes("client"), "nothing but the launcher holds the host before the script follows it")
    client = localHost({ socket: host.socket })
    const heard = []
    readers.push(client.events((event) => heard.push(event.type)))
    await until(() => holds().at(-1)?.includes("1 client"), "a following @mako/client stream holds the host up")
    said.push(`a @mako/client stream holds the idle host ("${holds().at(-1)}")`)

    const desk = older(host.socket, { desk: true, answer: "ack" })
    const script = older(host.socket, { desk: false })
    readers.push(desk.stop, script.stop)
    await until(() => holds().at(-1)?.includes("3 clients"), "the older readers attach")
    const { operation, tookMs } = await quit(host)
    assert.notEqual(operation.kind, "error", `the quit went ahead: ${JSON.stringify(operation)}`)
    assert.ok(tookMs >= ANSWER_MS, `the quit waited for the older desk to say it saved (${tookMs} ms)`)
    assert.ok(tookMs < ANSWER_MS + 2_000, `and for nothing else: not the @mako/client stream, not the older script (${tookMs} ms)`)
    await until(() => desk.state.said !== "pending", "the older desk's word is answered")
    assert.equal(desk.state.said, "taken", "the older desk's word reached a host still up")
    assert.ok(heard.includes("app-shutdown") && script.state.text.includes("app-shutdown"), "the followers heard the host is stopping")
    said.push(`a quit with an older desk, an older script that never answers and a @mako/client stream open waited only for the older desk's word (${tookMs} ms, the desk answering after ${ANSWER_MS} ms)`)
  } finally {
    for (const stop of readers) stop()
    client?.close()
    await host.stop()
  }
}
{
  const host = await startDevHost({ name: "quit-readers-gone" })
  const desk = older(host.socket, { desk: true, answer: "close" })
  const script = older(host.socket, { desk: false })
  try {
    for (let tries = 0; !(desk.state.text.includes("ready") && script.state.text.includes("ready")); tries++) {
      assert.ok(tries < 400, "the older readers attach")
      await delay(25)
    }
    const { operation, tookMs } = await quit(host)
    assert.notEqual(operation.kind, "error", `the quit went ahead: ${JSON.stringify(operation)}`)
    assert.equal(desk.state.said, "closed")
    assert.ok(tookMs >= ANSWER_MS && tookMs < ANSWER_MS + 2_000, `an older desk's going ended the wait for it (${tookMs} ms)`)
    said.push(`an older desk that went without a word ended the wait for it (${tookMs} ms)`)
  } finally {
    desk.stop()
    script.stop()
    await host.stop()
  }
}
{
  const host = await startDevHost({ name: "quit-readers-again" })
  const id = randomUUID()
  const streams = []
  /** One of the window's streams; `lost` drops it on the request, unanswered, and opens the next. */
  const open = (lost) => {
    const state = { text: "", heard: false }
    const asked = request({ agent: false, socketPath: host.socket, path: "/events", method: "POST", headers: { "x-mako-window": id, "x-mako-window-stream": "1", "x-mako-history": "1" } }, (response) => {
      response.setEncoding("utf8").on("data", (chunk) => {
        state.text += chunk
        const requestId = /app-shutdown[^\n]*?requestId\\?":\\?"([0-9a-f-]{36})/.exec(state.text)?.[1]
        if (!requestId || state.heard) return
        state.heard = true
        if (lost) { asked.destroy(); open(false); return }
        void invokeRuntime(host.socket, id, "mako:shutdown-ack", [requestId]).catch(() => {})
      })
      response.on("error", () => {})
    })
    asked.on("error", () => {})
    asked.end()
    streams.push({ state, stop: () => asked.destroy() })
  }
  try {
    open(true)
    for (let tries = 0; !streams[0].state.text.includes("ready"); tries++) {
      assert.ok(tries < 400, "the window attaches")
      await delay(25)
    }
    const { operation, tookMs } = await quit(host)
    assert.notEqual(operation.kind, "error", `the quit went ahead: ${JSON.stringify(operation)}`)
    assert.equal(streams.length, 2, "the window opened its next stream")
    assert.ok(streams[1].state.heard, "its next stream heard the request again")
    assert.ok(tookMs < 2_000, `its word there ended the wait (${tookMs} ms)`)
    said.push(`a window whose stream was lost before it answered heard the request again on its next stream and its word ended the wait (${tookMs} ms)`)
  } finally {
    for (const stream of streams) stream.stop()
    await host.stop()
  }
}
console.log(`Quit and readers on real profile hosts: ${said.join("; ")}`)
