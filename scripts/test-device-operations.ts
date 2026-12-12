import "./test-device-streams.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { controlClient } from "@mako/control/control"
import { aesSealer, fileKey } from "@mako/host/base/secrets"
import { RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { DeviceOperations } from "@mako/host/control/device-operations"
import { TransferStore } from "@mako/host/control/device-transfer"
import { RemoteCallerSchema, RemoteControl, RemoteControlHost, type RemoteCaller, type RemoteSessions } from "@mako/host/control/remote-control"
import { DEVICE_OPERATION_MS, TicketedCommandSchema, type DeviceTicket } from "@mako/protocol/device-control"
import { callDigest } from "@mako/protocol/device-trust"

const root = mkdtempSync(join(tmpdir(), "mako-operations-"))
const path = join(root, "operations.sqlite")
const sealer = aesSealer(fileKey(join(root, "key")))
const signal = AbortSignal.timeout(60_000)
const device = randomUUID()
const conversation = randomUUID()
const json = z.record(z.string(), z.json())
const ledger = () => new DeviceOperations(path, sealer)

try {
  const book = ledger()
  const another = ledger()
  const ticket: DeviceTicket = { device, expires: Date.now() + 60_000, id: await callDigest(randomUUID()), key: await callDigest(randomUUID()) }
  const answer = Promise.withResolvers<string>()
  let executions = 0
  const start = () => {
    executions++
    return answer.promise
  }
  const entered = Promise.withResolvers<void>()
  const original = book.run("one", "exec", ticket, "digest", () => {
    entered.resolve()
    return start()
  })
  await entered.promise
  const duplicate = book.run("one", "exec", ticket, "digest", start)
  await assert.rejects(another.run("one", "exec", ticket, "digest", start), /unknown/)
  await assert.rejects(book.run("one", "exec", ticket, "changed", start), /different request/)
  answer.resolve("private synthetic output")
  assert.deepEqual(await Promise.all([original, duplicate]), ["private synthetic output", "private synthetic output"])
  assert.equal(await another.run("one", "exec", ticket, "digest", start), "private synthetic output")
  assert.equal(executions, 1)
  assert.equal(readFileSync(path).includes("private synthetic output"), false)
  assert.equal(await another.receipt("two", "exec", ticket.id), "unknown")
  assert.equal(await another.receipt("one", "files", ticket.id), "unknown")
  await another.run("two", "exec", ticket, "digest", start)
  await another.run("one", "files", ticket, "digest", start)
  assert.equal(executions, 3)
  await assert.rejects(book.run("one", "dispatch", ticket, "digest", async () => { throw new Error("interrupted") }), /interrupted/)
  await assert.rejects(another.run("one", "dispatch", ticket, "digest", start), /unknown/)
  await assert.rejects(book.run("one", "net-open", { ...ticket, expires: 1 }, "digest", start), /expired/)
  assert.equal(executions, 3)
  book.close()
  another.close()

  const sessions: RemoteSessions = { running: () => true, start: async () => {}, stop: async () => {}, call: async () => assert.fail("no apps") }
  let allowed = true
  let asks = 0
  const makeHost = () => new RemoteControlHost(sessions, () => "Test", {
    operations: ledger(),
    store: new TransferStore(join(root, "target")),
    trust: {
      operationIdentity: async () => ({ env: "test", account: "one", device }),
      check: async () => allowed ? { run: true, trust: "unchecked" } : { run: false, refusal: "grant-revoked", why: "revoked" },
      approve: async () => { asks++; return { run: false, why: "no" } },
      asked: () => "gone",
    },
  })
  let host = makeHost()
  let online = false
  let wakes = 0
  let sends = 0
  let lose = false
  let permission = true
  let onWake = () => { online = true }
  let tier: RemoteCaller["tier"] = "full"
  const sent: DeviceTicket[] = []
  const machine = new RemoteControl({
    caller: () => ({ thread: "one", label: "Test", tier }),
    activeRequest: () => "turn",
    apiRunRefusal: async () => permission ? undefined : "no longer available",
    devices: async () => ({ current: "", devices: [{ id: device, name: "Test", operations: true, link: { up: online, at: new Date().toISOString(), quiet: !online } }] }),
    wake: async () => { wakes++; onWake() },
    call: async (_target, _channel, args, within) => {
      sends++
      const wire = json.parse(args[1])
      if (wire.action === "device-call") sent.push(TicketedCommandSchema.parse(wire).ticket)
      const value = await host.run("cloud:one", RemoteCallerSchema.parse(args[0]), wire, within)
      if (lose) throw new RuntimeDisconnectedError(true)
      return value
    },
    dataDir: () => root,
    store: new TransferStore(join(root, "source")),
  })
  const local = (command: z.infer<typeof json>, within = signal) => machine.call(conversation, "Test", command, within)
  const client = controlClient(async (_action, args) => local(json.parse(args.command))).device("Test")
  const count = join(root, "count")
  const run = { cmd: "printf x >> count; printf result", cwd: root, key: "append" }
  await assert.rejects(client.run(run), /offline/)
  await assert.rejects(client.run({ ...run, waitFor: DEVICE_OPERATION_MS + 1 }))
  assert.equal(wakes, 0)
  assert.equal(sends, 0)
  lose = true
  await assert.rejects(client.run({ ...run, waitFor: 15_000 }), /same key/)
  assert.equal(wakes, 1)
  assert.equal(readFileSync(count, "utf8"), "x")
  assert.equal(sent[0]?.turn?.request, "turn")
  lose = false
  const first = await client.start(run)
  assert.equal((await first.wait()).output, "result")
  host.close()
  host = makeHost()
  assert.deepEqual(await local({ action: "device-receipt", effect: "exec", id: sent[0]!.id }), { state: "answered" })
  assert.equal((await client.start(run)).id, first.id, "a restart keeps the start receipt even when the job stream is gone")
  await assert.rejects(client.run({ ...run, cmd: "printf y >> count" }), /different request/)
  allowed = false
  await assert.rejects(client.run(run), /revoked/)
  allowed = true
  tier = "ask"
  await assert.rejects(client.run({ ...run, reason: "Test command" }), /Nothing ran/)
  assert.equal(asks, 1)
  tier = "full"
  assert.equal(readFileSync(count, "utf8"), "x")
  const target = join(root, "copy")
  await client.files.put(count, target, { key: "put" })
  writeFileSync(target, "later")
  await client.files.put(count, target, { key: "put" })
  assert.equal(readFileSync(target, "utf8"), "later")
  await client.push(count, target, { key: "push" })
  writeFileSync(target, "later")
  await client.push(count, target, { key: "push" })
  assert.equal(readFileSync(target, "utf8"), "later")
  writeFileSync(count, "changed")
  await assert.rejects(client.push(count, target, { key: "push" }), /different request/)
  assert.equal(readFileSync(target, "utf8"), "later")

  // Align neither the pipes nor the one MiB start receipt with the UTF-8 characters.
  const prefix = 1024 ** 2 - 1
  const repeats = 3 * 1024 ** 2
  const marker = randomUUID()
  const output = await client.start({
    cmd: `"${process.execPath}" -e "process.stdout.write('x'.repeat(${prefix})+'🌊'.repeat(${repeats}))" -- --password ${marker}`,
    cwd: root,
  })
  assert.ok(!JSON.stringify(machine.left(conversation)).includes(marker))
  const firstRead = await output.read()
  const secondRead = await output.read()
  assert.ok(secondRead.output.startsWith(firstRead.output), "reading the same offset again retains its bytes")
  let received = ""
  const done = await output.wait({ onOutput: (text: string) => { received += text }, keep: prefix + 2 * repeats })
  assert.equal(done.exitCode, 0)
  assert.equal(done.skipped, 0)
  assert.ok(received === "x".repeat(prefix) + "🌊".repeat(repeats))
  await assert.rejects(output.read({ after: Number.MAX_SAFE_INTEGER }), /offset/)

  const peer = randomUUID()
  const wakeCalls: string[] = []
  let ambiguous = true
  let targetId = device
  const cloud = new RemoteControl({
    caller: () => ({ thread: "one", label: "Test", tier }),
    devices: async () => ({ current: "", devices: [
      { id: targetId, name: "Test", wakePeer: peer, operations: true, link: { up: online, at: new Date().toISOString(), quiet: !online } },
      { id: peer, name: ambiguous ? "TEST" : "Peer", operations: true, link: { up: true, at: new Date().toISOString(), quiet: false } },
    ] }),
    call: async (target, _channel, args) => {
      const wire = json.parse(args[1])
      wakeCalls.push(target.id)
      if (wire.action === "wake-peer") {
        assert.equal(wire.device, device)
        online = true
        targetId = randomUUID()
      }
      return null
    },
    dataDir: () => root,
  })
  await assert.rejects(cloud.call(conversation, "Test", { action: "exec", ...run }, signal), /distinct names/)
  assert.deepEqual(wakeCalls, [], "ambiguous names never choose a device")
  ambiguous = false
  online = false
  await assert.rejects(cloud.call(conversation, "Test", { action: "exec", ...run, waitFor: 10_000 }, signal), /device changed/)
  assert.deepEqual(wakeCalls, [peer], "send one wake, never dispatch to a replacement with the same name")
  cloud.close()
  const before = sends
  online = false
  const cancel = new AbortController()
  onWake = () => cancel.abort()
  await assert.rejects(local({ action: "exec", ...run, waitFor: 10_000 }, cancel.signal), /abort/i)
  onWake = () => {}
  await assert.rejects(client.run({ ...run, waitFor: 30 }), /expired|timeout/i)
  onWake = () => { online = true; permission = false }
  await assert.rejects(client.run({ ...run, waitFor: 10_000 }), /no longer available/)
  assert.equal(sends, before)
  host.close()
  machine.close()
  console.log("Device operations survived concurrent claims, lost replies, changed contents, restart, revoked access, cancellation and expiry.")
} finally {
  rmSync(root, { recursive: true, force: true })
}
