// A capture awaiting its commit isn't read as captured: a push exports only what's committed, so reading it marked the
// Session pushed through it with its last turn's versions never sent, and the account short while the Mac said synced.
import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { ScopedUploads } from "../dist/scoped-uploads.js"
import { MemoryRemote } from "./memory-remote.mjs"

const root = await mkdtemp(join(tmpdir(), "mako-heads-uncommitted-"))
try {
  const home = join(root, "home")
  const file = join(home, "sessions", "s1.jsonl")
  await mkdir(join(home, "sessions"), { recursive: true })
  await writeFile(file, `${JSON.stringify({ n: 0, text: "first ".repeat(400) })}\n`)
  const records = { roots: [{ name: "synthetic", path: home }], files: [file], databases: [] }
  let hold = null
  const store = new RecordStore(join(root, "store"), new NativeStores(false), {
    // "stamped": the capture's row is inserted, its transaction not yet committed (in production: awaiting packs.sync()).
    step: (step) => {
      if (step !== "stamped" || !hold) return
      const reached = hold
      hold = null
      return new Promise((resolve) => reached(resolve))
    },
  })
  const capture = () => store.capture({ harness: "synthetic", nativeId: "s1", home, records })
  await capture()
  const first = store.captureHeads()
  assert.ok(first.through > 0)
  assert.equal(first.heads.get("synthetic\ns1"), first.through)
  const remote = new MemoryRemote("account/devices/d1/originals")
  const uploads = new ScopedUploads(store, remote, () => {})
  uploads.scope({ sessions: [{ harness: "synthetic", nativeId: "s1", path: file, thread: "t-1", busy: true, tier: "now" }], paused: false })
  await uploads.settled()
  assert.equal(uploads.inCloud("synthetic", "s1"), true)

  // The turn's last capture; the 5 s look timer fires while it awaits its commit.
  await appendFile(file, `${JSON.stringify({ n: 1, text: "the end of the turn ".repeat(50) })}\n`)
  const atStep = new Promise((resolve) => { hold = resolve })
  const capturing = capture()
  const release = await atStep
  assert.deepEqual(store.captureHeads(), first)
  uploads.look() // captureHeads reads the writer connection: sees the uncommitted capture row
  await new Promise((resolve) => setTimeout(resolve, 50)) // the push exports via committedRead: nothing new
  release()
  await capturing
  await uploads.settled()
  uploads.look()
  await uploads.settled()

  const [key] = store.units("synthetic", "s1").map((unit) => unit.key)
  const held = remote.units.get(`synthetic\ns1\n${key}`)?.length ?? 0
  const local = store.versions("synthetic", key).length
  console.log({ inCloud: uploads.inCloud("synthetic", "s1"), accountVersions: held, storeVersions: local })
  assert.ok(!uploads.inCloud("synthetic", "s1") || held === local, "in the cloud only once the account holds every version")
  uploads.stop()
  // A pulled Session has a layout but no capture. An unfinished one has neither.
  const disk = new DatabaseSync(join(root, "store", "records.sqlite"))
  try {
    disk.exec(`INSERT INTO sessions (harness, native_id, layout)
      SELECT harness, 'pulled', layout FROM sessions WHERE native_id = 's1';
      INSERT INTO sessions (harness, native_id) VALUES ('synthetic', 'unfinished')`)
  } finally {
    disk.close()
  }
  const latest = store.captureHeads()
  assert.ok(latest.through > first.through)
  assert.deepEqual([...latest.heads], [["synthetic\ns1", latest.through], ["synthetic\npulled", 0]])
  await store.indexCaptures()
  assert.deepEqual(store.captureHeads(), latest)
  assert.deepEqual([...store.captureHeads(first.through).heads], [["synthetic\ns1", latest.through]])
  assert.equal(store.captureHeads(latest.through).heads.size, 0)
  await store.close()
} finally {
  await rm(root, { recursive: true, force: true })
}
