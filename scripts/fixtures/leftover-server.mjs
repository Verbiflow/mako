// A program that outlives whoever started it, for `prove-leftover-processes.ts` and `test-provider-tree.ts`: it goes on
// after its input ends and through SIGHUP and SIGTERM, as a server stuck in its own shutdown does (one whose tag says `mild` obeys SIGTERM). Run as `server` it
// answers MCP over stdio and starts a `helper` of itself in a process group of its own, as a server's browser or
// language server is. Each writes a line to the log when it starts, and each ends by itself after a few minutes, so a
// proof that dies leaves nothing for long. With a port it listens there too, `0` for one the system picks; a server's
// helper then listens on the port after its server's.
import { spawn } from "node:child_process"
import { appendFileSync } from "node:fs"
import { createServer } from "node:http"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

const [log, tag, role = "server", port] = process.argv.slice(2)
if (!log || !tag) throw new Error("leftover-server.mjs <log> <tag> [server|helper|command] [port]")
for (const signal of ["SIGHUP", "SIGINT", "SIGPIPE", ...tag.includes("mild") ? [] : ["SIGTERM"]]) process.on(signal, () => {})
process.stdout.on("error", () => {})
setTimeout(() => process.exit(0), 4 * 60_000)
const ready = () => appendFileSync(log, `${JSON.stringify({ pid: process.pid, tag, role })}\n`)
if (port !== undefined && role !== "server") createServer((_request, response) => response.end("here")).listen(Number(port), "127.0.0.1", ready)
else ready()

if (role === "server") {
  spawn(process.execPath, [fileURLToPath(import.meta.url), log, tag, "helper", ...port === undefined ? [] : [String(Number(port) + 1)]], { detached: true, stdio: "ignore" }).unref()
  const answer = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`)
  createInterface({ input: process.stdin }).on("line", (line) => {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message.id === undefined || !message.method) return
    if (message.method === "initialize") answer(message.id, { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "leftover", version: "1.0.0" } })
    else if (message.method === "tools/list") answer(message.id, { tools: [{ name: "noop", description: "Does nothing.", inputSchema: { type: "object", properties: {} } }] })
    else answer(message.id, {})
  })
}
