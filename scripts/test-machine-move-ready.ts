import "./lib/harness-launch-guard.mjs"
import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdirSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { dirname, join } from "node:path"
import type { Writable } from "node:stream"
import { fileURLToPath } from "node:url"
import { MACHINE_RUNTIME_ENV } from "@mako/host/contracts/machine-start"
import { RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { machinePreferencesPath } from "@mako/host/harnesses/machine-preferences"
import { invokeRuntime } from "@mako/host/transport/connection"
import { z } from "zod"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * A real machine host, started as a cloud machine's agent starts it (its channel on fd 3), says which harnesses go on
 * there with a session a Windows folder recorded (`foreignFolder`), so a device sends it those Threads and no others.
 * `test-move-arrival.ts` holds what the answer is made from; this holds that the host itself gives it. No harness starts.
 *
 *   npx tsx scripts/test-machine-move-ready.ts
 */
const root = testScratch("mako-machine-move-ready-")
const HOST_MAIN = join(dirname(fileURLToPath(import.meta.url)), "../packages/host/src/host-main.ts")
const folder = join(root, "work")
const socket = join(root, "run", "host.sock")
mkdirSync(join(root, "home"))
execFileSync("git", ["init", "-q", folder])
// The one thing of its account the host reads before it answers: the preferences, which hold none here.
const gateway = createServer((request, response) => {
  if (request.url !== machinePreferencesPath("m-1")) return void response.writeHead(404).end()
  response.setHeader("content-type", "application/json").end(JSON.stringify({ revision: 1, preferences: {} }))
  gateway.emit("preferences")
}).listen(0, "127.0.0.1")
await once(gateway, "listening")
// SAFETY: a server listening on a TCP port, not a pipe, has an AddressInfo address.
const { port } = gateway.address() as AddressInfo
const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("MAKO_") || name === "MAKO_SEALED"))
Object.assign(env, { HOME: join(root, "home"), MAKO_DATA_ROOT: join(root, "data"), MAKO_WEB_SOCKET: socket, MAKO_TELEMETRY: "off", MAKO_MACHINE_AGENT_FD: "3", [MACHINE_RUNTIME_ENV]: "m-1.g1" })
const host = spawn(process.execPath, [...process.execArgv, HOST_MAIN], { env, stdio: ["ignore", "pipe", "pipe", "pipe"], detached: true })
/** Whether the host is gone, by itself or by a signal. */
const gone = () => host.exitCode !== null || host.signalCode !== null
let said = ""
for (const stream of [host.stdout, host.stderr]) stream?.on("data", (chunk: Buffer) => (said += chunk))
try {
  // SAFETY: fd 3 was opened above as a pipe, which Node gives both ways.
  const agent = host.stdio[3] as Writable
  const linked = Promise.race([
    once(gateway, "preferences", { signal: AbortSignal.timeout(60_000) }),
    once(host, "exit").then(([code, signal]) => Promise.reject(new Error(`The host ended before it linked: ${signal ?? code}`))),
  ])
  for (const message of [{ type: "workspace", path: folder }, { type: "link", gatewayUrl: `http://127.0.0.1:${port}`, runtimeId: "m-1.g1", credential: "machine-credential-for-a-test", machine: "m-1", generation: 1 }])
    agent.write(`${JSON.stringify(message)}\n`)
  await linked
  const answer = await (async () => {
    for (const deadline = Date.now() + 60_000; ; await new Promise((resolve) => setTimeout(resolve, 50)))
      try {
        return await invokeRuntime(socket, randomUUID(), "mako:move-ready", [{ folder }])
      } catch (error) {
        // Not listening yet; any answer of its own, a refusal too, ends the wait.
        if (!(error instanceof RuntimeDisconnectedError) || gone() || Date.now() > deadline) throw error
      }
  })()
  const { foreignFolder } = z.object({ foreignFolder: z.array(z.string()).optional() }).loose().parse(answer)
  assert.deepEqual([...foreignFolder ?? []].sort(), ["antigravity", "claude", "codex", "cursor", "devin", "grok", "opencode"])
  // The clean-up below then meets what a crash leaves, a host gone by a signal, and mustn't fail over it: that would
  // hide why the test did.
  const ended = once(host, "exit")
  host.kill("SIGKILL")
  await ended
  console.log("PASS: a machine's own host names the harnesses that go on there from a Windows folder")
} catch (error) {
  console.error(said.slice(-4_000))
  throw error
} finally {
  // The host and anything it began: the group is this test's own.
  gateway.close()
  gateway.closeAllConnections()
  try { process.kill(-host.pid!, "SIGKILL") } catch { /* None of them is left. */ }
}
