// What a push asks and reads, and no more: a push the remote answers with what it lacks sends those and the bundle
// without asking again, and a part too large to carry its chunks is sized from the store's index, never read first.
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { recordChunks } from "@mako/protocol/records"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { RecordSync } from "../dist/record-sync.js"
import { MemoryRemote } from "./memory-remote.mjs"

/** As the gateway answers a push carrying its chunks: what it names that it holds nowhere, it lacks. */
class LackingRemote extends MemoryRemote {
  calls = { missing: 0, pushWith: 0, push: 0, put: 0 }
  async missing(hashes) { this.calls.missing += 1; return super.missing(hashes) }
  async putChunks(pack) { this.calls.put += 1; return super.putChunks(pack) }
  async push(bundle) { this.calls.push += 1; return super.push(bundle) }
  async pushWith(bundle, pack) {
    this.calls.pushWith += 1
    const carried = new Set(pack.map((chunk) => chunk.hash))
    const missing = recordChunks(bundle.units.flatMap((unit) => unit.versions)).filter((hash) => !carried.has(hash) && !this.chunks.has(hash))
    if (missing.length) {
      await super.putChunks(pack)
      return { missing }
    }
    return super.pushWith(bundle, pack)
  }
}

const root = await mkdtemp(join(tmpdir(), "mako-push-asks-once-"))
try {
  const home = join(root, "files")
  await mkdir(join(home, "claude"), { recursive: true })
  const records = (file) => ({ roots: [{ name: "copy", path: home }], files: [file], databases: [] })
  const store = new RecordStore(join(root, "store"), new NativeStores(false))
  let read = 0
  const readChunk = store.readChunk.bind(store)
  store.readChunk = async (hash) => { const chunk = await readChunk(hash); read += chunk?.body.length ?? 0; return chunk }

  // A file rewritten whole, its first version taken; then the account loses one of its chunks (a restore, a reset).
  const small = join(home, "claude", "s1.copy")
  const lines = Array.from({ length: 2000 }, (_, n) => JSON.stringify({ n, text: randomBytes(256).toString("base64") }))
  await writeFile(small, `${JSON.stringify({ at: 1 })}\n${lines.join("\n")}\n`)
  await store.capture({ harness: "claude", nativeId: "s1", home, records: records(small) })
  const remote = new LackingRemote("account/devices/d1/records")
  const sync = new RecordSync(store, remote, { soleWriter: true })
  await sync.push("claude", "s1")
  const lost = [...remote.chunks.keys()].at(-1)
  remote.chunks.delete(lost)
  await writeFile(small, `${JSON.stringify({ at: 2 })}\n${lines.join("\n")}\n`)
  await store.capture({ harness: "claude", nativeId: "s1", home, records: records(small) })
  Object.assign(remote.calls, { missing: 0, pushWith: 0, push: 0, put: 0 })
  await sync.push("claude", "s1")
  assert.deepEqual(remote.calls, { missing: 0, pushWith: 1, push: 1, put: 1 }, "what it lacks goes, then the bundle: nothing asked again")
  assert.ok(remote.chunks.has(lost), "the chunk it lost is back")

  // A file whose chunks don't fit one push: nothing is read to find that out, only what goes.
  const large = join(home, "claude", "s2.copy")
  await writeFile(large, randomBytes(6 * 1024 * 1024).toString("base64"))
  await store.capture({ harness: "claude", nativeId: "s2", home, records: records(large) })
  read = 0
  const report = await sync.push("claude", "s2")
  assert.ok(read <= report.bytes * 1.01, `read ${read} bytes of chunks for ${report.bytes} sent`)
  await store.close()
} finally {
  await rm(root, { recursive: true, force: true })
}
