import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { z } from "zod"
import { Git } from "@mako/git"
import { ClaimReceiptSchema, DeviceIdSchema, HandoffSchema, MoveIdSchema, type ExecutionOwner } from "@mako/host/contracts/thread-execution"
import type { ThreadId } from "@mako/host/contracts/thread-identity"
import { ThreadStore } from "@mako/host/threads/store"
import { applyMoveCheckpoint, captureMoveCheckpoint } from "@mako/host/workspaces/move-checkpoint"
import { MoveCheckpointSchema } from "@mako/protocol/moves"

// Only the checkpoint and the wire records cross systems. A second Mac job reopens
// the first Mac's closed store to test the return after the sender has gone offline.
const leg = z.enum(["out", "back", "home"]).parse(process.argv[2])
if (process.env.GITHUB_ACTIONS) assert.equal(process.platform, leg === "back" ? "win32" : "darwin")
const exchange = resolve(z.string().min(1).parse(process.argv[3]))
const PacketSchema = z.object({
  checkpoint: MoveCheckpointSchema,
  handoff: HandoffSchema,
  hash: z.string().length(64),
  receipt: ClaimReceiptSchema.optional(),
})
const actor = { kind: "service", name: "handoff" } as const
const root = mkdtempSync(join(tmpdir(), "mako device trip "))
const git = new Git()
const run = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
const hash = () => createHash("sha256").update(readFileSync(join(root, "payload.bin"))).digest("hex")
const outbound = join(exchange, "out")
const returning = join(exchange, "back")
const database = join(exchange, "original.sqlite")
const start = performance.now()

async function send(store: ThreadStore, thread: ThreadId, target: ExecutionOwner, to: string, receipt?: z.infer<typeof ClaimReceiptSchema>) {
  mkdirSync(to)
  const { checkpoint } = await captureMoveCheckpoint(git, root, to)
  const move = MoveIdSchema.parse(randomUUID())
  store.beginMove({ move, thread, target, actor })
  const handoff = store.release({ operationId: randomUUID(), move, actor })
  assert.equal(handoff.sessions.length, 1)
  for (const session of handoff.sessions) assert.equal(store.execution(session.id)?.state, "in-transit")
  const packet = PacketSchema.parse({ checkpoint, handoff, hash: hash(), receipt })
  writeFileSync(join(to, "packet.json"), JSON.stringify(packet))
}

async function transfer() {
  run("init", "--quiet", "--initial-branch=trip")
  run("config", "core.autocrlf", "false")
  const text = join(root, "work file.txt")
  const binary = join(root, "payload.bin")
  if (leg === "out") {
    mkdirSync(exchange, { recursive: true })
    assert.ok(!existsSync(database))
    writeFileSync(join(root, ".gitignore"), "local-only\n")
    writeFileSync(text, randomUUID())
    run("add", ".")
    run("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "Start the trip")
    writeFileSync(text, "staged")
    run("add", "work file.txt")
    writeFileSync(text, "outbound")
    writeFileSync(binary, randomBytes(1024 * 1024))
    writeFileSync(join(root, "local-only"), "ignored")
    const mac = new ThreadStore(database)
    try {
      const session = mac.registerJournal({ harness: "codex", conversationId: randomUUID(), createdAt: Date.now(), bindings: [] }, mac.person())
      await send(mac, session.thread, { kind: "device", device: DeviceIdSchema.parse(randomUUID()) }, outbound)
    } finally {
      mac.close()
    }
    return
  }

  const from = leg === "back" ? outbound : returning
  const { handoff, checkpoint, hash: expected, receipt } = PacketSchema.parse(JSON.parse(readFileSync(join(from, "packet.json"), "utf8")))
  const file = join(from, "checkpoint.bundle")
  const partial = join(from, "interrupted.bundle")
  writeFileSync(partial, readFileSync(file).subarray(0, 256))
  await assert.rejects(applyMoveCheckpoint(git, root, partial, checkpoint), { kind: "mismatch" })
  assert.ok(!existsSync(text))
  await applyMoveCheckpoint(git, root, file, checkpoint)
  assert.equal(hash(), expected)
  assert.equal(run("show", ":work file.txt"), "staged")
  assert.equal(readFileSync(text, "utf8"), leg === "back" ? "outbound" : "returning")
  assert.equal(run("ls-files", "--others", "--exclude-standard"), "payload.bin")
  assert.ok(!existsSync(join(root, "local-only")))
  const store = leg === "back" ? new ThreadStore(join(root, ".git", "receiver.sqlite"), { self: handoff.target }) : new ThreadStore(database)
  try {
    assert.deepEqual(store.self, handoff.target)
    const session = handoff.sessions[0]!
    if (leg === "home") {
      assert.ok(receipt)
      assert.equal(store.execution(session.id)?.state, "in-transit")
      store.confirm({ operationId: randomUUID(), receipt, actor })
      assert.equal(store.execution(session.id)?.state, "elsewhere")
    }
    const claim = () => store.claim({ operationId: randomUUID(), handoff, actor })
    const claimed = claim()
    assert.deepEqual(claim(), claimed, "a lost receipt cannot claim the same session twice")
    assert.equal(store.execution(session.id)?.generation, leg === "back" ? 3 : 5)
    assert.equal(store.execution(session.id)?.state, "here")
    assert.equal(store.journalPlacement(session.journals[0]!)?.thread, handoff.thread.id)
    if (leg === "back") {
      writeFileSync(text, "returning")
      writeFileSync(binary, randomBytes(1024 * 1024))
      await send(store, handoff.thread.id, handoff.source, returning, claimed)
    }
  } finally {
    store.close()
  }
}

try {
  await transfer()
  console.log({ leg, platform: process.platform, ms: Math.round(performance.now() - start), peakKiB: process.resourceUsage().maxRSS })
} finally {
  rmSync(root, { recursive: true, force: true })
}
