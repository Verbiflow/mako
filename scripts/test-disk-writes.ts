import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { spawn } from "node:child_process"
import { constants, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { emptyBroker, stepAll, type Grant } from "@mako/protocol/borrow"
import type { Entry } from "@mako/sessions"
import { LocalBorrowing } from "@mako/host/base/local-borrowing"
import { listUnnamed } from "../packages/sessions/src/record-orphans.ts"
import { ViewCache } from "../packages/sessions/src/view-cache.ts"
import { diskWriteReader, megabytes } from "./lib/process-disk-writes.ts"

/**
 * What Mako writes to the disk, held to a budget. macOS once counted 137 GB in 24 minutes, and nobody saw it: each
 * write was right, and there was only far more of it than what changed. So each stretch here does what a person's Mac
 * does all day, on stores as large as a person's, and fails past what its changes are worth. The bytes are the
 * system's own count for the process, so a new writer, a copy or a temporary file counts without being named here.
 *
 *   npm run test:disk-writes
 *
 * About half a minute. The last stretch is a real host with Fins at work (`bench:host-load`).
 */
const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "mako-disk-writes-"))
const read = diskWriteReader(join(root, "sampler"))
if (!read) {
  console.log(`disk writes: ${process.platform} doesn't say what a process writes; nothing measured`)
  process.exit(0)
}
const written = () => read([process.pid]).get(process.pid) ?? 0
const results: { stretch: string; wroteMb: number; budgetMb: number }[] = []
async function stretch(name: string, budgetMb: number, work: () => Promise<void> | void): Promise<void> {
  const before = written()
  await work()
  results.push({ stretch: name, wroteMb: megabytes(written() - before), budgetMb })
}

/** Whether a copy on this volume shares its blocks, as every Mac's does: elsewhere a view's copy is written whole. */
function sharesBlocks(): boolean {
  if (process.platform === "darwin") return true
  try {
    writeFileSync(join(root, "probe"), "probe")
    copyFileSync(join(root, "probe"), join(root, "probe-copy"), constants.COPYFILE_FICLONE_FORCE)
    return true
  } catch {
    return false
  }
}

async function sweep(): Promise<void> {
  const db = new DatabaseSync(join(root, "records.sqlite"))
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE versions (id INTEGER PRIMARY KEY, chunks BLOB NOT NULL); CREATE TABLE chunks (hash BLOB PRIMARY KEY) WITHOUT ROWID; BEGIN")
  const version = db.prepare("INSERT INTO versions (chunks) VALUES (?)")
  const chunk = db.prepare("INSERT INTO chunks (hash) VALUES (?)")
  // The versions name them in the order sessions wrote them, which is none.
  const hashes = Array.from({ length: 200_000 }, () => randomBytes(32))
  for (const hash of hashes) version.run(hash)
  for (const hash of hashes.sort(Buffer.compare)) chunk.run(hash)
  const lost = randomBytes(32)
  chunk.run(lost)
  db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)")
  await stretch("a sweep of 200,000 chunks", 5, () => assert.equal(listUnnamed(db), 1, "the one no version names"))
  db.close()
}

async function view(): Promise<void> {
  const path = join(root, "session.jsonl")
  const views = new ViewCache(join(root, "views"), () => "build")
  const ref = { harness: "fixture", nativeId: "one", path, bytes: 1, mtimeMs: 1 }
  const entry = (id: number): Entry => ({ type: "user", id: `e${id}`, text: randomBytes(3_000).toString("base64") })
  const entries = Array.from({ length: 3_000 }, (_, index) => entry(index))
  const resume = (at: number) => ({ byte: 0, entry: at, seal: { identity: "", from: 0, to: 0, sha256: "" } })
  await views.write(path, { bytes: 1, mtimeMs: 1 }, { ref, entries, resume: resume(entries.length - 10) }, 50)
  await stretch("a session of 9 MB read as it grows, 20 times", 12, async () => {
    for (let grown = 2; grown < 22; grown++) {
      entries.push(entry(entries.length))
      const at = entries.length - 10
      assert.ok(await views.continued(path, { bytes: grown, mtimeMs: 1 }, async (from) => ({ ref, checkpoint: grown, entries: entries.slice(from.entry), resume: resume(at) })))
    }
  })
  views.close()
}

async function borrowing(): Promise<void> {
  const folder = join(root, "borrowing")
  mkdirSync(folder)
  const at = Date.now()
  const grant: Grant = { id: "items", resource: { kind: "tree", ref: "items" }, scope: { level: "account", account: "local" }, source: { kind: "vault" }, mode: "copy", access: "read", lifetime: { until: "revoked" }, ask: "never", secret: false, grantedBy: { kind: "person", account: "local" }, grantedAt: at - 1_000, version: 1 }
  const { state } = stepAll(emptyBroker("local"), [
    { type: "grant", grant, at },
    ...Array.from({ length: 3_000 }, (_, index) => ({ type: "borrow" as const, need: { kind: "tree" as const, ref: `items/f${index}`, mode: "copy" as const, for: { account: "local", repository: "example/project", thread: "thread", place: { kind: "machine" as const, machine: "m1" } }, correlationId: `n${index}`, why: "a fixture" }, at, lease: `lease-${index}`, ask: `ask-${index}`, content: { version: "a".repeat(64), size: 1 } })),
  ])
  writeFileSync(join(folder, "state.json"), JSON.stringify({ state, waiting: [], unanswered: [] }))
  // The worktrees' files and the secrets, as a host opens them: one folder, two brokers.
  const brokers = [0, 1].map(() => new LocalBorrowing({ folder, device: "mac", account: "local", sources: {} }))
  await Promise.all(brokers.map((broker) => broker.tick()))
  await stretch("a quarter of an hour of a Mac saying its room, over 3,000 leases", 12, async () => {
    for (let said = 0; said < 60; said++) for (const broker of brokers) {
      await broker.advertise([], { used: said % 7, of: 8 })
      await broker.tick()
    }
  })
  await Promise.all(brokers.map((broker) => broker.close()))
}

/** A real host over a small world, its windows open and its Fins at work, for 20 s: it fails by its own budget. */
function host(): Promise<{ code: number | null; output: string }> {
  const bench = spawn(process.execPath, ["--import", "tsx", "scripts/bench-host-load.ts", "--scale", "tiny", "--seconds", "20", "--warmup", "3", "--windows", "1", "--account", "--times", "1000", "--max-writes-mb", "25", "--root", join(root, "world")], { stdio: ["ignore", "ignore", "pipe"] })
  let output = ""
  bench.stderr.setEncoding("utf8").on("data", (text: string) => { output += text })
  return new Promise((done) => bench.once("exit", (code) => done({ code, output })))
}

try {
  const hosted = host()
  await sweep()
  if (sharesBlocks()) await view()
  else console.log("a growing session's view: not measured, since this volume makes no clones")
  await borrowing()
  const { code, output } = await hosted
  const said = /The host and its session reader wrote .*/.exec(output)?.[0]
  assert.equal(code, 0, output)
  assert.ok(said, output)
  console.table(results)
  console.log(said)
  for (const { stretch: name, wroteMb, budgetMb } of results)
    assert.ok(wroteMb <= budgetMb, `${name} wrote ${wroteMb} MB, past ${budgetMb} MB: something writes more than what changed (docs/storage.md, "What Mako writes")`)
  console.log("disk writes: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
