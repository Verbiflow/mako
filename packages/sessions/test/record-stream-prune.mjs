import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { streamsStamp } from "../dist/record-capture.js"
import { readStreamOriginal } from "../dist/record-original.js"
import { RecordStore } from "../dist/record-store.js"
import { pruneStreams } from "../dist/record-stream-prune.js"
import { claimStreamWriter, STREAMS_ROOT, streamPath, streamsRoot } from "../dist/record-streams.js"

// A captured stream keeps its portable key when pruning sees a native path.
const home = await mkdtemp(join(tmpdir(), "record-stream-prune-"))
try {
  const folder = join(home, "records")
  const root = streamsRoot(folder)
  const harness = "codex"
  await mkdir(join(root, harness), { recursive: true })
  const writer = claimStreamWriter(root)
  assert.ok(writer)
  const header = JSON.stringify({ capture: 1, writer }) + "\n"
  const ended = '{"ended":true}\n'
  const file = id => streamPath(root, harness, "launch.jsonl", id)
  const key = "mako-streams:codex/exact@launch.jsonl"
  const open = () => new RecordStore(folder, new NativeStores(false))
  const captured = open()
  try {
    for (const nativeId of ["exact", "missing", "changed", "growing", "live"]) {
      const path = file(nativeId)
      await writeFile(path, nativeId === "live" ? header : header + ended)
      if (nativeId === "missing") continue
      await captured.capture({
        harness, nativeId, home, stamp: "native" + await streamsStamp([path]),
        records: { roots: [{ name: STREAMS_ROOT, path: root }], files: [path], databases: [] },
      })
    }
    assert.equal(captured.units(harness, "exact")[0].key, key)
  } finally {
    await captured.close()
  }
  const changed = header.replace('"capture":1', '"capture":2') + ended
  await writeFile(file("changed"), changed)
  const unnamed = '{"capture":1}\n'
  await writeFile(file("unnamed"), unnamed)
  await appendFile(file("growing"), ended)
  const pruning = open()
  try {
    const report = await pruneStreams(pruning, root)
    assert.equal(report.pruned, 1)
    assert.equal(report.restamped, 1)
    assert.equal(report.live, 1)
    assert.equal(report.unnamed, 1)
    assert.equal(report.notHeld, 2)
    assert.deepEqual(report.differs, [file("changed")])
    await assert.rejects(readFile(file("exact")), { code: "ENOENT" })
    const kept = { missing: header + ended, changed, growing: header + ended + ended, live: header, unnamed }
    for (const [id, body] of Object.entries(kept)) assert.equal(await readFile(file(id), "utf8"), body)
  } finally {
    await pruning.close()
  }
  const reopened = open()
  try {
    assert.equal(reopened.heldStamp(harness, "exact"), "native")
    assert.equal((await pruneStreams(reopened, root)).pruned, 0)
    for (const id of ["exact", "changed", "growing", "live"]) {
      const [unit] = reopened.units(harness, id)
      assert.equal(unit.key, `mako-streams:codex/${id}@launch.jsonl`)
      const bytes = await Array.fromAsync(reopened.content(harness, unit.key))
      assert.equal(Buffer.concat(bytes).toString(), id === "live" ? header : header + ended)
    }
  } finally {
    await reopened.close()
  }
  const [original] = await readStreamOriginal(root, { file: key, ranges: [[0, Buffer.byteLength(header + ended)]] })
  assert.equal(original.kind, "range")
  assert.equal(original.text, header + ended)
} finally {
  await rm(home, { recursive: true, force: true })
}
console.log("record-stream-prune: ok")
