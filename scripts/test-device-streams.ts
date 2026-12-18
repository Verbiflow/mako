import "./test-device-scratch.ts"
import "./test-device-publication.ts"
import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { newKeyPair, signGrant, softwareSigner } from "@mako/protocol/device-trust"
import type { JsonObject } from "@mako/host/contracts/json"
import { DeviceOperations } from "@mako/host/control/device-operations"
import { cutFile, TransferStore } from "@mako/host/control/device-transfer"
import { RemoteCallerSchema, RemoteControl, RemoteControlHost } from "@mako/host/control/remote-control"

const root = mkdtempSync(join(tmpdir(), "device-streams-"))
const device = randomUUID()
let ticketed = false
const signal = AbortSignal.timeout(60_000)
const caller = { thread: "sender", label: "Sender", tier: "full" as const }
const original = await signGrant({
  id: randomUUID(), env: "https://cloud.example", account: "account", device,
  scope: { kind: "thread", thread: caller.thread, label: caller.label },
  caps: ["files"], at: Date.now(), expires: Date.now() + 60_000,
}, await softwareSigner(await newKeyPair()))
let revoked = false
let duringPublish = () => false
let staging = false
let reads = 0
class Receiver extends TransferStore {
  override async read(hash: string) {
    reads++
    const piece = await super.read(hash)
    if (staging) revoked = true
    return piece
  }
}
const remote = new Receiver(join(root, "remote"))
const host = new RemoteControlHost({
  start: async () => {}, running: () => false, call: async () => assert.fail(), stop: async () => {},
}, () => "peer", {
  store: remote,
  operations: new DeviceOperations(join(root, "operations.sqlite")),
  trust: {
    operationIdentity: async () => ({ env: "https://cloud.example", account: "account", device }),
    check: async () => ({ run: true, trust: "granted", grant: original }),
    approve: async () => assert.fail(), asked: () => "gone",
    operationAllowed: (grant) => grant.id === original.id && !revoked && !duringPublish(),
  },
})
const Command = z.record(z.string(), z.json())
const Moved = z.object({ sent: z.number(), reused: z.number() })
let interrupted = false
let corrupt = false
let tier: "full" | "ask" = "full"
let downgrade = false
const client = new RemoteControl({
  caller: () => ({ ...caller, tier }),
  dataDir: () => root,
  store: new TransferStore(join(root, "local")),
  devices: async () => ({ current: "", devices: [{ id: device, name: "peer", operations: ticketed, link: { up: true, quiet: false, at: new Date().toISOString() } }] }),
  call: async (_device, _channel, args, within) => {
    const command = Command.parse(args[1])
    if (command.action === "xfer-entries" && corrupt) return { missing: ["0".repeat(64)] }
    const value = await host.run("desktop:sender", RemoteCallerSchema.parse(args[0]), command, within)
    if (command.action === "xfer-put" && interrupted) throw new Error("lost acknowledgement")
    if (command.action === "xfer-entries" && downgrade) tier = "ask"
    return value
  },
})
const run = (command: JsonObject) => host.run("desktop:sender", caller, command, signal)
try {
  const source = join(root, "source")
  const dest = join(root, "dest")
  mkdirSync(source)
  mkdirSync(dest)
  writeFileSync(join(source, "a"), "new")
  writeFileSync(join(source, "b"), "second")
  writeFileSync(join(dest, "a"), "old")
  const unchanged = () => {
    assert.deepEqual(readdirSync(dest), ["a"])
    assert.equal(readFileSync(join(dest, "a"), "utf8"), "old")
  }
  const push = () => client.call("one", "peer", { action: "push", local: source, path: dest, replace: true }, signal)
  corrupt = true
  await assert.rejects(push(), /outside this transfer/)
  corrupt = false
  interrupted = true
  await assert.rejects(push(), /lost acknowledgement/)
  unchanged()
  interrupted = false
  staging = true
  await assert.rejects(push(), /revoked/)
  unchanged()
  revoked = false
  ticketed = true
  await client.list()
  await assert.rejects(push(), /revoked/)
  unchanged()
  staging = revoked = false
  // Revoke after the first rename. A partial publication must put the old file back.
  duringPublish = () => existsSync(join(dest, "a")) && readFileSync(join(dest, "a"), "utf8") === "new"
  await assert.rejects(push(), /revoked/)
  unchanged()
  duringPublish = () => false
  downgrade = true
  await assert.rejects(push(), /access changed/)
  unchanged()
  downgrade = false
  tier = "full"
  const recovered = Moved.parse(await push())
  assert.equal(recovered.sent, 0)
  assert.equal(recovered.reused, 9)
  assert.equal(readFileSync(join(dest, "b"), "utf8"), "second")

  // A damaged entry on disk has the right name and size. Only those three bytes need replacing.
  const hash = createHash("sha256").update("new").digest("hex")
  writeFileSync(join(root, "remote", "pieces", hash.slice(0, 2), hash), "bad")
  rmSync(dest, { recursive: true })
  staging = true
  await assert.rejects(push(), /revoked/)
  assert.ok(!existsSync(dest))
  assert.ok(!readdirSync(root).some((name) => name.startsWith(".mako-transfer-")))
  staging = revoked = false
  writeFileSync(join(root, "remote", "pieces", hash.slice(0, 2), hash), "bad")
  const repaired = Moved.parse(await push())
  assert.equal(repaired.sent, 3)
  assert.equal(readFileSync(join(dest, "a"), "utf8"), "new")
  const file = join(root, "large")
  // The original gear hash on a fixed byte stream. Several cuts straddle read boundaries.
  const fixture = Buffer.allocUnsafe(12 * 1024 ** 2 + 9)
  let seed = 17
  for (let i = 0; i < fixture.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    fixture[i] = seed >>> 24
  }
  writeFileSync(file, fixture)
  assert.deepEqual((await cutFile(file)).map(([, size]) => size), [
    393761, 676122, 2126532, 833788, 715234, 1326305, 1642043, 458402, 2740201, 430908, 370958, 797133, 71534,
  ])
  const piece = 4 * 1024 ** 2
  writeFileSync(file, Buffer.concat([1, 2, 3].map((value) => Buffer.alloc(piece, value))))
  const manifest = z.object({ entries: z.array(z.object({ pieces: z.array(z.tuple([z.string(), z.number()])) })) })
  const offered = manifest.parse(await run({ action: "xfer-manifest", path: file }))
  const hashes = offered.entries[0]!.pieces.map(([hash]) => hash)
  assert.equal(hashes.length, 3)
  reads = 0
  await assert.rejects(run({ action: "xfer-get", hashes }), /batch/)
  await assert.rejects(run({ action: "xfer-get", hashes: [hashes[0]!, hashes[0]!] }), /batch/)
  assert.equal(reads, 0, "check the batch before allocating any pieces")
  revoked = true
  await assert.rejects(run({ action: "xfer-get", hashes: hashes.slice(0, 1) }), /revoked/)
  assert.equal(reads, 0)
  revoked = false
  await run({ action: "xfer-manifest", path: file })
  writeFileSync(file, "changed")
  const changed = await run({ action: "xfer-get", hashes: hashes.slice(0, 1) })
  assert.deepEqual(changed, { pieces: [], missing: hashes.slice(0, 1) })
  // A succession of interrupted writes cannot keep old plans alive indefinitely.
  const plan = z.object({ id: z.string() })
  const open = () => run({ action: "xfer-plan", dest: join(root, "unused") })
  const oldest = plan.parse(await open())
  for (let i = 0; i < 32; i++) await open()
  await assert.rejects(run({ action: "xfer-commit", id: oldest.id }), /isn't one/)
  assert.ok(!existsSync(join(root, "unused")))
  console.log("Device streams enforce bounded reads, access through publication and verified reuse after interruption.")
} finally {
  client.close()
  host.close()
  rmSync(root, { recursive: true, force: true })
}
