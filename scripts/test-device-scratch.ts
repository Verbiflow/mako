import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
const capacity = async () => ({ free: shrink && ++spaceChecks >= 3 ? reserve : free, quotaRemaining: quota, block: 4096 })
const device = randomUUID()
const caller = { thread: "scratch", tier: "full" as const, label: "Scratch" }
let account = "first"
const host = new RemoteControlHost({
  start: async () => {}, running: () => false, call: async () => assert.fail(), stop: async () => {},
}, () => "peer", {
  store: new TransferStore(join(root, "remote"), capacity),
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
  assert.equal(first.next, 256)
  assert.equal((await list("pull", first.next, first.revision)).entries.length, 46)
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
  await assert.rejects(push(), /single file/)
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
  assert.equal(many.written, 299)
  assert.equal(readFileSync(join(dest, "unrelated"), "utf8"), "keep")
  console.log("300 small files in ms", Math.round(performance.now() - start), many)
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
