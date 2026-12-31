// CI starts this with Node directly, past the .npmrc that loads the guard into what npm starts: it seals itself first.
import "../../../scripts/lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import fs from "node:fs"
import { EventEmitter, once as nextEvent } from "node:events"
import files, { mkdir, mkdtemp, open, readdir, rm, utimes, writeFile } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { basename, join, sep, win32 } from "node:path"
import { mock } from "node:test"
import { SessionCatalog } from "../dist/catalog.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { sessionPathBelow } from "../dist/linked-paths.js"
import { RootPlaces } from "../dist/record-roots.js"
import { ClaudeProvider } from "../dist/providers/claude.js"
import { claudeChildPath } from "../dist/providers/claude-children.js"
import { CodexRollouts } from "../dist/providers/codex-rollouts.js"
import { CursorChildren } from "../dist/providers/cursor-children.js"
import { GrokProvider } from "../dist/providers/grok.js"
import { ReadingCopies } from "../dist/reading-copies.js"
import { RecordStore } from "../dist/record-store.js"
import { RecordSync } from "../dist/record-sync.js"
import { ViewCache } from "../dist/view-cache.js"
import { MemoryRemote } from "./memory-remote.mjs"

// Exercise the native SQLite mapping and file reads on each filesystem this suite runs on.
await import("./pending-commit.mjs")

