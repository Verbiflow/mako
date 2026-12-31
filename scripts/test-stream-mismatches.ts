import assert from "node:assert/strict"
import fs from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { setImmediate as nextTurn } from "node:timers/promises"
import { HostStopping } from "@mako/host/base/host-stopping"
import type { Entry, RecordRef } from "@mako/sessions/entries"
import { inSlices } from "@mako/sessions/slices"
import { mergeStreamSteps } from "@mako/sessions/stream-merge"
import { retainMismatches, StreamMismatches, STREAM_MISMATCH_BYTES, STREAM_MISMATCH_LINE_BYTES } from "@mako/host/base/stream-mismatches"

const root = await fs.mkdtemp(join(tmpdir(), "mako-mismatch-"))
const path = join(root, "session.jsonl")
const log = new StreamMismatches(root, root)
const stop = log.follow()
function report(version: string, stream: Entry[], record: Entry[] = []) {
  retainMismatches({ harness: "test", version, conversation: "sample", path, mismatches: [{ kind: "changed", type: "text", at: 0, stream, record }] })
}

// With --expose-gc, test what the diagnostic queue keeps while the disk is
// stalled. An unaligned refresh gives it both histories in a single finding.
async function refresh(version: string) {
  const history = (source: string): Entry[] => Array.from({ length: 4096 }, (_, index) => ({
    type: "event", label: `${source}-${version}-${index}`, body: String(index).padStart(128, source),
  }))
  const record = history("record")
  const stream = history("stream")
  const merged = await inSlices(mergeStreamSteps(record, stream))
  assert.equal(merged.unaligned, true)
  retainMismatches({ harness: "test", version, conversation: "sample", path, mismatches: merged.mismatches })
  const mismatch = merged.mismatches[0]!
  const arrays = [record, stream, merged.entries, mismatch.record, mismatch.stream]
  return [
    ...arrays.map((entries) => new WeakRef(entries)),
    ...[record, stream].flatMap((entries) => [new WeakRef(entries[0]!), new WeakRef(entries.at(-1)!)]),
  ]
}

async function lines() {
  const text = await fs.readFile(log.path, "utf8")
  assert.ok(Buffer.byteLength(text) <= STREAM_MISMATCH_BYTES)
  assert.ok(!text.includes("sensitive"))
  return text.trimEnd().split("\n").map((line) => {
    assert.ok(Buffer.byteLength(line + "\n") <= STREAM_MISMATCH_LINE_BYTES)
    return JSON.parse(line)
  })
}

