// Run explicitly against engine/build.sh --with-fake. This daemon exists only for this test.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer as httpServer } from "node:http"
import { createServer } from "node:net"
import { isAbsolute, join } from "node:path"
import { controlFaultData } from "@mako/control/control"
import { createControlSession, DriverBroker } from "../dist/host.js"
import { fixtureWorker } from "./cu-worker.mjs"

const target = { pid: 42, window_id: 7 }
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

function daemonFor(worker) {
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
      assert.equal(tree.status, 1)
      assert.deepEqual(tree.data, [{ role: "label", name: "op" }])
      generation = tree.generation
      return result({ ...target, elements: tree.data, generation: String(generation) })
    }
    if (name !== "type_text" || !["test", "lost", "unsupported"].includes(args.text)) return refuse("unsupported")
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
      } catch {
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

const directory = process.argv[2]
assert.ok(directory && isAbsolute(directory), "Pass the absolute --with-fake build directory")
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
const worker = fixtureWorker(directory)
const daemon = daemonFor(worker)
try {
  assert.equal((await worker.open()).status, 1)
  const bindMs = performance.now() - start
  await once(daemon.server.listen(socket), "listening")
  await once(gate.listen(port, "127.0.0.1"), "listening")
  const call = await grant("fixture")
  const read = () => call("get_window_state")
  const type = text => call("type_text", { text })
  async function round(index) {
    const before = performance.now()
    const tree = await read()
    assert.equal(tree.generation, String(2n ** 53n + BigInt(index)))
    assert.deepEqual(tree.elements, [{ role: "label", name: "op" }])
    const middle = performance.now()
    const receipt = await type("test")
    const end = performance.now()
    assert.equal(receipt.verified, 1)
    assert.equal(receipt.count, index)
    return { read: middle - before, verifiedInput: end - middle, pair: end - before, ...daemon.pipes }
  }
  await round(1)
  const firstMs = performance.now() - start
  const samples = []
  for (let index = 2; index <= 201; index++) samples.push(await round(index))
  assert.equal(checks, 201)
  assert.equal((await worker.count(201)).status, 1)

  const fault = (code, outcome = "not-dispatched") => error => {
    assert.deepEqual(controlFaultData(error), { code, outcome })
    return true
  }
  const other = await grant("other")
  await assert.rejects(other("get_window_state"), fault("native-wrong-owner"))
  broker.revoke("other")
  await assert.rejects(other("get_window_state"))
  await assert.rejects(call("get_window_state", { window_id: 8 }), fault("native-wrong-target"))
  await assert.rejects(type("test"), fault("native-read-required"))
  await read()
  paused = true
  await assert.rejects(type("test"), fault("person-paused"))
  paused = false
  await assert.rejects(call("type_text", { text: "test" }, AbortSignal.abort()))
  assert.equal(daemon.attempts(), 201)
  await assert.rejects(type("unsupported"), fault("native-unsupported"))
  await read()
  await assert.rejects(type("lost"), fault("native-driver-error", "unknown"))
  await assert.rejects(type("test"), fault("observation-required"))
  assert.equal(daemon.attempts(), 203)
  assert.equal((await worker.count(202)).status, 1)
  const timing = {}
  for (const key of Object.keys(samples[0])) {
    const sorted = samples.map(sample => sample[key]).sort((a, b) => a - b)
    timing[key] = { p50: sorted[99], p95: sorted[189] }
  }
  console.log(JSON.stringify({ bindMs, firstMs, repeats: samples.length, timing, samples }))
} finally {
  await Promise.all(sessions.map(session => session.close()))
  await broker.close()
  daemon.close()
  gate.close()
  await worker.close()
  await rm(root, { recursive: true, force: true })
}
