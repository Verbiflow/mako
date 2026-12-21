import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { appendFile, copyFile, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { SessionCatalog } from "../dist/catalog.js"
import { CodexProvider } from "../dist/providers/codex.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"

/**
 * What the record store keeps when its commits go to the log without waiting for the drive (`synchronous = NORMAL`):
 * a process killed mid-capture (SIGKILL) loses no capture it finished, and a power cut, which takes back the commits
 * since the last sync of the log (here, the store's files put back as they were before them), loses nothing either:
 * the next start's backfill finds each session's held stamp behind its files and takes the tail again.
 */

const stores = new NativeStores(true)
const child = new URL("./record-durability-child.mjs", import.meta.url).pathname
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")

async function stored(store, harness, key) {
  const parts = []
  for await (const part of store.content(harness, key)) parts.push(part)
  return Buffer.concat(parts)
}

async function until(check, what, ms = 20_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(10)
  }
  assert.fail(`timed out waiting for ${what}`)
}

const root = await mkdtemp(join(tmpdir(), "mako-record-durability-"))
try {
  // ── A process killed while it captures: every capture it said it finished is there, and the store reads whole.
  {
    const folder = join(root, "killed")
    const home = join(root, "killed-home")
    await mkdir(home, { recursive: true })
    const running = spawn(process.execPath, [child, folder, home, "turns"], { stdio: ["ignore", "pipe", "inherit"] })
    const said = []
    let out = ""
    running.stdout.setEncoding("utf8")
    running.stdout.on("data", (text) => {
      out += text
      for (const match of out.matchAll(/^captured (\d+) (\w+)$/gm)) said.push({ bytes: Number(match[1]), sha: match[2] })
      out = out.slice(out.lastIndexOf("\n") + 1)
    })
    await until(() => said.length >= 25, "twenty-five captures")
    const exited = once(running, "exit")
    running.kill("SIGKILL")
    const [code, signal] = await exited
    assert.equal(signal, "SIGKILL", `killed, not exited (${code})`)
    const last = said.at(-1)
    const file = await readFile(join(home, "turns.jsonl"))
    const store = new RecordStore(folder, stores)
    try {
      const [unit] = store.units("fixture", "turns")
      const held = await stored(store, "fixture", unit.key)
      assert.ok(held.length >= last.bytes, `the last capture it said it finished is held (${held.length} of ${last.bytes} bytes)`)
      assert.ok(file.subarray(0, held.length).equals(held), "and what's held is the session's own bytes")
      if (held.length === last.bytes) assert.equal(sha(held), last.sha)
      assert.deepEqual(await store.verify(), [], "every chunk reads back with its hash")
    } finally {
      await store.close()
    }
  }

  // ── A power cut: the commits since the log's last sync are gone at the next start, and the backfill takes them again.
  {
    const nativeStores = new NativeStores(false)
    const home = join(root, "cut-home")
    const dated = join(home, ".codex", "sessions", "2026", "10", "14")
    await mkdir(dated, { recursive: true })
    const id = "01a0e74f-b716-77a2-8b46-000000000001"
    const path = join(dated, `rollout-2026-10-14T02-10-00-${id}.jsonl`)
    const line = (type, payload) => `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload })}\n`
    const message = (role, text) => line("response_item", { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] })
    await writeFile(path, line("session_meta", { id, cwd: home }) + message("user", "Task") + message("assistant", `Done. ${"x".repeat(40_000)}`))
    const state = new DatabaseSync(join(home, ".codex", "state_5.sqlite"))
    state.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, updated_at_ms INTEGER, thread_source TEXT, rollout_path TEXT)")
    state.prepare("INSERT INTO threads VALUES (?, NULL, 'Task', ?, ?, 'user', ?)").run(id, home, Date.now(), path)
    state.close()
    const recordsPath = join(home, "mako-records")
    const startPass = async () => {
      const catalog = new SessionCatalog([new CodexProvider(nativeStores, home)], { recordsPath, recordsHome: home, backfill: true })
      await catalog.scan()
      catalog.startWatching()
      await until(() => catalog.backfillProgress?.endedAt, "the backfill's pass")
      const progress = catalog.backfillProgress
      await catalog.stop()
      return progress
    }
    const held = async () => {
      const store = new RecordStore(recordsPath, stores)
      try {
        const unit = store.units("codex", id).find((candidate) => candidate.key.endsWith(".jsonl"))
        return { bytes: await stored(store, "codex", unit.key), problems: await store.verify() }
      } finally {
        await store.close()
      }
    }
    assert.equal((await startPass()).captured, 1, "the first start takes the session")
    // What the disk held at the log's last sync: the store's index, without the commits that come next.
    const synced = join(root, "synced")
    await mkdir(synced, { recursive: true })
    const indexFiles = (await readdir(recordsPath)).filter((name) => name.startsWith("records.sqlite"))
    for (const name of indexFiles) await copyFile(join(recordsPath, name), join(synced, name))
    // The agent goes on; a capture takes its turn, and the packs it wrote are synced before its commit, as each is.
    await appendFile(path, message("user", "More") + message("assistant", `Again. ${"y".repeat(30_000)}`))
    const later = new Date(Date.now() + 2_000)
    await utimes(path, later, later)
    assert.equal((await startPass()).captured, 1, "the turn is taken")
    const whole = await readFile(path)
    assert.equal(sha((await held()).bytes), sha(whole))
    // The power goes: the log's commits since its last sync are lost, the packs' synced bytes stay.
    for (const name of (await readdir(recordsPath)).filter((name) => name.startsWith("records.sqlite"))) await rm(join(recordsPath, name))
    for (const name of indexFiles) await copyFile(join(synced, name), join(recordsPath, name))
    const cut = await held()
    assert.ok(cut.bytes.length < whole.length, "the turn's capture is gone with the commits")
    assert.deepEqual(cut.problems, [], "and what's left reads back whole: no commit names a chunk the cut took")
    // The next start: the session's files are past the stamp the store holds, so the backfill takes the tail again.
    assert.equal((await startPass()).captured, 1, "the next start takes the session again")
    const recovered = await held()
    assert.equal(sha(recovered.bytes), sha(whole), "and holds it whole")
    assert.deepEqual(recovered.problems, [])
  }

  console.log("Record durability: a capture process killed loses no capture it finished; a power cut's lost commits are taken again from the session's files at the next start")
} finally {
  await rm(root, { recursive: true, force: true })
}
