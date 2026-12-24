import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { startDevHost } from "./lib/dev-host.mjs"

/**
 * On a real profile host (a throwaway one, built from this checkout): a `@mako/client` stream following the host holds
 * it up as a client, so the host doesn't stop for idleness under a script or the CLI mid-stream, and a quit asked while
 * it's open doesn't wait for it, since only a desk window holds drafts to save. Until 2026-12-24 the same stream made
 * the quit wait 15 s and fail. What holds the host is read from the host's own idle watch line (`host.log`), written
 * each time that changes (docs/daemons.md).
 */
const { localHost } = await import("@mako/client")
const host = await startDevHost({ name: "follower-holds" })
const log = join(host.paths.data, "logs", "host.log")
const holds = () => existsSync(log)
  ? readFileSync(log, "utf8").split("\n").filter((line) => line.includes("idle watch")).map((line) => /holds="([^"]*)"/.exec(line)?.[1] ?? "")
  : []
const until = async (test, what, ms = 20_000) => {
  for (const end = Date.now() + ms; !test(); await delay(100)) if (Date.now() > end) throw new Error(`${what}; the idle watch said: ${JSON.stringify(holds())}`)
}
let client
try {
  await until(() => holds().length > 0, "the idle watch speaks")
  assert.ok(!holds().at(-1).includes("client"), "nothing but the launcher holds the host before the script follows it")

  client = localHost({ socket: host.socket })
  const heard = []
  const stop = client.events((event) => heard.push(event.type))
  await until(() => holds().at(-1)?.includes("1 client"), "a following @mako/client stream holds the host up")

  const began = performance.now()
  const state = await host.call("mako:lifecycle-command", { kind: "wait", action: "quit" })
  const tookMs = Math.round(performance.now() - began)
  assert.notEqual(state.operation.kind, "error", `the quit went ahead: ${JSON.stringify(state.operation)}`)
  assert.ok(tookMs < 2_000, `the quit didn't wait for the script (${tookMs} ms)`)
  stop()
  console.log(`Follower and quit on a real profile host: a @mako/client stream holds the idle host up ("${holds().findLast((said) => said.includes("client"))}"), and a quit with it open went ahead in ${tookMs} ms`)
} finally {
  client?.close()
  await host.stop()
}
