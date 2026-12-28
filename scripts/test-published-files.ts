// Mako's one way to write a whole file (`base/published-files.ts`), in
// processes of its own on real files:
// - a writer killed with half its bytes staged leaves the file as it was, frees
//   the folder at once, and the next writer there deletes what it staged;
// - writers in several processes replacing one file never let a reader see
//   anything but a whole record, and leave nothing staged behind;
// - a file that must not exist yet is created once, and the second writer gets
//   EEXIST with the first's bytes kept;
// - a folder that's another program's gets no lock file, and nothing staged;
// - a synchronous writer waits for another process placing the same file, gives
//   up with FileLockBusyError once its wait runs out, and writes once it's free;
// - nothing is locked while bytes are staged: an asynchronous write stalled
//   mid-stream never makes a synchronous save of the same folder, or of the same
//   file, wait (a save allowed no wait at all still lands), fail, or lose its
//   write (the real Fin settings store);
// - an asynchronous write that does wait for a holder waits on timers: what is
//   scheduled meanwhile runs first, and the write ends after the holder lets go.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path, { join } from "node:path"
import { fileURLToPath } from "node:url"
import { FileLockBusyError, FileLocks, withFileLock, withFileLockBriefly, withFileLockSync } from "@mako/host/base/file-lock"
import { publishFile, publishFileSync, publisherFile } from "@mako/host/base/published-files"
import { FinDefaultsStore } from "@mako/host/harnesses/fin-defaults"
import { writeAutomationFile } from "@mako/host/workspaces/automation-file"
import { ranOut } from "./lib/ran-out.ts"

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const worker = join(repo, "scripts/lib/published-files-worker.ts")

function start(job: { mode: "publish" | "stall"; file: string; tag: string; count?: number }) {
  const child = spawn(process.execPath, ["--import", "tsx", worker], {
    cwd: repo,
    env: { ...process.env, NODE_OPTIONS: "", CASE: JSON.stringify({ count: 0, ...job }) },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let out = ""
  child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString() })
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })))
  return {
    done: () => exited,
    stalled: () => new Promise<void>((resolve) => {
      const look = () => { if (out.includes("stalled")) { child.stdout.off("data", look); resolve() } }
      child.stdout.on("data", look)
      look()
    }),
    async kill() {
      child.kill("SIGKILL")
      assert.deepEqual(await exited, { code: null, signal: "SIGKILL" })
    },
  }
}

const staged = (folder: string) => readdirSync(folder).filter((name) => /\.mako-\d+(-[0-9a-f]+)?\.tmp$/.test(name))

