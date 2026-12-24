import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { SessionCatalog } from "../dist/catalog.js"
import { ClaudeProvider } from "../dist/providers/claude.js"

// The catalog's cache is a few megabytes of JSON written whole. A change waits for the next save, five minutes away
// (stopping saves it), rather than two seconds or half a minute: saved every 30 s, a session reader's 2.7 MB cache was
// 5 to 9 MB a minute of a Mac's writes. A sweep or a scan that changed nothing writes nothing at all.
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
  const before = await stat(cachePath)
  await appendFile(file, turn("Second"))
  const moved = new SessionCatalog([new ClaudeProvider(root)], { cachePath })
  await moved.scan()
  await moved.stop()
  assert.notEqual((await stat(cachePath)).mtimeMs, old.getTime(), "a row that changed is saved")
  // Put in place whole, by a rename: a stop partway through a save left a file cut short, and the next start peeked
  // every session again.
  assert.notEqual((await stat(cachePath)).ino, before.ino, "a save replaces the file rather than writing into it")
  const saved = await readFile(cachePath, "utf8")
  assert.equal(saved, JSON.stringify(JSON.parse(saved)), "the cache is the JSON of its rows")
  assert.equal(JSON.parse(saved).entries[file].bytes, (await stat(file)).size, "the changed row is saved as it is now")
  assert.deepEqual((await readdir(root)).filter((name) => name.endsWith(".tmp")), [], "no temporary is left")
  // Changes inside the save's window are one save, when the window is out; nothing again while nothing changes.
  const WINDOW_MS = 800
  const paced = new SessionCatalog([new ClaudeProvider(root)], { cachePath, cacheSaveMs: WINDOW_MS })
  const saving = await stat(cachePath)
  for (const text of ["Third", "Fourth", "Fifth"]) {
    await appendFile(file, turn(text))
    await paced.scan()
  }
  assert.equal((await stat(cachePath)).ino, saving.ino, "changes wait for the window")
  await delay(WINDOW_MS + 600)
  const once = await stat(cachePath)
  assert.notEqual(once.ino, saving.ino, "the window out, they are saved")
  assert.equal(JSON.parse(await readFile(cachePath, "utf8")).entries[file].bytes, (await stat(file)).size, "all of them")
  await paced.scan()
  await delay(WINDOW_MS + 300)
  assert.equal((await stat(cachePath)).ino, once.ino, "and not again while nothing changed")
  await paced.stop()
  console.log("Catalog cache saves: a change waits for the next save or the stop, the changes of a window are one save, and a scan that changed nothing writes nothing")
} finally {
  await rm(root, { recursive: true, force: true })
}
