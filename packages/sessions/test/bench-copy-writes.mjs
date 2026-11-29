import crypto, { randomInt } from "node:crypto"
import { syncBuiltinESMExports } from "node:module"
import promises, { mkdtemp, open, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { MemoryRemote } from "./memory-remote.mjs"

/**
 * A large reading copy written again and again as `ReadingCopies` writes one: about `--mb` MB of entries, a turn of
 * about `--grow` bytes added before each of `--writes` writes, its last entry changed in place every `--edit` writes.
 * Per write: the bytes written to disk, the bytes the capture read and hashed, and the time the write and its capture
 * took. The writes outside the capture are the copy's; inside it, the store's packs. And how many writes wrote the copy
 * whole and moved it over the one before, rather than in place from its first changed byte.
 *
 *   npm run bench:copy-writes -- [--mb 35] [--writes 40] [--grow 1300] [--edit 4]
 */
const { values } = parseArgs({ options: { mb: { type: "string", default: "35" }, writes: { type: "string", default: "40" }, grow: { type: "string", default: "1300" }, edit: { type: "string", default: "4" } } })
const MB = Number(values.mb)
const WRITES = Number(values.writes)
const GROW = Number(values.grow)
const EDIT = Number(values.edit)

const VOCABULARY = "the a schema column table export row read write port new old type null default index key value field check test pass fail drop keep move rename cast date time string number billing invoice account ledger amount currency total tax line item customer plan period refund credit debit batch job queue retry".split(" ")
function prose(length) {
  let text = ""
  while (text.length < length) text += `${VOCABULARY[randomInt(VOCABULARY.length)]}${randomInt(5) === 0 ? `_${randomInt(256)}` : ""} `
  return text.slice(0, length)
}

// Bytes written, read and hashed, while the capture runs and outside it (the copy's writer): every file handle's
// writes and reads, and every hash's input, counted.
const counts = { writer: { written: 0, read: 0, hashed: 0 }, capture: { written: 0, read: 0, hashed: 0 } }
let phase = "writer"
const probePath = join(tmpdir(), `mako-bench-probe-${process.pid}`)
const probe = await open(probePath, "w")
const handles = Object.getPrototypeOf(probe)
await probe.close()
await rm(probePath, { force: true })
for (const name of ["write", "writev"]) {
  const original = handles[name]
  handles[name] = function (data, ...rest) {
    counts[phase].written += Array.isArray(data) ? data.reduce((sum, part) => sum + part.byteLength, 0) : typeof data === "string" ? Buffer.byteLength(data) : typeof rest[1] === "number" ? rest[1] : data.byteLength
    return original.call(this, data, ...rest)
  }
}
const read = handles.read
handles.read = async function (...args) {
  const result = await read.apply(this, args)
  counts[phase].read += result.bytesRead
  return result
}
const createHash = crypto.createHash
crypto.createHash = (...args) => {
  const hash = createHash(...args)
  const update = hash.update
  hash.update = function (data, ...rest) {
    counts[phase].hashed += typeof data === "string" ? Buffer.byteLength(data) : data.byteLength
    return update.call(this, data, ...rest)
  }
  return hash
}
// A copy written whole lands by a rename over the one before (`placeCopy`); one written in place doesn't.
let whole = 0
const rename = promises.rename
promises.rename = function (from, to, ...rest) {
  if (String(to).endsWith(".copy")) whole += 1
  return rename.call(this, from, to, ...rest)
}
syncBuiltinESMExports()
const { copyFile, ReadingCopies } = await import("../dist/reading-copies.js")
const { RecordStore } = await import("../dist/record-store.js")
let captureMs = 0
const capture = RecordStore.prototype.capture
RecordStore.prototype.capture = async function (...args) {
  const started = performance.now()
  phase = "capture"
  try {
    return await capture.apply(this, args)
  } finally {
    phase = "writer"
    captureMs += performance.now() - started
  }
}

const folder = await mkdtemp(join(tmpdir(), "mako-bench-copy-writes-"))
try {
  const entries = []
  for (let size = 0; size < MB * 1024 * 1024; size += 4096) entries.push(Buffer.from(JSON.stringify({ id: `e-${entries.length}`, type: "text", text: prose(4000) })))
  // The catalog's stamp: the records' size and time (`mtimeMs`, seconds and nanoseconds as Node makes it), whose
  // digits after the point come and go as a file's do: "1795867090785.7002", "1795900613161.224".
  let stamp = "n:0:0:"
  const restamp = () => (stamp = `n:${20_000_000 + entries.length * 1300}:${Math.floor(now / 1000) * 1e3 + randomInt(1e9) / 1e6}:`)
  const views = {
    view: async () => ({
      view: { total: entries.length, translator: "t-1", json: async (start, end) => entries.slice(start, end) },
      ref: { harness: "claude", nativeId: "big", path: "/rail/big.jsonl", title: "A long Session", cwd: "/Users/ana/api" },
    }),
    stamp: () => stamp,
    translator: () => "t-1",
  }
  let now = 1_764_000_000_000
  const remote = new MemoryRemote("gateway/d-1")
  const copies = new ReadingCopies(folder, views, () => {}, { now: () => now, remote: () => remote })
  copies.scope({ sessions: [{ harness: "claude", nativeId: "big", path: "/rail/big.jsonl", thread: "t-big", busy: true, tier: "now" }], paused: false })
  copies.link({ id: "d-1", base: "https://cloud.test/v1/devices/d-1/records", authorization: "Bearer a" })
  await copies.settled()
  whole = 0
  const rows = []
  for (let write = 1; write <= WRITES; write++) {
    if (EDIT && write % EDIT === 0) entries[entries.length - 1] = Buffer.from(JSON.stringify({ id: `e-${entries.length - 1}`, type: "text", text: prose(GROW) }))
    else entries.push(Buffer.from(JSON.stringify({ id: `e-${entries.length}`, type: "text", text: prose(GROW) })))
    now += 60_000
    restamp()
    for (const each of Object.values(counts)) Object.assign(each, { written: 0, read: 0, hashed: 0 })
    captureMs = 0
    const started = performance.now()
    copies.scope({ sessions: [{ harness: "claude", nativeId: "big", path: "/rail/big.jsonl", thread: "t-big", busy: true, tier: "now" }], paused: false })
    await copies.settled()
    const ms = performance.now() - started
    const row = { write, ms, "capture ms": captureMs }
    for (const [name, each] of Object.entries(counts)) for (const [what, bytes] of Object.entries(each)) row[`${name} ${what} (KB)`] = bytes / 1e3
    rows.push(row)
  }
  copies.stop()
  const file = copyFile(folder, "claude", "big")
  const size = (await (await import("node:fs/promises")).stat(file)).size
  console.log(`A ${(size / 1e6).toFixed(1)} MB copy written ${WRITES} times, about ${GROW} bytes added each${EDIT ? `, its last entry changed in place every ${EDIT}th` : ""}`)
  const fixed = (row) => Object.fromEntries(Object.entries(row).map(([name, value]) => [name, name === "write" ? value : value.toFixed(1)]))
  console.table(rows.filter((row) => row.write <= 3 || row.write === WRITES).map(fixed))
  const mean = Object.fromEntries(Object.keys(rows[0]).filter((name) => name !== "write").map((name) => [name, rows.reduce((sum, row) => sum + row[name], 0) / rows.length]))
  console.log("Mean a write, and the account's chunk bytes:")
  console.table([{ ...fixed(mean), "account chunk MB": (remote.bytes / 1e6).toFixed(2) }])
  console.log(`Written whole: ${whole} of ${WRITES} writes (${((100 * whole) / WRITES).toFixed(0)}%); in place: ${WRITES - whole}`)
} finally {
  await rm(folder, { recursive: true, force: true })
}