const root = await mkdtemp(join(tmpdir(), "mako-session-files-"))
const home = join(root, "home")
const path = join(home, "session.jsonl")
const ref = { harness: "claude", nativeId: "s1", path, title: "Synthetic" }
const first = { type: "user", id: "one", text: "First" }
const second = { type: "text", id: "two", text: "Second" }
const stamp = (n) => ({ bytes: n, mtimeMs: n })
const build = () => "translator"
const folder = join(root, "views")
const writer = new ViewCache(folder, build)
const reader = new ViewCache(folder, build)
try {
  await mkdir(home)
  await checkSessionPaths(home)
  for (const size of [16384, 16]) await checkWatchedFile(join(root, "watched.jsonl"), size)
  await writeFile(path, JSON.stringify(first) + "\n")
  const store = new RecordStore(join(root, "store"), new NativeStores(false))
  try {
    const records = { roots: [{ name: "synthetic", path: home }], files: [path], databases: [] }
    await store.capture({ ...ref, home, records })
    const remote = new MemoryRemote("originals")
    const sync = new RecordSync(store, remote)
    const log = await open(join(root, "store", "records.sqlite-wal"), "r")
    await log.close()
    const denied = Object.assign(new Error("flush denied"), { code: "EPERM", syscall: "fsync" })
    const flush = mock.method(Object.getPrototypeOf(log), "sync", async () => { throw denied })
    try {
      await assert.rejects(sync.push(ref.harness, ref.nativeId), (error) => error === denied)
      assert.equal(flush.mock.callCount(), 1)
      assert.equal(remote.chunks.size, 0)
      assert.deepEqual(remote.pushed, [])
    } finally {
      flush.mock.restore()
    }
    assert.equal((await sync.push(ref.harness, ref.nativeId)).versions, 1)
    assert.deepEqual(remote.pushed, [ref.nativeId])
  } finally {
    await store.close()
  }

  const resume = { byte: 1, entry: 1, seal: { identity: "file", from: 0, to: 1, sha256: "hash" } }
  await writer.write(path, stamp(1), { ref, entries: [first], resume }, 50)
  const local = await writer.view(path, stamp(1))
  const elsewhere = await reader.view(path, stamp(1))
  const [initial] = await writer.list()
  // An old view can still be open when the cache sweeps temporary files.
  await utimes(initial.file, 1, 1)
  const grown = await writer.continued(path, stamp(2), async (from, after) => {
    assert.deepEqual(from, resume)
    assert.equal(after, first.id)
    return { ref, entries: [second] }
  })
  assert.deepEqual(grown.entries(), [first, second])
  assert.deepEqual((await reader.view(path, stamp(2))).entries(), [first, second])
  await writer.write(path, stamp(3), { ref, entries: [second] }, 50)
  assert.deepEqual((await reader.view(path, stamp(3))).entries(), [second])
  assert.equal(await writer.view(path, stamp(2)), null)
  assert.deepEqual(local.entries(), [first])
  assert.deepEqual(elsewhere.entries(), [first])
  assert.deepEqual(grown.entries(), [first, second])

  const remote = new MemoryRemote("copies")
  const copies = new ReadingCopies(join(root, "copies"), {
    view: async () => ({ ref, view: await reader.view(path, stamp(3)) }),
    stamp: () => "3",
    translator: build,
  }, () => {}, { remote: () => remote, now: () => 1_000_000 })
  try {
    copies.scope({ sessions: [{ ...ref, thread: "t", busy: true, tier: "now" }], paused: false })
    copies.link({ id: "device", base: "https://example.com", authorization: "" })
    await copies.settled()
    assert.deepEqual(remote.pushed, [ref.nativeId])
    assert.equal(copies.readable(ref), true)
  } finally {
    copies.stop()
  }
  writer.close()
  reader.close()
  assert.deepEqual(await readdir(folder), [basename(initial.file)])

  // Simulate a Windows volume without hard links on every runner. The decoder and the catalog can be separate
  // processes, so an in-memory view in the writer alone would leave the reader with nothing.
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  Object.defineProperty(process, "platform", { value: "win32" })
  const unsupported = mock.method(files, "link", async () => { throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" }) })
  // Nothing holds a view's file open there, so the file put in its place can take the number it was known by: a FAT
  // volume's file IDs are a place in the folder, and an ext4 runner hands a freed inode out again.
  const realStat = files.stat
  const sameNumber = mock.method(files, "stat", async (file, options) => {
    const info = await realStat(file, options)
    return String(file).startsWith(folder + sep) && options?.bigint ? Object.assign(info, { ino: 7n }) : info
  })
  syncBuiltinESMExports()
  try {
    const [before, same] = await Promise.all([reader.view(path, stamp(3)), reader.view(path, stamp(3))])
    assert.equal(before, same)
    await writer.write(path, stamp(4), { ref, entries: [first], resume }, 50)
    assert.deepEqual((await reader.view(path, stamp(4)))?.entries(), [first], "a replaced view read again under the number its file had")
    await writer.continued(path, stamp(5), async () => ({ ref, entries: [second] }))
    assert.deepEqual((await reader.view(path, stamp(5)))?.entries(), [first, second])
    sameNumber.mock.restore()
    syncBuiltinESMExports()
    assert.deepEqual(before.entries(), [second])
    assert.ok(unsupported.mock.callCount() > 0)

    const busy = Object.assign(new Error("still in use"), { code: "EBUSY" })
    const failed = new Error("publication failed")
    const remove = mock.method(fs, "rmSync", () => { throw busy })
    // Let the private copy used to check the current format finish. Refusing its cleanup would send
    // the writer to memory before it ever tried to publish the replacement.
    const removeFile = files.rm
    const sweep = mock.method(files, "rm", async (file, options) => {
      if (!file.endsWith(".tmp")) return removeFile(file, options)
      throw busy
    })
    const publish = mock.method(files, "rename", async () => { throw failed })
    syncBuiltinESMExports()
    await assert.rejects(writer.write(path, stamp(6), { ref, entries: [] }, 50), (error) => error === failed)
    assert.ok(publish.mock.callCount() > 0)
    assert.ok(sweep.mock.calls.some(({ arguments: [file] }) => file.endsWith(".tmp")))
    assert.deepEqual((await reader.view(path, stamp(5))).entries(), [first, second])
    const close = DatabaseSync.prototype.close
    const refused = mock.method(DatabaseSync.prototype, "close", function () {
      close.call(this)
      throw busy
    })
    reader.close()
    writer.close()
    assert.ok(refused.mock.callCount() >= 3, "one close error does not interrupt the rest")
    assert.ok(remove.mock.callCount() >= 3, "cleanup still runs after a close failure")
    for (const name of await readdir(folder)) {
      if (name.endsWith(".tmp")) await utimes(join(folder, name), 1, 1)
    }
    assert.equal((await reader.stats()).views, 1, "locked leftovers do not break the sweep")
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
    Object.defineProperty(process, "platform", platform)
  }
  assert.equal((await reader.stats()).views, 1)
  assert.deepEqual(await readdir(folder), [basename(initial.file)], "a later sweep removes the leftovers")

  // Where the view's own file can be linked as the part its continuation names, the link is that very file: its meta
  // isn't read back to check it (`keepAsPart`).
  {
    const views = join(root, "views-linked")
    const publisher = new ViewCache(views, build)
    const prepare = DatabaseSync.prototype.prepare
    let readBack = 0
    try {
      // Entries that outweigh the continuation's, so it keeps them as a part.
      const earlier = Array.from({ length: 200 }, (_, at) => ({ type: "user", id: `earlier-${at}`, text: `${at} `.padEnd(800, "x") }))
      await publisher.write(path, stamp(1), { ref, entries: earlier, resume: { ...resume, entry: earlier.length } }, 50)
      const counted = mock.method(DatabaseSync.prototype, "prepare", function (sql, ...rest) {
        if (String(sql).includes("FROM meta") && String(this.location() ?? "").endsWith(".part.db")) readBack++
        return prepare.call(this, sql, ...rest)
      })
      try {
        const grown = await publisher.continued(path, stamp(2), async () => ({ ref, entries: [second] }))
        assert.deepEqual(grown?.entries(), [...earlier, second])
        assert.equal(grown?.meta.parts?.length, 1, "the view it continued is kept as its part")
        assert.ok(counted.mock.callCount() > 0, "the reads went through the counted prepare")
      } finally {
        counted.mock.restore()
      }
    } finally {
      publisher.close()
    }
    assert.equal(readBack, 0, "a part linked from the view's own file isn't read back")
  }

  // What a file's number can be, simulated by what stat says of the views' files. On Windows a reader holds a snapshot,
  // not the file: a FAT volume gives the file renamed into a view's place the same number and, tunnelled, the same
  // creation time, and a volume with no creation times says 0. Where libuv reads the change time as the creation time,
  // each read's touch changes it. Each case reads the view it asks for, and a view read twice is the one held open.
  const cases = [
    { name: "a FAT volume's number and tunnelled creation time", windows: true, stat: (info) => Object.assign(info, { ino: 7n, birthtimeNs: 1n }) },
    { name: "a volume with no creation times", windows: true, stat: (info) => Object.assign(info, { ino: 7n, birthtimeNs: 0n }) },
    { name: "the change time read as the creation time", windows: false, stat: (info) => Object.assign(info, { birthtimeNs: info.ctimeNs }) },
    { name: "the change time read as the creation time, on Windows", windows: true, stat: (info) => Object.assign(info, { birthtimeNs: info.ctimeNs }) },
  ]
  for (const [index, simulated] of cases.entries()) {
    const views = join(root, `views-${index}`)
    const native = Object.getOwnPropertyDescriptor(process, "platform")
    const statOf = files.stat
    const said = mock.method(files, "stat", async (file, options) => {
      const info = await statOf(file, options)
      return String(file).startsWith(views + sep) && options?.bigint ? simulated.stat(info) : info
    })
    if (simulated.windows) {
      Object.defineProperty(process, "platform", { value: "win32" })
      mock.method(files, "link", async () => { throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" }) })
    }
    syncBuiltinESMExports()
    const publisher = new ViewCache(views, build)
    const viewer = new ViewCache(views, build)
    try {
      await publisher.write(path, stamp(1), { ref, entries: [first], resume }, 50)
      const once = await viewer.view(path, stamp(1))
      assert.deepEqual(once?.entries(), [first], simulated.name)
      assert.equal(await viewer.view(path, stamp(1)), once, `${simulated.name}: a view read twice is the one held open`)
      assert.equal(await viewer.view(path, stamp(9)), null, `${simulated.name}: a stamp no view was made from has none`)
      assert.equal(await viewer.view(path, stamp(1)), once, `${simulated.name}: and a check of the file that finds it unchanged keeps the one held`)
      await publisher.write(path, stamp(2), { ref, entries: [second], resume }, 50)
      assert.deepEqual((await viewer.view(path, stamp(2)))?.entries(), [second], `${simulated.name}: the view that replaced it`)
      await publisher.continued(path, stamp(3), async () => ({ ref, entries: [first] }))
      assert.deepEqual((await viewer.view(path, stamp(3)))?.entries(), [second, first], `${simulated.name}: and the one continued from that`)
      assert.equal(await viewer.view(path, stamp(1)), null, `${simulated.name}: the first is no longer the view of its session`)
      assert.deepEqual(once.entries(), [first], `${simulated.name}: and whoever holds it still reads it`)
      assert.ok(said.mock.callCount() > 0, `${simulated.name}: stat said it`)
    } finally {
      publisher.close()
      viewer.close()
      mock.restoreAll()
      syncBuiltinESMExports()
      Object.defineProperty(process, "platform", native)
    }
  }
  console.log("PASS: a view read under a file number that a replaced file had, or a creation time that tunnels, is 0 or changes, is the one asked for, and held open")
  console.log("PASS: copies stand in for unavailable hard links and cleanup failures preserve the published view and original error")
  console.log("PASS: originals and reading copies push after a real flush, failed flushes block sends, and open views survive continuation and replacement")
} finally {
  writer.close()
  reader.close()
  await rm(root, { recursive: true, force: true })
}

// No root watcher or discovery sweep can rescue a missed file event here. The writer stays open
// across notifications, including after an atomic replacement puts a different file under the same name.
async function checkWatchedFile(file, size) {
  const original = "first".padEnd(size, "x") + "\n"
  const replacement = "other".padEnd(size, "y") + "\n"
  await writeFile(file, original)
  const catalog = new SessionCatalog([])
  const events = new EventEmitter()
  const stop = catalog.watchWrites(file, () => events.emit("written", fs.readFileSync(file, "utf8")))
  const expectWrite = async (step, expected, write) => {
    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(), 5000)
    try {
      const heard = nextEvent(events, "written", { signal: controller.signal })
      const [[contents]] = await Promise.all([heard, write()])
      assert.ok(contents === expected, step + " saw unexpected contents")
    } catch (error) {
      const info = fs.statSync(file)
      const fd = fs.openSync(file, "r")
      try {
        console.error({ step, size, expected: expected.length, pathBytes: info.size, handleBytes: fs.fstatSync(fd).size })
      } finally {
        fs.closeSync(fd)
      }
      throw error
    } finally {
      clearTimeout(deadline)
    }
  }
  const appendWhileOpen = async (stage, prefix) => {
    const handle = await open(file, "a")
    try {
      await expectWrite(stage + " first append", prefix + "one\n", () => handle.write("one\n"))
      await expectWrite(stage + " second append", prefix + "one\ntwo\n", () => handle.write("two\n"))
    } finally {
      await handle.close()
    }
  }
  try {
    const other = catalog.watchWrites(file, () => {})
    assert.equal(catalog.metrics.observations, process.platform === "win32" ? 1 : 0, "one Windows check per file")
    other()
    await appendWhileOpen("original", original)
    await writeFile(file + ".next", replacement)
    await expectWrite("replace", replacement, () => files.rename(file + ".next", file))
    await appendWhileOpen("replacement", replacement)
    console.log("PASS: a Session watch reported two writes before close, replacement and two more before close on", process.platform, { size })
  } finally {
    stop()
    assert.equal(catalog.metrics.observations, 0, "the last run releases the file check")
    await catalog.stop()
  }
}

async function checkSessionPaths(home) {
  const root = win32.join("C:\\", "Users", "someone", "projects")
  assert.equal(sessionPathBelow(root, win32.join(root, "repo", "main.jsonl"), win32.sep), "repo/main.jsonl")
  assert.equal(sessionPathBelow(root, root + "/repo\\main.jsonl", win32.sep), "repo/main.jsonl")
  assert.equal(sessionPathBelow(root, root + "-copy\\main.jsonl", win32.sep), undefined)
  assert.equal(sessionPathBelow(root, root + "\\repo/../main.jsonl", win32.sep), undefined)
  assert.equal(sessionPathBelow(root, root, win32.sep), undefined)
  for (const origin of [win32.dirname(root), "/home/someone"]) {
    const from = origin.startsWith("/") ? origin + "/.config/sessions" : win32.join(origin, ".config", "sessions")
    const places = new RootPlaces({ home: origin, roots: new Map([["example", from]]) }, { home })
    const expected = join(home, ".config", "sessions", "repo", "main.jsonl")
    assert.equal(places.place("example:repo/main.jsonl"), expected)
    assert.equal(places.moved("C:\\Users\\someone\\.config\\sessions\\repo\\main.jsonl"), expected)
    assert.equal(places.moved("/home/someone/.config/sessions/repo/main.jsonl"), expected)
    assert.equal(places.moved(from + "/../other"), from + "/../other")
    assert.equal(places.moved(from + "-copy"), from + "-copy")
  }
  const claude = new ClaudeProvider(home)
  const projects = join(home, ".claude", "projects")
  const parent = join(projects, "repo", "main.jsonl")
  const agents = join(projects, "repo", "main", "subagents")
  const child = join(agents, "agent-one.jsonl")
  await mkdir(agents, { recursive: true })
  await writeFile(parent, "{}\n")
  await writeFile(child, "{}\n")
  assert.deepEqual(claudeChildPath(child, [projects]), { parentPath: parent, sessionId: "main", agentId: "one" })
  assert.deepEqual((await claude.records(parent))?.children, [child])
  const sibling = join(home, ".claude", "projects-copy")
  await mkdir(sibling)
  const other = join(sibling, "main.jsonl")
  await writeFile(other, "{}\n")
  for (const outside of [other, [projects, "..", "projects-copy", "main.jsonl"].join(sep)]) {
    assert.equal(await claude.records(outside), null)
    assert.equal(await claude.remove(outside), false)
  }
  assert.ok(fs.existsSync(other))
  const link = join(projects, "linked")
  await files.symlink(sibling, link, "junction")
  assert.equal(await claude.records(join(link, "main.jsonl")), null)
  assert.equal(await claude.remove(join(link, "main.jsonl")), false)
  assert.ok(fs.existsSync(other))
  assert.equal(await claude.remove(parent), true)
  assert.ok(!fs.existsSync(child) && !fs.existsSync(parent))

  const rollouts = new CodexRollouts([projects])
  assert.equal(rollouts.holds(parent + ".zst"), true)
  assert.equal(rollouts.holds(other), false)
  const cursor = new CursorChildren(new NativeStores(false), { projects })
  assert.deepEqual(cursor.transcriptChild(join(projects, "repo", "agent-transcripts", "main", "subagents", "one.jsonl")),
    { parentId: "main", agentId: "one" })
  const grok = new GrokProvider(home)
  const session = join(grok.roots()[0], "repo", "main")
  await mkdir(session, { recursive: true })
  await writeFile(join(session, "updates.jsonl"), "{}\n")
  assert.equal(grok.watchTarget(join(session, "summary.json")), join(session, "updates.jsonl"))
}