try {
  const raw = JSON.stringify({ message: "hello", headers: { custom: "sensitive" }, password: "sensitive" }) + "\n"
  await fs.writeFile(path, raw)
  const normal: Entry = { type: "text", text: "hello 🌍", record: { ranges: [[0, Buffer.byteLength(raw)]] } }
  report("normal", [normal])
  report("normal", [normal])
  normal.text = "changed after publication"
  await log.flush()
  const [first] = await lines()
  assert.deepEqual(first.stream.entries, [{ type: "text", text: "hello 🌍" }])
  assert.deepEqual(first.stream.record, [normal.record])
  assert.equal(JSON.parse(first.stream.originals.record[0].text).message, "hello")
  assert.equal(log.kinds()[0]?.count, 2)

  const opened = mock.method(fs, "open")
  syncBuiltinESMExports()
  const many: RecordRef = { ranges: Array.from({ length: 10000 }, () => [0, 2048]) }
  const large: Entry = { type: "text", text: "sensitive".repeat(100000), record: { ranges: [[0, 255179950]] } }
  report("large", [large], [{ type: "text", text: "token=sensitive", record: many }])
  await log.flush()
  assert.equal(opened.mock.callCount(), 2, "only the two ranges within the aggregate byte budget opened a file")
  const largeLine = (await lines())[1]
  assert.equal(largeLine.stream.omitted.fields, 1)
  assert.equal(largeLine.stream.omitted.oversizedChars, 900000)
  assert.equal(largeLine.stream.originals.record[0].kind, "missing")
  assert.equal(largeLine.record.omitted.ranges, 9992)
  assert.equal(largeLine.record.entries[0].text, "token=…")
  report("many", Array.from({ length: 10000 }, () => normal))
  await log.flush()
  assert.equal(opened.mock.callCount(), 10)
  assert.equal((await lines())[2].stream.omitted.entries, 9992)
  opened.mock.restore()
  syncBuiltinESMExports()

  const escaped: Entry = { type: "text", text: "\u0000".repeat(4096), record: { file: "\u0001".repeat(512), ranges: many.ranges } }
  report("escaping", [escaped], [escaped])
  await log.flush()
  assert.match((await lines())[3].omitted, /line limit/)
  await fs.truncate(log.path, STREAM_MISMATCH_BYTES - 6000)
  report("unicode", [{ type: "text", text: "界".repeat(4096) }])
  await log.flush()
  assert.equal((await fs.stat(log.path + ".1")).size, STREAM_MISMATCH_BYTES - 6000)
  assert.equal((await lines())[0].stream.entries[0].text, "界".repeat(4096))

  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const append = fs.appendFile
  const appends = mock.method(fs, "appendFile", async (...args: Parameters<typeof append>) => {
    started.resolve()
    await gate.promise
    await append(...args)
  })
  syncBuiltinESMExports()
  report("slow", [normal])
  await started.promise
  if (globalThis.gc) {
    const histories: Awaited<ReturnType<typeof refresh>> = []
    for (let index = 0; index < 10; index++) histories.push(...await refresh(`refresh-${index}`))
    await nextTurn()
    globalThis.gc()
    assert.equal(histories.filter((item) => item.deref() !== undefined).length, 0, "neither queued nor deferred samples retain history arrays or their entries")
  }
  const beforeBurst = log.kinds().length
  const turn = nextTurn()
  for (let index = 0; index < 100; index++) report(String(index), [large])
  await turn
  assert.equal(appends.mock.callCount(), 1, "foreground work advanced while the first append remained blocked")
  assert.equal(log.kinds().length, beforeBurst + 100, "all counts are available before the disk recovers")
  gate.resolve()
  await log.flush()
  assert.equal((await lines()).length, 9, "one earlier line and at most eight queued")
  report("99", [normal])
  await log.flush()
  assert.equal((await lines()).at(-1).version, "99", "a later occurrence supplies deferred evidence")
  assert.equal(log.kinds().find((kind) => kind.version === "99")?.count, 2)
  const host = new HostStopping()
  host.masked = (text) => text.replaceAll("held fixture", "…")
  host.run(() => report("private", [
    { type: "tool", id: "call", input: JSON.stringify({ env: { custom: "sensitive" } }), output: "Bearer sensitive held fixture" },
    { type: "unread", kind: "event", reason: "unknown", raw: { data: "sensitive" }, record: { rows: [{ table: "items", key: { id: "sensitive" } }] } },
  ]))
  await log.flush()
  const privateLine = (await lines()).at(-1)
  assert.equal(privateLine.stream.omitted.rows, 1)
  assert.equal(privateLine.stream.omitted.fields, 1)
  assert.equal(privateLine.stream.entries[0].output, "Bearer … …")
  const frame = JSON.stringify({ message: "kept 🌍", authorization: "sensitive" }) + "\n"
  const folder = join(root, "test")
  await fs.mkdir(folder)
  await fs.writeFile(join(folder, "frames.jsonl"), raw + frame)
  const from = Buffer.byteLength(raw)
  const to = from + Buffer.byteLength(frame)
  report("stream", [{
    type: "text", text: "kept 🌍",
    stream: { file: "mako-streams:test/frames.jsonl", ranges: [[from, to], [from + 1, to], [to, to + 255179950]] },
  }])
  await log.flush()
  const frames = (await lines()).at(-1).stream.originals.stream
  assert.deepEqual(JSON.parse(frames[0].text), { message: "kept 🌍", authorization: "[redacted]" })
  assert.equal(frames[1].kind, "missing", "the preceding byte must end a line")
  assert.equal(frames[2].kind, "missing", "oversized stream ranges are never read")
  console.log("Stream mismatch budgets, privacy, rotation and backpressure passed.")
} finally {
  mock.restoreAll()
  syncBuiltinESMExports()
  stop()
  await fs.rm(root, { recursive: true, force: true })
}