const root = mkdtempSync(join(tmpdir(), "mako-published-files-"))
try {
  {
    const folder = join(root, "killed")
    const file = join(folder, "state.json")
    await publishFile(file, JSON.stringify({ tag: "before" }), { mode: 0o600, dirMode: 0o700 })
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(statSync(folder).mode & 0o777, 0o700)
    const writer = start({ mode: "stall", file, tag: "killed" })
    await writer.stalled()
    assert.equal(staged(folder).length, 1, "the killed writer's bytes are staged beside the file")
    await writer.kill()
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { tag: "before" }, "a writer killed mid-write leaves the file as it was")
    const { waits } = await ranOut(() => publishFile(file, JSON.stringify({ tag: "after" }), { waitMs: 300 }))
    assert.deepEqual(waits, [], "the killed writer's lock went with it: taken at the first try, never waited for")
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { tag: "after" })
    assert.deepEqual(staged(folder), [], "the next writer deleted what the dead one staged")
  }

  {
    const folder = join(root, "contended")
    const file = join(folder, "state.json")
    await publishFile(file, JSON.stringify({ tag: "seed", index: -1 }))
    const writers = ["a", "b", "c"].map((tag) => start({ mode: "publish", file, tag, count: 40 }))
    let finished = false
    const all = Promise.all(writers.map((writer) => writer.done())).finally(() => { finished = true })
    let reads = 0
    const seen = new Set<string>()
    while (!finished) {
      // SAFETY: every writer publishes this record; a torn one fails to parse first.
      const record = JSON.parse(readFileSync(file, "utf8")) as { tag: string; index: number }
      seen.add(record.tag)
      reads++
      await new Promise((resolve) => setImmediate(resolve))
    }
    for (const ended of await all) assert.deepEqual(ended, { code: 0, signal: null })
    // SAFETY: as above, a whole record or a parse failure.
    const last = JSON.parse(readFileSync(file, "utf8")) as { index: number }
    assert.equal(last.index, 39, "the file holds one writer's last record, whole")
    assert.ok(reads > 0 && seen.size > 0)
    assert.deepEqual(staged(folder), [], "nothing staged is left behind")
    assert.deepEqual(readdirSync(folder).filter((name) => !publisherFile(name)), ["state.json"])
  }

  {
    const folder = join(root, "exclusive")
    const file = join(folder, "home.json")
    await publishFile(file, "first", { exclusive: true })
    await assert.rejects(publishFile(file, "second", { exclusive: true }), { code: "EEXIST" })
    assert.throws(() => publishFileSync(file, "third", { exclusive: true }), { code: "EEXIST" })
    assert.equal(readFileSync(file, "utf8"), "first")
    assert.deepEqual(staged(folder), [])
  }

  {
    const folder = join(root, "foreign")
    const file = join(folder, "auth.json")
    await publishFile(file, "{}", { foreignFolder: true })
    publishFileSync(file, "{\"a\":1}", { foreignFolder: true })
    assert.deepEqual(readdirSync(folder), ["auth.json"], "no lock file and nothing staged in another program's folder")
    assert.equal(readFileSync(file, "utf8"), "{\"a\":1}")
  }

  {
    const folder = join(root, "sync")
    const file = join(folder, "choices.json")
    publishFileSync(file, "one")
    assert.equal(readFileSync(file, "utf8"), "one")
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => { release = resolve })
    let holding: () => void = () => undefined
    const locked = new Promise<void>((resolve) => { holding = resolve })
    const holder = withFileLock(`${file}.mako-place-lock`, async () => { holding(); await held })
    await locked
    assert.throws(() => publishFileSync(file, "two", { waitMs: 100 }), FileLockBusyError, "the file's holder keeps a synchronous writer out")
    await assert.rejects(publishFile(file, "two", { waitMs: 100 }), FileLockBusyError)
    assert.equal(readFileSync(file, "utf8"), "one")
    publishFileSync(join(folder, "other.json"), "unrelated", { waitMs: 100 })
    assert.equal(readFileSync(join(folder, "other.json"), "utf8"), "unrelated", "a lock on one file doesn't hold up another in its folder")
    release()
    await holder
    publishFileSync(file, "two")
    assert.equal(readFileSync(file, "utf8"), "two")
  }

  // A lock file holds nothing, so one with bytes in it is damaged: it's emptied in place and locked, however it's taken,
  // and never while another holds it. A whole-file lock is another program's file, and keeps what's in it.
  {
    const locks = new FileLocks()
    const damaged = "not a database, though it's as long as one's header is".repeat(100)
    const take = {
      "waiting": (path: string) => withFileLock(path, async () => undefined, { waitMs: 100 }),
      "briefly": (path: string) => withFileLockBriefly(path, () => undefined, { waitMs: 100 }),
      "at once": async (path: string) => { withFileLockSync(path, () => undefined, { waitMs: 100 }) },
      "on its thread": (path: string) => locks.with(path, async () => undefined, { waitMs: 100 }),
    }
    try {
      for (const [how, lock] of Object.entries(take)) {
        const path = join(root, "damaged", `${how}.lock`)
        mkdirSync(join(root, "damaged"), { recursive: true })
        writeFileSync(path, damaged)
        const { ino } = statSync(path)
        await lock(path)
        assert.deepEqual([statSync(path).ino, readFileSync(path, "utf8")], [ino, ""], `the same file, empty, taken ${how}`)
        await withFileLock(path, async () => {
          writeFileSync(path, damaged)
          await assert.rejects(lock(path), FileLockBusyError, `held, taken ${how}`)
          assert.equal(readFileSync(path, "utf8"), damaged)
        })
        await lock(path)
      }
      // A repository can hold a file or a link at a lock's path. What a link leads to, and a file with another name, is
      // someone's own: neither is emptied, and the lock stays damaged.
      const own = join(root, "damaged", "own.txt")
      for (const [how, lock] of Object.entries(take)) {
        for (const [what, link] of [["symlink", symlinkSync], ["hard-link", linkSync]] as const) {
          const path = join(root, "damaged", `${how}.${what}`)
          writeFileSync(own, damaged)
          link(own, path)
          await assert.rejects(lock(path), /not a database/, `a ${what}, taken ${how}`)
          assert.equal(readFileSync(own, "utf8"), damaged, `what a ${what} leads to is kept, taken ${how}`)
        }
      }
      const project = join(root, "damaged", "project")
      mkdirSync(join(project, ".git"), { recursive: true })
      mkdirSync(join(project, ".mako"))
      writeFileSync(join(project, ".git", "config"), damaged)
      symlinkSync("../.git/config", join(project, ".mako", "automations.json.mako-place-lock"))
      await assert.rejects(writeAutomationFile(project, [], []), /not a database/)
      assert.equal(readFileSync(join(project, ".git", "config"), "utf8"), damaged, "a link a repository brought empties nothing when its automations change")
      const theirs = join(root, "damaged", "theirs")
      writeFileSync(theirs, damaged)
      await assert.rejects(withFileLock(theirs, async () => undefined, { waitMs: 100, wholeFileLock: true }), /not a database/)
      assert.equal(readFileSync(theirs, "utf8"), damaged)
    } finally {
      await locks.stop()
    }
  }

  // The same lock taken on a thread of its own (`FileLocks`): it keeps out a synchronous writer here and `withFileLock`,
  // waits out either as a holder, and lets go when its work ends, however it ends.
  {
    const locks = new FileLocks()
    const file = join(root, "threaded", "leases.json")
    const lock = `${file}.mako-place-lock`
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => { release = resolve })
    let holding: () => void = () => undefined
    const locked = new Promise<void>((resolve) => { holding = resolve })
    const holder = locks.with(lock, async () => { holding(); await held })
    await locked
    assert.throws(() => publishFileSync(file, "two", { waitMs: 100 }), FileLockBusyError, "a lock taken on its thread keeps a synchronous writer out")
    await assert.rejects(withFileLock(lock, async () => undefined, { waitMs: 100 }), FileLockBusyError, "and another connection here")
    release()
    await holder
    publishFileSync(file, "after")
    const other = withFileLock(lock, () => new Promise<void>((resolve) => setTimeout(resolve, 150)))
    const began = Date.now()
    await locks.with(lock, async () => undefined)
    assert.ok(Date.now() - began >= 100, "it waits out another holder")
    await other
    await assert.rejects(locks.with(lock, async () => { throw new Error("work failed") }), /work failed/)
    assert.doesNotThrow(() => withFileLockSync(lock, () => undefined, { waitMs: 0 }), "and lets go when its work throws")
    await locks.stop()
  }

  {
    // A write stalled mid-stream holds nothing: not its file's lock, and not its folder's.
    const folder = join(root, "stalled")
    const profiles = join(folder, "provider-profiles.json")
    const defaults = join(folder, "fin-defaults.json")
    const store = new FinDefaultsStore(defaults)
    store.use("cursor", { model: "one" })
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    let entered: () => void = () => undefined
    const streaming = new Promise<void>((resolve) => { entered = resolve })
    const writer = publishFile(profiles, (async function* () {
      yield Buffer.from("{")
      entered()
      await gate
      yield Buffer.from("}")
    })())
    try {
      await streaming
      // The same host's synchronous save, in the same folder, while the other is stalled. It is refused if it would
      // have to wait at all (`waitMs: 0` is no busy wait), so a save that lands never waited on anyone.
      publishFileSync(defaults, JSON.stringify({ version: 1, chosen: {}, used: { cursor: { model: "two" } }, policy: { rules: [] } }), { waitMs: 0 })
      assert.equal(JSON.parse(readFileSync(defaults, "utf8")).used.cursor.model, "two")
      // The real store's save takes the default wait; had it met a holder it would fail with FileLockBusyError.
      store.use("cursor", { model: "three" })
      assert.equal(store.reading().used.cursor?.model, "three")
      assert.equal(JSON.parse(readFileSync(defaults, "utf8")).used.cursor.model, "three", "the save reached the disk, not only the cache")
      // And the stalled write's own file is free to a synchronous writer too: nothing is locked until its rename.
      assert.doesNotThrow(() => withFileLockSync(`${profiles}.mako-place-lock`, () => undefined, { waitMs: 0 }), "a write still staging holds its file's lock")
      publishFileSync(profiles, "{\"sync\":true}", { waitMs: 0 })
      assert.equal(readFileSync(profiles, "utf8"), "{\"sync\":true}")
    } finally {
      release()
    }
    await writer
    assert.equal(readFileSync(profiles, "utf8"), "{}", "the stalled write placed whole once it finished")
    assert.deepEqual(readdirSync(folder).filter((name) => !publisherFile(name)).sort(), ["fin-defaults.json", "provider-profiles.json"])
    assert.deepEqual(staged(folder), [])
  }

  {
    // An asynchronous write that has to wait for a holder waits on a timer, not on the thread: what is scheduled
    // meanwhile runs first, and the write finishes only once the holder lets go.
    const folder = join(root, "waiting")
    const file = join(folder, "state.json")
    await publishFile(file, "seed")
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => { release = resolve })
    let holding: () => void = () => undefined
    const locked = new Promise<void>((resolve) => { holding = resolve })
    const holder = withFileLock(`${file}.mako-place-lock`, async () => { holding(); await held })
    await locked
    const order: string[] = []
    const writing = publishFile(file, "after", { waitMs: 30_000 }).then(() => { order.push("written") })
    for (let round = 0; round < 5; round++) {
      await new Promise<void>((resolve) => setTimeout(() => { order.push("timer"); resolve() }, 0))
    }
    assert.deepEqual(order, ["timer", "timer", "timer", "timer", "timer"], "the write waits for its holder without holding up the event loop, and doesn't finish before it")
    assert.equal(readFileSync(file, "utf8"), "seed")
    release()
    await holder
    await writing
    assert.deepEqual(order.at(-1), "written")
    assert.equal(readFileSync(file, "utf8"), "after")
  }

  {
    const folder = join(root, "leftover")
    const file = join(folder, "state.json")
    await publishFile(file, "kept")
    // A pid that ran and ended is a writer that is gone; this process and its parent are writers that aren't.
    const gone = spawnSync(process.execPath, ["-e", ""]).pid
    writeFileSync(join(folder, `other.json.mako-${gone}-0badf00d.tmp`), "half")
    writeFileSync(join(folder, `live.json.mako-${process.pid}-0badf00d.tmp`), "being written here")
    writeFileSync(join(folder, `live.json.mako-${process.ppid}-0badf00d.tmp`), "being written elsewhere")
    writeFileSync(join(folder, "notes.tmp"), "someone else's")
    publishFileSync(file, "new")
    assert.ok(!existsSync(join(folder, `other.json.mako-${gone}-0badf00d.tmp`)), "a dead writer's staged file goes at the next write, whatever file it was for")
    assert.ok(existsSync(join(folder, `live.json.mako-${process.pid}-0badf00d.tmp`)), "this process's staged file stays")
    assert.ok(existsSync(join(folder, `live.json.mako-${process.ppid}-0badf00d.tmp`)), "a live writer's staged file stays")
    assert.ok(existsSync(join(folder, "notes.tmp")), "files the publisher didn't stage stay")
    assert.equal(publisherFile(`live.json.mako-${process.ppid}-0badf00d.tmp`), true, "a staged file is the publisher's, whoever's folder it is in")
    assert.equal(publisherFile("state.json.mako-place-lock"), true)
    assert.equal(publisherFile("state.json.mako-place-lock-journal"), true)
    assert.equal(publisherFile("state.json"), false)
  }

  console.log("published files: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
