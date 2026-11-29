// A file rewritten whole (a reading copy, its header new at every write) is captured as a `replace` naming every chunk
// of it. A push carrying its chunks carries only those the account doesn't hold already: those the version before
// names it holds. Before, the second push carried 52 of 52 chunks again for a few hundred new bytes.
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { RecordSync } from "../dist/record-sync.js"
import { MemoryRemote } from "./memory-remote.mjs"

const root = await mkdtemp(join(tmpdir(), "mako-push-carries-held-"))
try {
  const home = join(root, "files")
  const file = join(home, "claude", "s1.copy")
  await mkdir(join(home, "claude"), { recursive: true })
  const lines = Array.from({ length: 4000 }, (_, n) => JSON.stringify({ n, text: randomBytes(256).toString("base64") }))
  const write = (header) => writeFile(file, [JSON.stringify(header), ...lines].join("\n") + "\n")
  const records = { roots: [{ name: "copy", path: home }], files: [file], databases: [] }
  const store = new RecordStore(join(root, "store"), new NativeStores(false))
  const remote = new MemoryRemote("account/devices/d1/records")
  const carried = []
  const pushWith = remote.pushWith.bind(remote)
  remote.pushWith = async (bundle, pack) => {
    const held = pack.filter((chunk) => remote.chunks.has(chunk.hash))
    carried.push({ chunks: pack.length, bytes: pack.reduce((t, c) => t + c.body.length, 0), alreadyHeld: held.length, heldBytes: held.reduce((t, c) => t + c.body.length, 0) })
    return pushWith(bundle, pack)
  }
  const sync = new RecordSync(store, remote, { soleWriter: true })
  await write({ copy: 1, at: 1 })
  await store.capture({ harness: "claude", nativeId: "s1", home, records })
  await sync.push("claude", "s1")
  lines.push(JSON.stringify({ n: 4000, text: "one more entry" }))
  await write({ copy: 1, at: 2 }) // the header changes at every write, as a reading copy's does
  await store.capture({ harness: "claude", nativeId: "s1", home, records })
  await sync.push("claude", "s1")
  console.log(carried)
  const second = carried[1]
  const [key] = store.units("claude", "s1").map((unit) => unit.key)
  assert.equal(remote.units.get(`claude\ns1\n${key}`)?.length, 2, "the account holds both versions")
  assert.ok(second.alreadyHeld === 0 && second.chunks <= 3, `the second push carried ${second.alreadyHeld} of ${second.chunks} chunks the account already held (${second.heldBytes} of ${second.bytes} bytes)`)
  await store.close()
} finally {
  await rm(root, { recursive: true, force: true })
}
