import assert from "node:assert/strict"
import fs from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { HostStopping } from "@mako/host/base/host-stopping"
import type { Entry, RecordRef } from "@mako/sessions/entries"
import { retainMismatches, StreamMismatches, STREAM_MISMATCH_BYTES, STREAM_MISMATCH_LINE_BYTES } from "@mako/host/base/stream-mismatches"

const root = await fs.mkdtemp(join(tmpdir(), "mako-mismatch-"))
const path = join(root, "session.jsonl")
const log = new StreamMismatches(root, root)
const stop = log.follow()
function report(version: string, stream: Entry[], record: Entry[] = []) {
  retainMismatches({ harness: "test", version, conversation: "sample", path, mismatches: [{ kind: "changed", type: "text", at: 0, stream, record }] })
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
  mock.method(fs, "appendFile", async (...args: Parameters<typeof append>) => {
    started.resolve()
    await gate.promise
    await append(...args)
  })
  syncBuiltinESMExports()
  report("slow", [normal])
  await started.promise
  for (let index = 0; index < 100; index++) report(String(index), [large])
  gate.resolve()
  await log.flush()
  assert.equal((await lines()).length, 9, "one earlier line and at most eight queued")
  assert.equal(log.kinds().length, 106)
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
  console.log("Stream mismatch budgets, privacy, rotation and backpressure passed.")
} finally {
  mock.restoreAll()
  syncBuiltinESMExports()
  stop()
  await fs.rm(root, { recursive: true, force: true })
}
