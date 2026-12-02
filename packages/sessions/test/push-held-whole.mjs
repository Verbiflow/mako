// A push of a session the remote holds whole, nothing changed since, reads none of its units: a Cursor chat of 645,856
// units was read through (370 ms of CPU) to find nothing to send, at every catch-up of a link. Anything that could give
// a push something to send reads it again: a version added, a unit added, what the remote holds of it lowered or
// forgotten, whichever build wrote it, since the store itself counts them.
import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { RecordSync } from "../dist/record-sync.js"
import { MemoryRemote } from "./memory-remote.mjs"

const root = await mkdtemp(join(tmpdir(), "mako-push-held-whole-"))
try {
  const home = join(root, "files")
  await mkdir(join(home, "claude"), { recursive: true })
  const records = (...files) => ({ roots: [{ name: "copy", path: home }], files, databases: [] })
  const store = new RecordStore(join(root, "store"), new NativeStores(false))
  let exports = 0
  const exportSteps = store.exportSteps.bind(store)
  store.exportSteps = function* (...args) { exports += 1; return yield* exportSteps(...args) }
  const file = join(home, "claude", "s1.copy")
  const other = join(home, "claude", "s1.other")
  await writeFile(file, "one\n")
  await store.capture({ harness: "claude", nativeId: "s1", home, records: records(file) })
  const remote = new MemoryRemote("account/devices/d1/records")
  const sync = new RecordSync(store, remote, { soleWriter: true })
  const push = async () => {
    exports = 0
    const report = await sync.push("claude", "s1")
    return { versions: report.versions, exports }
  }

  assert.equal((await push()).versions, 1, "the first push sends it")
  assert.deepEqual(await push(), { versions: 0, exports: 0 }, "held whole, unchanged: nothing read")

  await writeFile(file, "one\ntwo\n")
  await store.capture({ harness: "claude", nativeId: "s1", home, records: records(file) })
  assert.equal((await push()).versions, 1, "a version added goes")
  assert.deepEqual(await push(), { versions: 0, exports: 0 })

  await writeFile(other, "another file\n")
  await store.capture({ harness: "claude", nativeId: "s1", home, records: records(file, other) })
  assert.equal((await push()).versions, 1, "a unit added goes")
  assert.deepEqual(await push(), { versions: 0, exports: 0 })

  // The remote is found holding less (its holdings read again, as a gap's answer does): the session is read again.
  await store.remoteHolds(remote.id, "claude", "s1", { holdings: {} })
  assert.ok((await push()).exports > 0, "what the remote holds was forgotten: read again")
  assert.deepEqual(await push(), { versions: 0, exports: 0 })

  // A write of another build, which knows nothing of the marks, still counts: the store's own triggers count it.
  const raw = new DatabaseSync(join(root, "store", "records.sqlite"))
  raw.exec("UPDATE remote_session_units SET head = head - 1")
  raw.close()
  assert.ok((await push()).exports > 0, "what the remote holds was lowered under the push: read again")

  // Another remote holds nothing of it: read for that one, whatever this one holds.
  const elsewhere = new RecordSync(store, new MemoryRemote("account/devices/d2/records"), { soleWriter: true })
  exports = 0
  assert.ok((await elsewhere.push("claude", "s1")).versions > 0)
  await store.close()
} finally {
  await rm(root, { recursive: true, force: true })
}
