import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import { claimDaemon, connectDaemon, PROTOCOL_VERSION, serveCatalog } from "../packages/sessions/src/daemon.ts"
import { SessionCatalog } from "../packages/sessions/src/catalog.ts"
import type { RecordsLink } from "../packages/sessions/src/record-sync.ts"
import { daemonIsForeign, retireForeignDaemon } from "../packages/host/src/threads/daemon-vintage.ts"

// A sync daemon of another build, as an earlier one answers: its own protocol on ping, and every request it doesn't know
// refused. "obliging" leaves when asked to retire; "stubborn" ignores it, as a daemon stuck in its work would.
const OlderRequest = z.object({ id: z.number(), op: z.string() })
type OlderAnswer = { ok: true; result: unknown } | { ok: false; error: string }

/** A catalog with no harnesses that keeps the links it is given, on nothing of the person's: no archive, read only. */
class LinkTaking extends SessionCatalog {
  readonly taken: Array<RecordsLink | null> = []
  override syncCopies(link: RecordsLink | null): void {
    this.taken.push(link)
  }
}

if (process.argv[2] === "older") {
  const [socket, mode] = [process.argv[3]!, process.argv[4]]
  const claim = await claimDaemon(socket)
  const server = createServer((connection) => {
    let pending = ""
    connection.on("data", (chunk) => {
      pending += chunk
      for (let end = pending.indexOf("\n"); end >= 0; end = pending.indexOf("\n")) {
        const request = OlderRequest.parse(JSON.parse(pending.slice(0, end)))
        pending = pending.slice(end + 1)
        const answer = (frame: OlderAnswer) => connection.write(`${JSON.stringify({ id: request.id, ...frame })}\n`)
        if (request.op === "ping") answer({ ok: true, result: { pid: process.pid, startedAt: Date.now(), sessions: 0, version: PROTOCOL_VERSION - 1, script: "/Applications/Mako.app/older/daemon-main.js" } })
        else if (request.op === "retire" && mode === "obliging") {
          answer({ ok: true, result: null })
          server.close()
          void claim.release().then(() => process.exit(0))
        } else if (request.op === "retire") answer({ ok: true, result: null })
        else answer({ ok: false, error: `The sync daemon couldn't read this ${request.op} request: it may come from another Mako build (protocol ${PROTOCOL_VERSION - 1})` })
      }
    })
  })
  server.listen(socket, () => console.log("serving"))
} else {
  const root = await mkdtemp(join(tmpdir(), "mako-daemon-vintage-"))
  const children: ChildProcess[] = []
  try {
    const socket = join(root, "syncd.sock")
    // A link the size the cloud's ML-DSA-65 connection tokens make (about 4.7 KB).
    const link: RecordsLink = { id: "https://gateway.example/v1/devices/d/records", base: "https://gateway.example/v1/devices/d/records", authorization: `Bearer ${"t".repeat(4_700)}` }
    const catalog = new LinkTaking([], { readOnly: true })

    for (const mode of ["obliging", "stubborn"] as const) {
      const older = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), "older", socket, mode], { stdio: ["ignore", "pipe", "inherit"] })
      children.push(older)
      const exited = once(older, "exit")
      await once(older.stdout!, "data")

      // What the person's host met: a daemon that refuses every link it is given.
      const client = await connectDaemon(socket, 1_000)
      assert.equal(client.stats.pid, older.pid)
      assert.ok(daemonIsForeign(client.stats, "/Applications/Mako.app/this/daemon-main.js"), "a daemon of another protocol is foreign whatever its script")
      await assert.rejects(client.syncCopies(link), /another Mako build/)

      // The installed host retires it, by asking or by signal, and its own daemon takes the socket.
      assert.equal(await retireForeignDaemon(client), true, `the ${mode} daemon is gone`)
      const [code, signal] = await exited
      assert.deepEqual([code, signal], mode === "obliging" ? [0, null] : [null, "SIGTERM"], `the ${mode} daemon ${mode === "obliging" ? "left when asked" : "was signalled"}`)

      const server = await serveCatalog(catalog, socket)
      const own = await connectDaemon(socket, 1_000)
      assert.equal(own.stats.version, PROTOCOL_VERSION)
      assert.equal(daemonIsForeign(own.stats, own.stats.script!), false, "the daemon that took over is this build's")
      await own.syncCopies(link)
      assert.deepEqual(catalog.taken.at(-1), link, "this build's daemon takes the link the other refused")
      own.close()
      await new Promise((resolve) => server.close(resolve))
    }
    console.log("daemon vintage: a sync daemon of another protocol, obliging or stubborn, is retired by the host, and this build's daemon then takes the device's links")
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    await rm(root, { recursive: true, force: true })
  }
}
