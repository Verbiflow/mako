// Private, single-target test daemon shared by the two manual benchmarks.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer as httpServer } from "node:http"
import { createServer } from "node:net"
import { join } from "node:path"
import { controlFaultData } from "@mako/control/control"
import { createControlSession, DriverBroker } from "../dist/host.js"

const tools = ["get_window_state", "type_text"].map(name => ({
  name,
  read_only: name === "get_window_state",
  input_schema: {
    type: "object",
    properties: {
      pid: { type: "integer" }, window_id: { type: "integer" },
      ...(name === "type_text" && { text: { type: "string" } }),
    },
  },
}))
const result = structuredContent => ({ content: [], structuredContent })
const refuse = code => ({
  isError: true,
  content: [{ type: "text", text: code }],
  structuredContent: { status: "refused", refusal: { code, message: code } },
})
const uncertain = {
  isError: true,
  content: [{ type: "text", text: "Unverified fixture operation" }],
}

function daemonFor(worker, target, fixture) {
  const leases = new Set()
  let owner
  let generation
  let blocked = false
  let count = 0
  let attempts = 0
  const pipes = {}
  async function handle({ method, name, args, session_id: lease }, socket) {
    if (method === "metadata") return { contract_version: "0.8.0", driver_version: "fixture", snapshot_scope: "transport" }
    if (method === "list") return { tools }
    if (method === "session_begin" && lease && !leases.has(lease)) {
      leases.add(lease)
      socket.once("close", () => leases.delete(lease))
      return { session_begin: true }
    }
    if (method !== "call" || !leases.has(lease)) return refuse("no_lease")
    if (name === "check_permissions") return result({ screen_recording: false })
    if (args.pid !== target.pid || args.window_id !== target.window_id) return refuse("wrong_target")
    if (owner && owner !== lease) return refuse("wrong_owner")
    if (blocked) return refuse("binding_closed")
    if (name === "get_window_state") {
      owner = lease
      generation = undefined
      const start = performance.now()
      const tree = await worker.tree()
      pipes.treePipe = performance.now() - start
      if (fixture.audit) pipes.staleReads = tree.stale
      assert.equal(tree.status, 1)
      fixture.validate(tree, count)
      generation = tree.generation
      return result({ ...target, elements: tree.data, generation: String(generation) })
    }
    if (name !== "type_text" || !fixture.accepts(args.text, count)) return refuse("unsupported")
    if (!generation) return refuse("read_required")
    const observed = generation
    generation = undefined
    attempts++
    const start = performance.now()
    const receipt = await worker.type(observed, count, args.text)
    pipes.runPipe = performance.now() - start
    if (receipt.status === -4) return refuse("unsupported")
    if (receipt.status !== 1) {
      blocked = true
      if (fixture.audit) console.error("Unverified RUN", { attempts, status: receipt.status, cause: receipt.cause })
      return uncertain
    }
    count++
    return result({ verified: receipt.verified, count })
  }

  const sockets = new Set()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.on("error", () => socket.destroy())
    let line = ""
    socket.setEncoding("utf8")
    socket.on("data", async function receive(chunk) {
      line += chunk
      if (line.length > 8192) return socket.destroy()
      if (!line.includes("\n")) return
      socket.off("data", receive)
      try {
        const reply = await handle(JSON.parse(line), socket)
        socket.write(JSON.stringify({ ok: true, result: reply }) + "\n")
      } catch (error) {
        console.error(error)
        blocked = true
        socket.destroy()
      }
    })
  })
  return {
    server,
    attempts: () => attempts,
    pipes,
    close() {
      for (const socket of sockets) socket.destroy()
      server.close()
    },
  }
}

