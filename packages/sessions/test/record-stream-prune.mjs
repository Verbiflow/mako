import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordBackfill, backfillProgress } from "../dist/record-backfill.js"
import { RecordCapture, streamsStamp } from "../dist/record-capture.js"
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

// A fresh backfill process must get past a mismatch and a stream larger than its allowance.
const backlog = await mkdtemp(join(tmpdir(), "stream-backlog-"))
try {
  const folder = join(backlog, "records")
  const root = streamsRoot(folder)
  const harness = "codex"
  const open = () => new RecordStore(folder, new NativeStores(false))
  const file = name => streamPath(root, harness, name + ".jsonl", "session")
  const files = ["a", "b", "c", "d"].map(file)
  const line = '{"ended":true}\n'
  await mkdir(join(root, harness), { recursive: true })
  const seed = open()
  try {
    await writeFile(file("a"), line.replace("true", "null"))
    await utimes(file("a"), 1000, 1000)
    await writeFile(file("b"), line.repeat(3))
    await writeFile(file("c"), line)
    await writeFile(file("d"), line)
    await seed.capture({
      harness, nativeId: "session", home: backlog, stamp: "native" + await streamsStamp(files),
      records: { roots: [{ name: STREAMS_ROOT, path: root }], files, databases: [] },
    })
    await writeFile(file("a"), line)
    await utimes(file("a"), 1000, 1000)
  } finally {
    await seed.close()
  }
  const pass = async () => {
    const store = open()
    const capture = new RecordCapture(store, () => null, { home: backlog, streams: root })
    const backfill = new RecordBackfill(capture, store, {
      sessions: () => [], listed: () => false, streams: root, pruneBudget: line.length * 2, log: () => {},
    })
    try {
      await backfill.wake("pass")
      return await backfillProgress(folder)
    } finally {
      await backfill.stop()
      await capture.stop()
    }
  }
  const paused = open()
  try {
    let stopped = false
    const interrupted = await pruneStreams(paused, root, undefined, {
      budget: line.length, stopped: () => stopped, yieldToPerson: async () => { stopped = true },
    })
    assert.ok(interrupted.next)
    assert.equal(interrupted.comparedBytes, 0)
    assert.equal(interrupted.pruned, 0)
  } finally {
    await paused.close()
  }
  const first = await pass()
  assert.equal(first.prune.differs, 1)
  assert.equal(first.prune.comparedBytes, line.length)
  assert.ok(first.pruneNext)
  const second = await pass()
  assert.equal(second.prune.pruned, 1)
  assert.equal(second.prune.comparedBytes, 3 * line.length)
  assert.equal(second.prune.restamped, 1)
  assert.ok(second.pruneNext)
  const third = await pass()
  assert.equal(third.prune.pruned, 2)
  assert.equal(third.prune.comparedBytes, 2 * line.length)
  assert.equal(third.prune.restamped, 1)
  assert.equal(third.pruneNext, undefined)
  assert.equal((await pass()).prune.differs, 1)

  // The cursor names a place to look. A file changed while deferred must pass all checks again.
  await writeFile(file("b"), line.repeat(3))
  await writeFile(file("c"), line)
  assert.ok((await pass()).pruneNext)
  await appendFile(file("b"), line)
  const resumed = await pass()
  assert.equal(resumed.prune.notHeld, 1)
  assert.equal(resumed.prune.pruned, 1)
  assert.equal(resumed.prune.restamped, 0)
  assert.equal(await readFile(file("b"), "utf8"), line.repeat(4))
  assert.equal(await readFile(file("a"), "utf8"), line)
} finally {
  await rm(backlog, { recursive: true, force: true })
}
console.log("record-stream-prune: ok")
