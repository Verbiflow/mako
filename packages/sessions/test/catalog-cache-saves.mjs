import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { SessionCatalog } from "../dist/catalog.js"
import { ClaudeProvider } from "../dist/providers/claude.js"

// The catalog's cache is a few megabytes of JSON written whole. A change waits for the next save, half a minute away
// (stopping saves it), rather than two seconds; a sweep or a scan that changed nothing writes nothing at all.
const root = await mkdtemp(join(tmpdir(), "mako-catalog-cache-saves-"))
try {
  const folder = join(root, ".claude", "projects", "-repo")
  const file = join(folder, "session.jsonl")
  await mkdir(folder, { recursive: true })
  const turn = (text) => `${JSON.stringify({ type: "user", sessionId: "session", cwd: root, timestamp: "2026-09-11T07:50:38Z", message: { role: "user", content: text } })}\n`
  await writeFile(file, turn("First"))
  const cachePath = join(root, "catalog-cache.json")
  const listed = async () => Object.keys(JSON.parse(await readFile(cachePath, "utf8")).entries)

  // A new row waits for the next save: none two and a half seconds on, and stopping writes it.
  const first = new SessionCatalog([new ClaudeProvider(root)], { cachePath })
  assert.deepEqual((await first.scan()).map((row) => row.path), [file])
  await delay(2_500)
  assert.equal(existsSync(cachePath), false, "a change isn't written within seconds")
  await first.stop()
  assert.deepEqual(await listed(), [file], "stopping saves what waits")

  // Started from that cache with nothing changed: its scan writes nothing, now or as it stops.
  const old = new Date("2026-01-01T00:00:00Z")
  await utimes(cachePath, old, old)
  const unchanged = new SessionCatalog([new ClaudeProvider(root)], { cachePath })
  await unchanged.scan()
  await unchanged.stop()
  assert.equal((await stat(cachePath)).mtimeMs, old.getTime(), "a scan that changed nothing writes nothing")

  // A file that moved is a change, saved as the catalog stops.
  await appendFile(file, turn("Second"))
  const moved = new SessionCatalog([new ClaudeProvider(root)], { cachePath })
  await moved.scan()
  await moved.stop()
  assert.notEqual((await stat(cachePath)).mtimeMs, old.getTime(), "a row that changed is saved")
  console.log("Catalog cache saves: a change waits for the next save or the stop, and a scan that changed nothing writes nothing")
} finally {
  await rm(root, { recursive: true, force: true })
}
