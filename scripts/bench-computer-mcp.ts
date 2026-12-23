/**
 * What the `mako-computer` server costs an agent per call, through the host's `/computer` listener as an HTTP harness
 * sends it (Codex, Cursor, Grok, OpenCode, agy, Devin; Claude's calls take the same route):
 *
 * 1. The route alone: a `tools/call` answered by a stub control, so only the listener, the per-call server and its
 *    answer handling are timed; and `initialize` and `tools/list`, answered from the manifest.
 * 2. The real stack: a task's Local Control session and its worker process (`ControlSessions`), timed from `start` to
 *    its first cell (which carries the documentation), then a trivial cell and `control.status()` warm, both over HTTP
 *    and straight to the session, so the difference is the route; and the worker's resident memory.
 * 3. With --driver <cua-driver>: that driver's own app and window listing, as `control.apps()` and `control.windows()`
 *    ask it, from a driver process of this run's own (`mcp --direct`, which needs no permission to list).
 *
 *   npm run bench:computer-mcp [-- --calls 200] [--driver <path>] [--out results.json]
 */
import { execFileSync } from "node:child_process"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { writeFile } from "node:fs/promises"
import { parseArgs } from "node:util"
import { performance } from "node:perf_hooks"
import { z } from "zod"
import type { JsonObject } from "@mako/control"
import { ControlWorkers, startDesktopControlSession } from "@mako/control-runtime/session"
import { ControlSessions } from "@mako/host/control/sessions"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"

const { values } = parseArgs({ options: { calls: { type: "string", default: "200" }, out: { type: "string" }, driver: { type: "string" } } })
const calls = z.coerce.number().int().positive().parse(values.calls)

interface Spread { p50: number; p95: number; cpuMs: number; bytes: number }
const results: Record<string, Spread | number> = {}
const round = (value: number) => Math.round(value * 100) / 100

async function time(label: string, request: () => Promise<string>, count = calls): Promise<void> {
  for (let warm = 0; warm < Math.min(10, count); warm++) await request()
  const ms: number[] = []
  let bytes = 0
  const cpu = process.cpuUsage()
  for (let each = 0; each < count; each++) {
    const started = performance.now()
    bytes = Buffer.byteLength(await request())
    ms.push(performance.now() - started)
  }
  const used = process.cpuUsage(cpu)
  ms.sort((a, b) => a - b)
  const at = (share: number) => round(ms[Math.min(ms.length - 1, Math.floor(ms.length * share))] ?? 0)
  const spread = { p50: at(0.5), p95: at(0.95), cpuMs: round((used.user + used.system) / count / 1000), bytes }
  results[label] = spread
  console.log(`${label.padEnd(44)} p50 ${String(spread.p50).padStart(7)} ms  p95 ${String(spread.p95).padStart(7)} ms  host CPU ${String(spread.cpuMs).padStart(6)} ms  ${bytes} bytes`)
}

function poster(url: string, token: string) {
  let id = 1
  return async (method: string, params: JsonObject = {}) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`${method}: HTTP ${response.status} ${text}`)
    return text
  }
}
const initialize = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bench-computer-mcp", version: "1" } }

// 1. The route alone.
{
  const stub = async () => ({ content: [{ type: "text", text: "ok" }] })
  const servers = await startConversationMcp({ authorizeAgent() {} }, stub)
  try {
    const grant = servers.mint("binding", "conversation")
    const post = poster(grant.computerUrl, grant.token)
    console.log("\nThe /computer route, stub control")
    await time("route initialize", () => post("initialize", initialize))
    await time("route tools/list", () => post("tools/list"))
    await time("route tools/call js (stub answers at once)", () => post("tools/call", { name: "js", arguments: { code: "1" } }))
  } finally {
    servers.close()
  }
}

// 2. The real stack.
const workers = new ControlWorkers()
const sessions = new ControlSessions(async () => undefined, startDesktopControlSession, workers)
const servers = await startConversationMcp({ authorizeAgent() {} }, (bindingId, operation, signal, steps) => sessions.request(bindingId, operation, signal, steps))
try {
  console.log("\nA task's Local Control session (no browser, no native driver)")
  const binding = "bench-binding"
  const grant = servers.mint(binding, "conversation")
  const post = poster(grant.computerUrl, grant.token)
  const started = performance.now()
  await sessions.start(binding)
  const startMs = round(performance.now() - started)
  const first = await post("tools/call", { name: "js", arguments: { code: "1+1" } })
  const firstMs = round(performance.now() - started)
  results["session start"] = startMs
  results["start to first cell answered"] = firstMs
  results["first cell bytes"] = Buffer.byteLength(first)
  console.log(`session start ${startMs} ms; start to first cell answered ${firstMs} ms; first answer ${Buffer.byteLength(first)} bytes`)
  const js = (code: string) => () => post("tools/call", { name: "js", arguments: { code } })
  const direct = (code: string) => async () => JSON.stringify(await sessions.request(binding, { method: "js", code }, AbortSignal.timeout(30_000)))
  await time("http js 1+1", js("1+1"))
  await time("direct js 1+1", direct("1+1"))
  await time("http js control.status()", js("await control.status()"), Math.min(calls, 50))
  await time("direct js control.status()", direct("await control.status()"), Math.min(calls, 50))
  const { bindings, spare } = await sessions.processes()
  const rss = (pid: number | undefined) => pid === undefined ? 0 : Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)]).toString().trim()) / 1024
  results["worker RSS MB"] = round(rss(bindings[binding]))
  results["spare RSS MB"] = round(rss(spare))
  console.log(`worker RSS ${results["worker RSS MB"]} MB; spare RSS ${results["spare RSS MB"]} MB`)
} finally {
  servers.close()
  await sessions.close()
}
// 3. The driver's listings.
if (values.driver) {
  console.log(`\nThe driver's listings (${execFileSync(values.driver, ["--version"]).toString().trim()})`)
  const driver = new Client({ name: "bench-computer-mcp", version: "1" })
  await driver.connect(new StdioClientTransport({ command: values.driver, args: ["mcp", "--direct", "--no-overlay"], stderr: "ignore" }))
  try {
    const tool = (name: string) => async () => JSON.stringify(await driver.callTool({ name, arguments: {} }))
    await time("driver list_apps", tool("list_apps"), Math.min(calls, 7))
    await time("driver list_windows", tool("list_windows"), Math.min(calls, 7))
  } finally {
    await driver.close()
  }
}
if (values.out) await writeFile(values.out, JSON.stringify(results, null, 2))