export async function benchmark(fixture) {
  const { target } = fixture
  const port = Number(process.env.MAKO_THREAD_PORT)
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536)
  const root = await mkdtemp(join(process.env.MAKO_THREAD_SCRATCH_DIR, "cu-"))
  const socket = join(root, "d")
  const token = randomUUID()
  let paused = false
  let checks = 0
  const gate = httpServer(async (request, response) => {
    if (request.url !== "/computer-drive" || request.headers.authorization !== "Bearer " + token)
      return response.writeHead(404).end()
    let body = ""
    for await (const chunk of request) body += chunk
    const drive = JSON.parse(body)
    if (drive.pid !== target.pid || drive.windowId !== target.window_id || drive.tool !== "type_text")
      return response.writeHead(403).end()
    const check = request.headers["x-mako-drive"] === "check"
    if (check) checks++
    const value = check && paused ? { state: "paused", input: "key" } : { state: "active" }
    response.end(JSON.stringify({ ok: true, value }))
  })
  const previewEnvironment = { MAKO_CONTROL_URL: "http://127.0.0.1:" + port, MAKO_CONTROL_TOKEN: token }
  const sessions = []
  const broker = new DriverBroker({ socket: async () => socket })
  async function grant(label) {
    const session = createControlSession(await broker.grant(label), label, undefined, { previewEnvironment })
    sessions.push(session)
    return (name, args = {}, signal = new AbortController().signal) =>
      session.call({ action: "native", name, args: { ...target, ...args } }, signal)
  }

  const start = performance.now()
  const worker = fixture.spawn()
  const daemon = daemonFor(worker, target, fixture)
  try {
    assert.equal((await worker.open()).status, 1)
    const bindMs = performance.now() - start
    const startup = {}
    if (fixture.audit) {
      startup.events = await worker.settle()
      startup.settleMs = performance.now() - start - bindMs
    }
    await once(daemon.server.listen(socket), "listening")
    await once(gate.listen(port, "127.0.0.1"), "listening")
    const call = await grant("fixture")
    const read = () => call("get_window_state")
    const type = text => call("type_text", { text })
    let firstMs
    async function round(index) {
      const before = performance.now()
      const tree = await read()
      fixture.checkRead(tree, index)
      const middle = performance.now()
      const receipt = await type(fixture.input(index))
      const end = performance.now()
      if (index === 1) firstMs = end - start
      assert.equal(receipt.verified, 1)
      assert.equal(receipt.count, index)
      const audit = fixture.audit ? { auditMs: await fixture.audit(index) } : {}
      return { read: middle - before, verifiedInput: end - middle, pair: end - before, ...daemon.pipes, ...audit }
    }
    const initial = await round(1)
    const samples = []
    const total = fixture.repeats + 1
    for (let index = 2; index <= total; index++) samples.push(await round(index))
    assert.equal(checks, total)
    await fixture.verify(worker, total)
    const next = fixture.input(total + 1)
    const fault = (code, outcome = "not-dispatched") => error => {
      assert.deepEqual(controlFaultData(error), { code, outcome })
      return true
    }
    const other = await grant("other")
    await assert.rejects(other("get_window_state"), fault("native-wrong-owner"))
    broker.revoke("other")
    await assert.rejects(other("get_window_state"))
    await assert.rejects(call("get_window_state", { window_id: fixture.decoy.window_id }), fault("native-wrong-target"))
    await assert.rejects(type(next), fault("native-read-required"))
    await read()
    paused = true
    await assert.rejects(type(next), fault("person-paused"))
    paused = false
    await assert.rejects(call("type_text", { text: next }, AbortSignal.abort()))
    assert.equal(daemon.attempts(), total)
    await fixture.afterGates({ worker, type, read, fault, daemon, call })
    const timing = {}
    for (const key of Object.keys(samples[0])) {
      const sorted = samples.map(sample => sample[key]).sort((a, b) => a - b)
      timing[key] = { p50: sorted[Math.ceil(samples.length * 0.5) - 1], p95: sorted[Math.ceil(samples.length * 0.95) - 1] }
    }
    return { bindMs, ...startup, firstMs, initial, repeats: samples.length, timing, samples }
  } finally {
    await Promise.all(sessions.map(session => session.close()))
    await broker.close()
    daemon.close()
    gate.close()
    await worker.close()
    await rm(root, { recursive: true, force: true })
  }
}
