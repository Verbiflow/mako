import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import fs from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { mock } from "node:test"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { ScratchEstimate, ScratchPage } from "@mako/control/control"
import { DeviceOperations } from "@mako/host/control/device-operations"
import { TransferStore } from "@mako/host/control/device-transfer"
import { ScratchEndpoint, copyScratch, windows } from "@mako/host/control/device-transfer-copy"
import { RemoteCallerSchema, RemoteControl, RemoteControlHost } from "@mako/host/control/remote-control"
import type { JsonObject } from "@mako/host/contracts/json"
import { z } from "zod"

const root = mkdtempSync(join(tmpdir(), "scratch-test-"))
const source = join(root, "source")
const dest = join(root, "destination")
const mib = 1024 ** 2
const reserve = 64 * mib
const free = 100 * mib
let quota = free
let spaceChecks = 0
let shrink = false
const capacity = async () => ({ free: shrink && ++spaceChecks >= 3 ? reserve + 4096 : free, quotaRemaining: quota, block: 4096 })
const device = randomUUID()
const caller = { thread: "scratch", tier: "full" as const, label: "Scratch" }
let account = "first"
// The listing's expiry reads this clock, never Date.now: the device suites share one process, and a moved global clock
// expires the other suites' certificates and tickets mid-call.
let clockAhead = 0
const host = new RemoteControlHost({
  start: async () => {}, running: () => false, call: async () => assert.fail(), stop: async () => {},
}, () => "peer", {
  store: new TransferStore(join(root, "remote"), capacity, undefined, () => Date.now() + clockAhead),
  operations: new DeviceOperations(join(root, "operations.sqlite")),
  trust: {
    operationIdentity: async () => ({ env: "https://example.com", account, device }),
    check: async () => ({ run: true, trust: "free" }),
    approve: async () => assert.fail(), asked: () => "gone",
  },
})
const signal = AbortSignal.timeout(60_000)
let via = "desktop:sender"
let fault = ""
let wireBytes = 0
const Chunks = z.array(z.string())
const commandSchema = z.record(z.string(), z.json())
const client = new RemoteControl({
  caller: () => caller, dataDir: () => root, store: new TransferStore(join(root, "local"), capacity),
  devices: async () => ({ current: "local", devices: [{ id: device, name: "peer", operations: true, link: { up: true, quiet: false, at: new Date().toISOString() } }] }),
  call: async (_device, _channel, args, active) => {
    const command = commandSchema.parse(args[1])
    if (command.action === "xfer-stage") {
      const chunks = Chunks.parse(command.data)
      wireBytes += chunks.reduce((bytes, chunk) => bytes + Buffer.byteLength(chunk, "base64"), 0)
      if (fault === "corrupt") command.data = chunks.map((value) => "!" + value.slice(1))
      if (fault === "race") writeFileSync(join(dest, "big"), "another writer")
    }
    const answer = await host.run(via, RemoteCallerSchema.parse(args[0]), command, active)
    if (command.action === "xfer-stage" && fault === "drop") throw new Error("connection lost")
    if (command.action === "xfer-manifest" && fault === "account") account = "second"
    return answer
  },
})
const call = (command: JsonObject) => client.call("thread", "peer", command, signal)
const list = async (direction = "pull", cursor = 0, revision?: string) =>
  ScratchPage.parse(await call({ action: "scratch-list", direction, path: source, cursor, ...(revision && { revision }) }))
