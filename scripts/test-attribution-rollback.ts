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
    await heard(first)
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
