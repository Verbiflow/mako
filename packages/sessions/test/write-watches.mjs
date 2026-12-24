import assert from "node:assert/strict"
import fs, { appendFileSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { appendFile, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { syncBuiltinESMExports } from "node:module"
import { setTimeout as delay } from "node:timers/promises"
import { SessionCatalog } from "../dist/catalog.js"
import { identityOf } from "../dist/file-identity.js"
import { CodexProvider } from "../dist/providers/codex.js"
import { NativeStores } from "../dist/read-only-sqlite.js"

/**
 * An agent run is told its session changed by a watch of each file the session is kept in (`watchWrites`). The watch
 * must stay on the file that's there, whatever happens to it, let go of every file handle it opened, and watch only the
 * files a session's entries are written to: a Codex turn writes the state database every Codex session shares about
 * ten times, and every watched Codex run read its tail for each of those writes.
 */

/** The root watches, fed by the test: what the catalog's watch of a session folder hears. */
class FedWatches {
  roots = new Map()
  watchRoot(root, onChange) {
    this.roots.set(root, onChange)
    return { close: () => this.roots.delete(root) }
  }
  hear(path, heard) {
    for (const [root, onChange] of this.roots) if (path.startsWith(root + sep)) onChange(path, heard)
  }
}

async function until(check, what, ms = 2_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(10)
  }
  assert.fail(`timed out waiting for ${what}`)
}

/** The file handles this process holds, where the platform lists them. */
const fdFolder = ["/dev/fd", "/proc/self/fd"].find((folder) => process.platform !== "win32" && existsSync(folder))
const openFiles = () => (fdFolder ? readdirSync(fdFolder).length : 0)

// Which file a path holds is its device, inode and birth time, read whole: the same inode number given again with a
// new birth time is another file, and an NTFS file ID past 2^53 keeps its low bits.
const stats = (ino, birthtimeNs) => ({ dev: 1n, ino, birthtimeNs, nlink: 1n, size: 10n })
assert.notEqual(identityOf(stats(7n, 100n)).id, identityOf(stats(7n, 200n)).id, "an inode given again is another file")
assert.notEqual(identityOf(stats(2n ** 53n, 1n)).id, identityOf(stats(2n ** 53n + 1n, 1n)).id, "file IDs past 2^53 stay apart")
assert.equal(identityOf({ ...stats(7n, 1n), nlink: 0n }), null, "a file with no links left is none")

const home = await mkdtemp(join(tmpdir(), "mako-write-watches-"))
const measured = []
try {
  const dated = join(home, ".codex", "sessions", "2026", "12", "24")
  await mkdir(dated, { recursive: true })
  const line = (type, payload) => `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload })}\n`
  const message = (text) => line("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text }] })
  const rollout = (id) => join(dated, `rollout-2026-12-24T10-00-00-${id}.jsonl`)
  const begin = (id) => line("session_meta", { id, cwd: home }) + line("turn_context", { model: "gpt-5.6-sol" }) + message(`Session ${id}`)
  const ids = Array.from({ length: 6 }, (_, index) => `01a0f000-0000-7000-8000-00000000000${index}`)
  const database = join(home, ".codex", "state_5.sqlite")
  const state = new DatabaseSync(database)
  state.exec("PRAGMA journal_mode=WAL; CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, updated_at_ms INTEGER, thread_source TEXT, rollout_path TEXT)")
  for (const id of ids) {
    state.prepare("INSERT INTO threads VALUES (?, NULL, ?, ?, ?, 'user', ?)").run(id, `Session ${id}`, home, Date.now(), rollout(id))
    await writeFile(rollout(id), begin(id))
  }

  const watches = new FedWatches()
  const catalog = new SessionCatalog([new CodexProvider(new NativeStores(false), home)], { watches })
  await catalog.scan()
  catalog.startWatching()
  await until(() => watches.roots.size > 0, "the roots are watched")
  const watchRun = (id) => {
    const told = []
    const stop = catalog.watchWrites(rollout(id), () => told.push(Date.now()))
    return { told, stop }
  }
  const toldOf = async (run, write, what) => {
    const had = run.told.length
    const at = Date.now()
    await write()
    await until(() => run.told.length > had, what)
    return run.told.at(-1) - at
  }
  const baselineFiles = openFiles()

  // A file replaced as its watch is made (in the same turn of the event loop, before macOS registers the watch) left
  // the watch on the file that went: a run heard none of its session's writes again.
  const [replaced, shared, quiet, missing, failed, refused] = ids
  const early = watchRun(replaced)
  writeFileSync(`${rollout(replaced)}.next`, begin(replaced) + message("Rewritten whole as it was watched."))
  renameSync(`${rollout(replaced)}.next`, rollout(replaced))
  await delay(100)
  measured.push(`a write to a file replaced as its watch was made: told in ${await toldOf(early, () => appendFile(rollout(replaced), message("Written to the new file.")), "a write to a file replaced as it was watched")} ms`)
  early.stop()

  // And a write made then, to the file the watch is of, which macOS's watch doesn't hear either.
  const appended = watchRun(replaced)
  const appendedAt = Date.now()
  appendFileSync(rollout(replaced), message("Written as it was watched."))
  await until(() => appended.told.length > 0, "a write made as the file's watch was made")
  measured.push(`a write made as its file's watch was made: told in ${appended.told[0] - appendedAt} ms`)
  appended.stop()

  // And one rewritten in place at the same size then: the same file, as long, written later.
  const rewritten = watchRun(replaced)
  const text = readFileSync(rollout(replaced), "utf8")
  const rewrittenAt = Date.now()
  writeFileSync(rollout(replaced), text.replace("Rewritten whole", "REWRITTEN WHOLE"))
  await until(() => rewritten.told.length > 0, "a same-size rewrite made as the file's watch was made")
  measured.push(`a same-size rewrite made as its file's watch was made: told in ${rewritten.told[0] - rewrittenAt} ms`)
  rewritten.stop()

  // The state database every Codex session shares holds their names, none of their entries: a write there tells no run.
  const named = watchRun(shared)
  const others = [quiet, missing].map(watchRun)
  await delay(100)
  const touch = state.prepare("UPDATE threads SET updated_at_ms = ? WHERE id = ?")
  for (let write = 0; write < 10; write++) {
    touch.run(Date.now(), ids[5])
    await delay(30)
  }
  state.prepare("UPDATE threads SET name = ? WHERE id = ?").run("Renamed", shared)
  await delay(300)
  assert.deepEqual([named, ...others].map((run) => run.told.length), [0, 0, 0], "a write to the shared database tells no run")
  assert.deepEqual([...catalog["writeFiles"].keys()].filter((file) => file.startsWith(database)), [], "as no run watches it")
  measured.push(`${await toldOf(named, () => appendFile(rollout(shared), message("A step.")), "a run's own write")} ms to tell a run of its own write`)

  // Changes heard close together are told once at once and once when the interval ends, on the monotonic clock.
  await delay(150)
  const toldBefore = named.told.length
  for (let change = 0; change < 10; change++) catalog["fileWritten"](rollout(shared))
  assert.equal(named.told.length - toldBefore, 1, "ten changes heard at once are told once at once")
  await delay(200)
  assert.equal(named.told.length - toldBefore, 2, "and once more when the interval ends")
  // A clock set back an hour doesn't hold the next telling for that hour.
  const realNow = Date.now
  Date.now = () => realNow() - 3_600_000
  try {
    const toldThen = named.told.length
    catalog["fileWritten"](rollout(shared))
    await delay(150)
    assert.equal(named.told.length - toldThen, 1, "a change after the clock was set back is told")
  } finally {
    Date.now = realNow
  }

  // A file replaced while its watch hears nothing (as one replaced before macOS registered the watch) is watched again
  // when the root hears the rename, and at the active look: what was there is no longer the file watched.
  const deaf = others[0]
  const deafen = () => catalog["writeFiles"].get(rollout(quiet)).watcher.close()
  const replace = (text) => {
    writeFileSync(`${rollout(quiet)}.next`, begin(quiet) + message(text))
    renameSync(`${rollout(quiet)}.next`, rollout(quiet))
  }
  deafen()
  replace("Replaced while its watch heard nothing.")
  watches.hear(rollout(quiet), "rename")
  await until(() => deaf.told.length > 0, "a file the root heard replaced")
  await toldOf(deaf, () => appendFile(rollout(quiet), message("Written after the root heard it replaced.")), "a write to a file the root heard replaced")
  deafen()
  replace("Replaced again, heard by nothing.")
  const toldDeaf = deaf.told.length
  await catalog.reconcileActive()
  await until(() => deaf.told.length > toldDeaf, "a file the active look found replaced")
  await toldOf(deaf, () => appendFile(rollout(quiet), message("Written after the active look found it replaced.")), "a write to a file the active look found replaced")

  // A session file that went and came back is watched again when the root hears it come: its writes are heard.
  const gone = others[1]
  await unlink(rollout(missing))
  await until(() => gone.told.length > 0, "a watched session whose file went")
  await writeFile(rollout(missing), begin(missing))
  watches.hear(rollout(missing), "rename")
  await delay(100)
  await toldOf(gone, () => appendFile(rollout(missing), message("Written to the file that came back.")), "a write to a file the root heard come back")

  // And at the active look, when nothing heard it come.
  await unlink(rollout(missing))
  await until(() => catalog["writeFiles"].get(rollout(missing))?.watcher === null, "the watch of the file that went is let go")
  await writeFile(rollout(missing), begin(missing))
  await catalog.reconcileActive()
  await delay(100)
  await toldOf(gone, () => appendFile(rollout(missing), message("Written after the active look.")), "a write to a file the active look found back")

  // A watch that fails is made again: its writes go on being heard.
  const failing = watchRun(failed)
  await delay(100)
  const held = catalog["writeFiles"].get(rollout(failed))
  const broken = held.watcher
  broken.emit("error", new Error("The watch failed."))
  assert.notEqual(held.watcher, broken, "a failed watch is made again")
  await toldOf(failing, () => appendFile(rollout(failed), message("Written after the watch failed.")), "a write after the watch failed")

  // A watch that can't be made on a file that's there (out of file handles, inotify's watches used up) is tried again at
  // each active look. Until it's made, a look tells the run only when the file moved since the last look, and the
  // refusal is logged once, not at every look: a run of a file nobody writes isn't read for nothing every 15 s.
  const realWatch = fs.watch
  const realWarn = console.warn
  const warned = []
  let starved
  try {
    fs.watch = (path, ...rest) => {
      if (path === rollout(refused)) throw Object.assign(new Error("EMFILE: too many open files, watch"), { code: "EMFILE" })
      return realWatch(path, ...rest)
    }
    syncBuiltinESMExports()
    console.warn = (...line) => warned.push(line)
    starved = watchRun(refused)
    assert.equal(catalog["writeFiles"].get(rollout(refused)).watcher, null, "a watch that couldn't be made is none")
    await delay(150)
    const before = starved.told.length
    for (let look = 0; look < 5; look++) {
      await catalog.reconcileActive()
      await delay(150)
    }
    const idle = starved.told.length - before
    assert.equal(idle, 0, "five looks at an unwatched file nobody wrote tell its run nothing")
    const refusals = warned.filter((line) => line.includes(rollout(refused)))
    assert.equal(refusals.length, 1, "a refused watch is logged once, not at each look")
    measured.push(`an unwatched file nobody wrote: ${idle} tells in 5 looks, the refusal logged ${refusals.length} time`)
    await toldOf(starved, async () => {
      await appendFile(rollout(refused), message("Written while it couldn't be watched."))
      await catalog.reconcileActive()
    }, "a write to an unwatched file, at the next look")
  } finally {
    fs.watch = realWatch
    console.warn = realWarn
    syncBuiltinESMExports()
  }
  await toldOf(starved, () => catalog.reconcileActive(), "the look that makes the watch")
  assert.ok(catalog["writeFiles"].get(rollout(refused)).watcher, "the active look makes it")
  await toldOf(starved, () => appendFile(rollout(refused), message("Written once it could be watched.")), "a write once the file could be watched")

  // Every watch made along the way is let go: a run's watch of a file it replaced, failed or lost leaks no handle.
  for (const run of [named, failing, starved, ...others]) run.stop()
  assert.equal(catalog["writeFiles"].size, 0, "no watched file is kept")
  if (fdFolder) assert.equal(openFiles(), baselineFiles, "and no file handle")
  state.close()

  await catalog.stop()
  // A watch asked for once the catalog has stopped watches nothing.
  const stoppedFiles = openFiles()
  const late = catalog.watchWrites(rollout(shared), () => {})
  assert.equal(catalog["writeFiles"].get(rollout(shared))?.watcher ?? null, null, "a stopped catalog makes no watch")
  if (fdFolder) assert.equal(openFiles(), stoppedFiles, "nor holds a file handle for one")
  late()
  console.log(`write watches: on the file that's there, only the files a session's entries are in, no handle kept\n  ${measured.join("\n  ")}`)
} finally {
  await rm(home, { recursive: true, force: true })
}
