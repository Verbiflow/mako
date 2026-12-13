import assert from "node:assert/strict"
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SessionCatalog } from "../dist/catalog.js"

// Reading a SQLite store in WAL mode writes its -shm file, so a catalog
// that took -shm writes for changes peeked every store it read, forever.
const root = await mkdtemp(join(tmpdir(), "mako-shm-events-"))
// File events can arrive seconds late on a busy Mac, but in order: once a
// marker written after a change is seen, the change was delivered too.
const seen = new Set()
// The bound for anything that follows a file event, the rescan it starts included: a condition, never a wait.
const EVENTS_MS = 60_000
let markers = 0
const drained = async ({ starting = false } = {}) => {
  const marker = `marker-${++markers}`
  for (let waited = 0; !seen.has(marker); waited += 50) {
    assert.ok(waited < EVENTS_MS, `file events arrive (${marker})`)
    // The native stream can start after fs.watch returns. Probe until it hears a write
    // before testing SQLite. Each subsequent marker and database write happens once.
    if (waited === 0 || starting) await writeFile(join(root, marker), String(waited))
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
try {
  const store = join(root, "store.db")
  await writeFile(store, "")
  let peeks = 0
  const stamp = async () => {
    const info = await stat(store)
    const wal = await stat(`${store}-wal`).catch(() => null)
    return { path: store, bytes: info.size, mtimeMs: info.mtimeMs, revision: String(wal?.mtimeMs ?? "missing") }
  }
  let discoveries = 0
  // Periodic discovery sweeps run too, so the rescans a write causes are
  // counted by the events the provider accepts.
  const accepted = []
  // One database for every session, like OpenCode and Devin: any write
  // under the root re-runs discovery and drops the provider's cached reads.
  const provider = {
    harness: "cursor",
    displayName: "Fixture",
    roots: () => [root],
    rescanRoot: () => true,
    rescanDebounceMs: 50,
    // Like OpenCode and Devin: only the database and its sidecars count.
    watchTarget(path) {
      const name = path.slice(root.length + 1)
      seen.add(name)
      if (!path.startsWith(store)) return null
      accepted.push(name)
      return path
    },
    async discover() {
      discoveries++
      return [await stamp()]
    },
    stat: stamp,
    async peek(file) {
      peeks++
      await writeFile(`${store}-shm`, String(peeks))
      return { harness: "cursor", nativeId: "fixture", path: file.path, title: "Fixture", updatedAt: new Date(file.mtimeMs).toISOString() }
    },
    async read() {
      return null
    },
  }
  const catalog = new SessionCatalog([provider])
  await catalog.scan()
  catalog.startWatching()
  // A backlogged fseventsd can deliver the store's creation, written before
  // watching began, after it; the marker proves it has arrived by now.
  await drained({ starting: true })
  const afterScan = peeks
  const scanned = discoveries
  const before = accepted.length
  assert.equal(afterScan, 1, "the scan peeks once")

  await writeFile(`${store}-shm`, "reader")
  await drained()
  assert.equal(seen.has("store.db-shm"), false, "-shm events never reach the provider")
  assert.deepEqual(accepted.slice(before), [], "a -shm write, a reader's or the catalog's own, re-runs no discovery")
  assert.equal(peeks, afterScan)

  await writeFile(`${store}-wal`, "commit")
  await drained()
  // The rescan a -wal write starts is debounced behind the same late events, so it waits as long as they may.
  for (let waited = 0; peeks === afterScan && waited < EVENTS_MS; waited += 50)
    await new Promise((resolve) => setTimeout(resolve, 50))
  assert.ok(accepted.slice(before).includes("store.db-wal") && discoveries > scanned, "a -wal write re-runs discovery")
  assert.equal(peeks, afterScan + 1, "and refreshes the changed session")
  const settled = accepted.length
  await drained()
  assert.deepEqual(accepted.slice(settled), [], "the peek's own -shm write does not start another")
  assert.equal(peeks, afterScan + 1)
  await catalog.stop()
  console.log("SQLite -shm writes: ignored by the watcher, so a read never re-triggers itself; -wal writes still refresh")
} finally {
  await rm(root, { recursive: true, force: true })
}
