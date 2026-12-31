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
  const ids = Array.from({ length: 14 }, (_, index) => `01a0f000-0000-7000-8000-${String(index).padStart(12, "0")}`)
  const database = join(home, ".codex", "state_5.sqlite")
  const state = new DatabaseSync(database)
  state.exec("PRAGMA journal_mode=WAL; CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, updated_at_ms INTEGER, thread_source TEXT, rollout_path TEXT)")
  for (const id of ids) {
    state.prepare("INSERT INTO threads VALUES (?, NULL, ?, ?, ?, 'user', ?)").run(id, `Session ${id}`, home, Date.now(), rollout(id))
    await writeFile(rollout(id), begin(id))
  }

  const watches = new FedWatches()
  const codex = new CodexProvider(new NativeStores(false), home)
  const catalog = new SessionCatalog([codex], { watches })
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
  const [replaced, shared, quiet, missing, failed, refused, vanishing, first, second, store, muted, raced, third, fourth] = ids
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
  // each active look. Until it's made, a look tells the run only when the file moved since its runs were last told, and
  // the refusal is logged once, not at every look: a run of a file nobody writes isn't read for nothing every 15 s.
  const realWatch = fs.watch
  const realStat = fs.statSync
  const realWarn = console.warn
  const warned = []
  const refusing = new Map()
  const refusalsOf = (file) => warned.filter((line) => line.includes(file)).length
  const heldOf = (file) => catalog["writeFiles"].get(file)
  const look = async () => {
    await catalog.reconcileActive()
    await delay(150)
  }
  const since = async (run, act) => {
    const had = run.told.length
    await act()
    return run.told.length - had
  }
  const entryPaths = codex.entryPaths.bind(codex)
  const runs = []
  let starved
  try {
    fs.watch = (path, ...rest) => {
      const code = refusing.get(path)
      if (code) throw Object.assign(new Error(`${code}: the watch was refused`), { code })
      return realWatch(path, ...rest)
    }
    syncBuiltinESMExports()
    console.warn = (...line) => warned.push(line)
    refusing.set(rollout(refused), "EMFILE")
    starved = watchRun(refused)
    assert.equal(heldOf(rollout(refused)).watcher, null, "a watch that couldn't be made is none")
    await delay(150)
    const idle = await since(starved, async () => {
      for (let index = 0; index < 5; index++) await look()
    })
    assert.equal(idle, 0, "five looks at an unwatched file nobody wrote tell its run nothing")
    assert.equal(refusalsOf(rollout(refused)), 1, "a refused watch is logged once, not at each look")
    measured.push(`an unwatched file nobody wrote: ${idle} tells in 5 looks, the refusal logged ${refusalsOf(rollout(refused))} time`)
    await toldOf(starved, async () => {
      await appendFile(rollout(refused), message("Written while it couldn't be watched."))
      await look()
    }, "a write to an unwatched file, at the next look")
    await delay(150)
    const later = await since(starved, async () => {
      await look()
      await look()
    })
    assert.equal(later, 0, "and not at the looks after")
    // Rewritten in place at the same size: only its modification time says so.
    await toldOf(starved, async () => {
      const text = readFileSync(rollout(refused), "utf8")
      writeFileSync(rollout(refused), text.replace("Written while", "WRITTEN while"))
      await look()
    }, "a same-size rewrite of an unwatched file, at the next look")

    // A refused file gone, then back: told once it's back, and the streak it's in isn't logged again.
    const kept = readFileSync(rollout(refused))
    await unlink(rollout(refused))
    await look()
    await toldOf(starved, async () => {
      writeFileSync(rollout(refused), kept)
      await look()
    }, "a refused file gone and back, at the next look")
    assert.equal(refusalsOf(rollout(refused)), 1, "a refused file gone and back in one streak is logged once")

    // A file gone between the look and its watch isn't a refusal: nothing is logged, and the look once it's back tells.
    refusing.set(rollout(vanishing), "ENOENT")
    const vanished = watchRun(vanishing)
    runs.push(vanished)
    await delay(150)
    assert.equal(refusalsOf(rollout(vanishing)), 0, "a file gone as its watch was made is no refusal")
    refusing.set(rollout(vanishing), "EMFILE")
    await toldOf(vanished, () => look(), "a file gone as its watch was made, at the next look")
    assert.equal(refusalsOf(rollout(vanishing)), 1, "and its watch refused then is")

    // Two sessions kept in one file, as a shared store keeps them. The first run's watch is refused, the file is
    // written, and a second run's watch is refused too before the next look: the first run is told of that write,
    // which a second refusal must not take for its runs' last telling.
    const lateStore = join(home, ".codex", "late-store")
    const storeOf = { [rollout(first)]: rollout(store), [rollout(second)]: rollout(store), [rollout(third)]: lateStore, [rollout(fourth)]: lateStore }
    codex.entryPaths = (path) => (storeOf[path] ? [storeOf[path]] : entryPaths(path))
    refusing.set(rollout(store), "EMFILE")
    const before = watchRun(first)
    runs.push(before)
    await delay(150)
    const missed = await since(before, async () => {
      appendFileSync(rollout(store), message("The first run's last message."))
      const after = watchRun(second)
      await delay(150)
      for (let index = 0; index < 3; index++) await look()
      after.stop()
    })
    assert.ok(missed > 0, "a write before a second run's refused watch is told to the first")
    assert.equal(refusalsOf(rollout(store)), 1, "and the refusal that goes on isn't logged again")
    // A run joining a refused file nobody wrote since its runs were told tells nobody.
    const joinTells = await since(before, async () => {
      const joined = watchRun(second)
      await delay(150)
      joined.stop()
    })
    assert.equal(joinTells, 0, "a run joining an unwatched file nobody wrote tells nobody")
    // The second run's watch is made: the first run is told then, not at the next look.
    await toldOf(before, () => {
      appendFileSync(rollout(store), message("Written as the watch could be made."))
      refusing.delete(rollout(store))
      runs.push(watchRun(second))
    }, "a write before another run's watch of the file was made")
    assert.ok(heldOf(rollout(store)).watcher, "the second run's watch is made")
    // A refusal after a watch was made begins another streak, logged again.
    refusing.set(rollout(store), "EMFILE")
    const dying = heldOf(rollout(store)).watcher
    await toldOf(before, () => dying.emit("error", new Error("The watch failed.")), "a failed watch refused again")
    assert.equal(refusalsOf(rollout(store)), 2, "a second streak of refusals is logged once more")
    refusing.delete(rollout(store))

    // A store not there at a run's first watch, which then appears unheard: a run joining it watches it at once, and the
    // run already there is told, not left until the next look.
    const waiting = watchRun(third)
    runs.push(waiting)
    assert.equal(heldOf(lateStore).watcher, null, "a file not there isn't watched")
    writeFileSync(lateStore, "A store.\n")
    await toldOf(waiting, () => runs.push(watchRun(fourth)), "a store that appeared unheard, once another run joins it")
    assert.ok(heldOf(lateStore).watcher, "and it's watched at once")

    // A write the watch didn't hear before it failed is told, whether its watch is made again or refused.
    const unheard = watchRun(muted)
    runs.push(unheard)
    await delay(150)
    for (const refusal of [undefined, "EMFILE"]) {
      heldOf(rollout(muted)).watcher.removeAllListeners("change")
      appendFileSync(rollout(muted), message("A write the watch didn't hear."))
      await delay(150)
      if (refusal) refusing.set(rollout(muted), refusal)
      await toldOf(unheard, async () => {
        heldOf(rollout(muted)).watcher.emit("error", new Error("The watch failed."))
        for (let index = 0; index < 2; index++) await look()
      }, `a write before the watch failed, then ${refusal ? "refused" : "made again"}`)
    }

    // A write between the look's stat and the stat its refused watch takes is told at the next look.
    refusing.set(rollout(raced), "EMFILE")
    const racing = watchRun(raced)
    runs.push(racing)
    await delay(150)
    let armed = true
    fs.statSync = (path, ...rest) => {
      const info = realStat(path, ...rest)
      const caller = new Error().stack.split("\n").find((frame) => /checkWatched|rewatchFile/.test(frame)) ?? ""
      if (armed && path === rollout(raced) && caller.includes("checkWatched")) {
        armed = false
        appendFileSync(rollout(raced), message("Written as the look looked."))
      }
      return info
    }
    syncBuiltinESMExports()
    await look()
    assert.equal(armed, false, "the write was made between the look's stat and its watch's")
    fs.statSync = realStat
    syncBuiltinESMExports()
    await toldOf(racing, () => look(), "a write between the look's stat and its watch's, at the next look")
  } finally {
    fs.watch = realWatch
    fs.statSync = realStat
    console.warn = realWarn
    codex.entryPaths = entryPaths
    syncBuiltinESMExports()
  }
  await toldOf(starved, () => catalog.reconcileActive(), "the look that makes the watch")
  assert.ok(heldOf(rollout(refused)).watcher, "the active look makes it")
  await toldOf(starved, () => appendFile(rollout(refused), message("Written once it could be watched.")), "a write once the file could be watched")

  // Every watch made along the way is let go: a run's watch of a file it replaced, failed or lost leaks no handle.
  for (const run of [named, failing, starved, ...runs, ...others]) run.stop()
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