const Running = z.object({ transfer: z.string(), running: z.literal(true) })
const Answer = z.object({ bytes: z.number(), sent: z.number(), written: z.number(), scratch: ScratchEstimate })
try {
  const paged = join(root, "paged")
  mkdirSync(paged)
  for (let i = 0; i < 513; i++) writeFileSync(join(paged, String(i)), "")
  const stats = mock.method(fs, "lstat")
  syncBuiltinESMExports()
  const entryChecks = () => stats.mock.calls.filter((call) => dirname(String(call.arguments[0])) === paged).length
  try {
    const page = async (cursor: number, revision?: string) => ScratchPage.parse(await call({
      action: "scratch-list", path: paged, direction: "pull", cursor, ...(revision && { revision }),
    }))
    const a = await page(0)
    const checks = [entryChecks()]
    account = "other"
    await assert.rejects(page(a.next!, a.revision), /scope/)
    account = "first"
    const b = await page(a.next!, a.revision)
    checks.push(entryChecks())
    const c = await page(b.next!, b.revision)
    checks.push(entryChecks())
    assert.deepEqual([a.entries.length, b.entries.length, c.entries.length, c.next], [256, 256, 1, undefined])
    assert.deepEqual(checks, [513, 513, 513])
    clockAhead = 11 * 60_000
    try {
      await assert.rejects(page(a.next!, a.revision), /scratch listing expired/)
    } finally {
      clockAhead = 0
    }
  } finally {
    stats.mock.restore()
    syncBuiltinESMExports()
  }

  const mixed = join(root, "mixed")
  mkdirSync(mixed)
  const scenarios = [
    ["first", "01-big", "02-small", 8192], ["last", "02-big", "01-small", 8192],
    ["separate", "01-big", "02-small", 8 * mib + 1],
  ] as const
  for (const [folder, big, small, size] of scenarios) {
    mkdirSync(join(mixed, folder))
    writeFileSync(join(mixed, folder, big), Buffer.alloc(size))
    writeFileSync(join(mixed, folder, small), "x")
    writeFileSync(join(mixed, folder, "03-extra"), "y")
    writeFileSync(join(mixed, folder, "04-existing"), "keep")
  }
  const snapshot = ScratchPage.parse(await call({ action: "scratch-list", path: mixed, direction: "push" }))
  quota = reserve + 4096
  const target = join(root, "mixed-dest")
  for (const [folder, big, small] of scenarios) {
    mkdirSync(join(target, folder), { recursive: true })
    writeFileSync(join(target, folder, "04-existing"), "keep")
    for (const preview of [true, false]) {
      wireBytes = 0
      const result = Answer.parse(await call({
        action: "scratch", direction: "push", path: target, local: mixed, revision: snapshot.revision, select: [folder], preview,
      }))
      assert.equal(result.scratch.fitFiles, 2)
      assert.equal(result.scratch.skipped, 2)
      assert.deepEqual(result.scratch.fitPaths, [folder + "/" + small, folder + "/04-existing"])
      assert.deepEqual(result.scratch.skippedPaths, [folder + "/" + big, folder + "/03-extra"])
      assert.equal(wireBytes, preview ? 0 : 1)
      assert.equal(result.sent, wireBytes)
      assert.equal(existsSync(join(target, folder, big)), false)
      assert.equal(existsSync(join(target, folder, small)), !preview)
    }
  }
  // One allocation across two transport batches, even if the quota meter still shows the original balance.
  const across = Answer.parse(await call({
    action: "scratch", direction: "push", path: join(root, "across"), local: mixed, revision: snapshot.revision,
    select: ["first/02-small", "separate/01-big", "separate/02-small"], preview: false,
  }))
  assert.equal(across.sent, 1)
  assert.deepEqual(across.scratch.skippedPaths, ["separate/01-big", "separate/02-small"])
  quota = free

  // Interrupt the actual staged file at each publication boundary, then reconnect with fresh endpoints.
  for (const boundary of ["linked", "unlinked", "renamed", "changed", "substituted"]) {
    const local = join(root, "publish-" + boundary)
    const records = join(root, boundary + "-records", "resume")
    const store = new TransferStore(dirname(records), capacity)
    const check = async () => {}
    const relative = "first/02-small"
    const path = join(local, relative)
    const parent = join(local, "first")
    mkdirSync(parent, { recursive: true })
    const overwrite = boundary === "renamed" || boundary === "changed"
    if (overwrite) writeFileSync(path, "original")
    const request = { direction: "pull" as const, path: mixed, local, revision: snapshot.revision, select: [relative], overwrite }
    const run = (preview: boolean) => {
      const reader = new ScratchEndpoint(store, "reader")
      const writer = new ScratchEndpoint(store, "writer")
      return copyScratch({ ...request, preview }, (command) => reader.run(command, check), (command) => writer.run(command, check), check, { bytes: 0, sent: 0 })
    }
    const unlink = fs.unlink
    const interrupted = mock.method(fs, "unlink", async (file: Parameters<typeof unlink>[0]) => {
      const folder = dirname(String(file))
      if (boundary === "linked" ? folder === parent : dirname(folder) === records) throw new Error("publication interrupted")
      return unlink(file)
    })
    syncBuiltinESMExports()
    try {
      await assert.rejects(run(false), /publication interrupted/)
    } finally {
      interrupted.mock.restore()
      syncBuiltinESMExports()
    }
    assert.equal(readFileSync(path, "utf8"), "x")
    if (boundary === "changed") writeFileSync(path, "z")
    if (boundary === "substituted") {
      renameSync(path, path + ".saved")
      writeFileSync(path, "x")
    }
    const recordFiles = () => readdirSync(records, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length
    writeFileSync(join(parent, ".mako-transfer-unrelated"), "keep")
    const before = readdirSync(parent)
    const identity = statSync(path).ino
    if (boundary === "changed" || boundary === "substituted") {
      await assert.rejects(run(true), /changed/)
      await assert.rejects(run(false), /changed/)
      assert.equal(recordFiles(), 1)
      assert.deepEqual(readdirSync(parent), before)
    } else {
      assert.equal((await run(true)).scratch.verified, 1)
      assert.deepEqual(readdirSync(parent), before)
      assert.equal(recordFiles(), 1)
      const recovered = await run(false)
      assert.equal(recovered.sent, 0)
      assert.equal(recovered.written, 0)
      assert.equal(recordFiles(), 0)
      assert.equal(statSync(path).nlink, 1)
    }
    assert.equal(statSync(path).ino, identity)
    assert.equal(readFileSync(join(parent, ".mako-transfer-unrelated"), "utf8"), "keep")
  }

  const logical = 120_000_000_000
  const file = { kind: "file" as const, path: "big", version: "0".repeat(64), size: logical }
  let total = 0
  let calls = 0
  for (const ranges of windows([file], () => true)) {
    const bytes = ranges.reduce((sum, range) => sum + range.size, 0)
    assert.ok(bytes <= 8 * mib)
    calls++
    total += bytes
  }
  assert.equal(total, logical)
  console.log("Logical bytes and bounded windows (no file created)", total, calls)
  const one = { ...file, path: "frame.exr", size: 4096 }
  for (const item of [one, file]) {
    const receiver = new ScratchEndpoint(new TransferStore(join(root, "logical"), capacity), "logical")
    const estimate = await copyScratch({
      direction: "pull", path: "renders", local: dest, preview: true, select: [item.path], revision: item.version,
    }, async (command) => {
      assert.equal(command.action, "xfer-manifest", "no file data requested")
      return { id: "listing", entries: [item], count: 1, bytes: item.size, revision: item.version }
    }, (command) => receiver.run(command, async () => {}), async () => {}, { bytes: 0, sent: 0 })
    assert.equal(estimate.scratch.fits, item === one)
    console.log("Simulated selection", item.path, estimate.scratch)
  }
  assert.equal(existsSync(dest), false)
  mkdirSync(join(source, "small"), { recursive: true })
  mkdirSync(dest)
  const bytes = randomBytes(8 * mib + 37)
  writeFileSync(join(source, "big"), bytes)
  writeFileSync(join(dest, "unrelated"), "keep")
  for (let i = 0; i < 300; i++) writeFileSync(join(source, "small", String(i)), String(i))
  const first = await list()
  assert.equal((await list("push")).revision, first.revision)
  const copy = async (select: string[], preview = false, direction = "pull", overwrite = false) => Answer.parse(await call({
    action: "scratch", direction, path: direction === "pull" ? source : dest, local: direction === "pull" ? dest : source,
    select, revision: first.revision, preview, overwrite,
  }))
  fault = "account"
  await assert.rejects(copy(["big"]), /isn't one/)
  fault = ""
  account = "first"
  quota = reserve + 4096
  const tooBig = await copy(["big"])
  assert.equal(tooBig.scratch.skipped, 1)
  assert.equal(tooBig.scratch.available, 4096)
  assert.match(tooBig.scratch.advice ?? "", /single file/)
  assert.ok(!existsSync(join(dest, "big")))
  const preview = await copy(["small/1"], true)
  assert.ok(preview.scratch.fits)
  assert.equal(preview.sent, 0)
  assert.deepEqual(readdirSync(dest), ["unrelated"])
  assert.equal((await copy(["small/1"])).sent, 1)
  quota = reserve
  assert.equal((await copy(["small/1"])).scratch.verified, 1)
  console.log("One selection and oversized file", preview.scratch, tooBig.scratch)
  quota = free
  via = "cloud:scratch"
  writeFileSync(join(dest, "big"), "old")
  const push = () => copy(["big"], false, "push", true)
  await assert.rejects(copy(["big"], false, "push"), /overwrite/)
  fault = "corrupt"
  await assert.rejects(push(), /Damaged/)
  fault = ""
  shrink = true
  const stopped = await copy(["big", "small/2"], false, "push", true)
  assert.equal(stopped.scratch.verified, 4 * mib + 1)
  assert.equal(stopped.scratch.available, 4 * mib + 4096)
  assert.deepEqual(stopped.scratch.fitPaths, ["small/2"])
  assert.equal(readFileSync(join(dest, "small/2"), "utf8"), "2")
  assert.deepEqual(stopped.scratch.skippedPaths, ["big"])
  assert.equal(stopped.sent, 8 * mib + 1, "only the smaller file follows the in-flight window")
  shrink = false
  assert.equal(readFileSync(join(dest, "big"), "utf8"), "old")
  fault = "drop"
  wireBytes = 0
  await assert.rejects(push(), /connection lost/)
  assert.equal(wireBytes, bytes.length - 4 * mib)
  assert.equal(readFileSync(join(dest, "big"), "utf8"), "old")
  fault = ""
  const resumed = await push()
  assert.equal(resumed.sent, 0)
  assert.deepEqual(readFileSync(join(dest, "big")), bytes)
  console.log("Lost acknowledgement recovered", resumed)
  rmSync(join(dest, "big"))
  fault = "race"
  await assert.rejects(push(), /changed/)
  assert.equal(readFileSync(join(dest, "big"), "utf8"), "another writer")
  fault = ""
  const began = performance.now()
  const cold = await push()
  const elapsed = performance.now() - began
  assert.equal(cold.sent, bytes.length)
  console.log("Cold overwrite in ms and MiB/s", elapsed.toFixed(1), (cold.sent / mib * 1000 / elapsed).toFixed(1))
  const start = performance.now()
  const many = await copy(["small"], false, "push")
  assert.equal(many.written, 298)
  assert.equal(many.scratch.fitFiles, 300)
  assert.equal(many.scratch.pathsTruncated, true)
  assert.equal(readFileSync(join(dest, "unrelated"), "utf8"), "keep")
  console.log("300 small files in ms", Math.round(performance.now() - start), many.written)
  const blocked = Promise.withResolvers<void>()
  const cancelled = new RemoteControl({
    caller: () => caller, dataDir: () => root, store: new TransferStore(join(root, "cancelled")), transferWaitMs: 1,
    devices: async () => ({ current: "local", devices: [{ id: device, name: "peer", link: { up: true, quiet: false, at: new Date().toISOString() } }] }),
    call: async (_device, _channel, _args, active) => {
      blocked.resolve()
      return new Promise((_, reject) => active.addEventListener("abort", () => reject(new Error("Cancelled")), { once: true }))
    },
  })
  const running = cancelled.call("thread", "peer", {
    action: "scratch", direction: "pull", path: source, local: dest, select: ["big"], preview: false, revision: first.revision,
  }, signal)
  await blocked.promise
  try {
    const { transfer } = Running.parse(await running)
    await assert.rejects(cancelled.call("other", "peer", { action: "transfer", transfer, cancel: true }, signal), /No such transfer/)
    assert.deepEqual(await cancelled.call("thread", "peer", { action: "transfer", transfer, cancel: true }, signal), { stopping: true })
    await assert.rejects(cancelled.call("thread", "peer", { action: "transfer", transfer }, signal), /Cancelled/)
  } finally {
    cancelled.close()
  }
  await assert.rejects(copy(["../outside"]), /portable/)
  writeFileSync(join(source, "small", "1"), "changed")
  await assert.rejects(copy(["small/1"]), /manifest changed/)
  symlinkSync(source, join(root, "linked"), "junction")
  await assert.rejects(call({ action: "scratch-list", direction: "pull", path: join(root, "linked", "small") }), /link/)
} finally {
  client.close()
  host.close()
  rmSync(root, { recursive: true, force: true })
}
