import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { FakeClock, FakeEventSource } from "@mako/protocol/attribution-conformance"
import { nodeFileSystem } from "@mako/host/attribution/ports"
import { LaptopTracker } from "@mako/host/attribution/tracker"
import { stampFile } from "./lib/file-stamp.ts"

for (const table of ["entries", "files"]) test(`an abort on ${table} leaves the journal ready for the next write`, async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "journal-rollback-")))
  const first = join(home, "first")
  const other = join(home, "other")
  mkdirSync(first)
  mkdirSync(other)
  const clock = new FakeClock(Date.now())
  const events = new FakeEventSource()
  const open = () => LaptopTracker.open({ fs: nodeFileSystem(), clock, events, storage: join(home, "journal"), device: "test" })
  let tracker = await open()
  const write = (folder: string, name: string) => {
    const path = join(folder, name)
    writeFileSync(path, name)
    stampFile(path, clock.now() - 5000)
    events.changed(path)
  }
  const heard = (folder: string) => tracker.settled({ rescans: false, checkouts: [folder] })
  try {
    await tracker.track({ id: "a", path: first, kind: "workspace" })
    await tracker.track({ id: "b", path: other, kind: "workspace" })
    const db = tracker.store["db"]
    db.exec(`CREATE TEMP TRIGGER refuse BEFORE INSERT ON ${table} WHEN NEW.path = 'later' BEGIN SELECT RAISE(ABORT, 'refused'); END`)
    write(first, "later")
    assert.equal(await heard(first), false)
    await assert.rejects(tracker.settled(), /incomplete/)
    db.exec("DROP TRIGGER refuse")
    assert.equal(tracker.store.lastSeq(), 0)
    assert.equal(tracker.rootStates().get("a")!.stats.has("later"), false)
    assert.equal(tracker.rootStates().get("a")!.files.has("later"), false)
    assert.equal(tracker.authorOf(1), null)
    write(other, "unrelated")
    assert.equal(await heard(other), true)
    assert.equal(tracker.store.entry(1)?.path, "unrelated")
    events.changed(join(first, "later"))
    await tracker.settled()
    assert.equal(tracker.store.entry(2)?.path, "later")
    write(first, "next")
    await tracker.settled()
    await tracker.close()
    tracker = await open()
    await tracker.settled()
    assert.equal(tracker.store.lastSeq(), 3)
    assert.equal(tracker.store.entry(3)?.path, "next")
    assert.deepEqual(tracker.authorOf(3), tracker.store.entry(3)?.author)
  } finally {
    await tracker.close()
    rmSync(home, { recursive: true, force: true })
  }
})

for (const fault of ["second entry", "commit", "acknowledgement"]) test(`a failure at the ${fault} publishes exactly the committed slice`, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "journal-slice-")))
  const folder = join(home, "files")
  mkdirSync(folder)
  const events = new FakeEventSource()
  const tracker = await LaptopTracker.open({ fs: nodeFileSystem(), clock: new FakeClock(Date.now()), events, storage: join(home, "journal"), device: "test" })
  try {
    await tracker.track({ id: "root", path: folder, kind: "workspace" })
    const db = tracker.store["db"]
    const exec = db.exec.bind(db)
    // Both observations must be in one slice even on a loaded runner.
    t.mock.method(performance, "now", () => 0)
    if (fault === "second entry") {
      exec("CREATE TEMP TRIGGER refuse BEFORE INSERT ON files WHEN (SELECT count(*) FROM entries) = 2 BEGIN SELECT RAISE(ABORT, 'second'); END")
    } else {
      t.mock.method(db, "exec", (sql: string) => {
        if (sql !== "COMMIT") return exec(sql)
        if (fault === "acknowledgement") exec(sql)
        throw new Error(fault)
      })
    }
    for (const name of ["one", "two"]) {
      const path = join(folder, name)
      writeFileSync(path, name)
      events.changed(path)
    }
    const complete = await tracker.settled({ rescans: false })
    t.mock.restoreAll()
    exec("DROP TRIGGER IF EXISTS refuse")
    const committed = fault === "acknowledgement"
    assert.equal(complete, committed)
    assert.equal(tracker.store.lastSeq(), committed ? 2 : 0)
    assert.equal(tracker.rootStates().get("root")!.files.size, committed ? 2 : 0)
    if (!committed) writeFileSync(join(folder, "one"), "latest")
    await tracker.settled()
    assert.equal(tracker.store.lastSeq(), 2)
    const ref = tracker.rootStates().get("root")!.files.get("one")!.current!
    assert.equal(Buffer.from(tracker.store.blob(ref)!).toString(), committed ? "one" : "latest")
  } finally {
    t.mock.restoreAll()
    await tracker.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test("a failed settlement keeps every pending author until the next sweep", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "journal-sweep-")))
  const folder = join(home, "files")
  mkdirSync(folder)
  const events = new FakeEventSource()
  const clock = new FakeClock(Date.now())
  const tracker = await LaptopTracker.open({ fs: nodeFileSystem(), clock, events, storage: join(home, "journal"), device: "test" })
  try {
    await tracker.track({ id: "root", path: folder, kind: "workspace" })
    for (const name of ["one", "two"]) {
      const path = join(folder, name)
      writeFileSync(path, name)
      events.changed(path)
    }
    await tracker.settled()
    const db = tracker.store["db"]
    db.exec("CREATE TEMP TRIGGER refuse BEFORE UPDATE ON entries WHEN NEW.seq = 2 BEGIN SELECT RAISE(ABORT, 'second'); END")
    clock.advance(60_000)
    assert.throws(() => tracker.sweep(), /second/)
    db.exec("DROP TRIGGER refuse")
    assert.equal(tracker.store.unsettled().length, 2)
    tracker.sweep()
    assert.equal(tracker.store.unsettled().length, 0)
  } finally {
    await tracker.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test("a failed baseline is discarded before tracking the folder again", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "journal-start-")))
  const folder = join(home, "files")
  mkdirSync(folder)
  writeFileSync(join(folder, "before"), "base")
  const tracker = await LaptopTracker.open({ fs: nodeFileSystem(), clock: new FakeClock(Date.now()), events: new FakeEventSource(), storage: join(home, "journal"), device: "test" })
  try {
    const db = tracker.store["db"]
    db.exec("CREATE TEMP TRIGGER refuse BEFORE INSERT ON roots BEGIN SELECT RAISE(ABORT, 'baseline'); END")
    const track = () => tracker.track({ id: "root", path: folder, kind: "workspace" })
    await assert.rejects(track(), /baseline/)
    assert.equal(tracker.rootStates().size, 0)
    db.exec("DROP TRIGGER refuse")
    await track()
    assert.equal(tracker.rootStates().get("root")!.stats.has("before"), true)
  } finally {
    await tracker.close()
    rmSync(home, { recursive: true, force: true })
  }
})
