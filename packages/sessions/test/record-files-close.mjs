import assert from "node:assert/strict"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { zstdCompressSync } from "node:zlib"
import { recordChunks } from "../dist/record-files.js"
import { readCopyHeader } from "../dist/reading-copies.js"

// A record or a copy read only in part (an entry's original bytes, a comparison that stops at the first difference)
// closes its file: the sync daemon reads Codex's `.jsonl.zst` rollouts this way all day, and each read that stopped
// early kept its descriptor open, about 900 of them after a day on one Mac.
const descriptors = async () => (process.platform === "linux" ? (await readdir("/proc/self/fd")).length : (await readdir("/dev/fd")).length)
const settle = () => new Promise((done) => setTimeout(done, 50))

const folder = await mkdtemp(join(tmpdir(), "mako-record-files-close-"))
try {
  const lines = Array.from({ length: 20_000 }, (_, at) => `${JSON.stringify({ type: "event_msg", at, text: "x".repeat(40) })}\n`).join("")
  const record = join(folder, "rollout-2026-01-01T00-00-00-01a00000-0000-7000-8000-000000000000.jsonl.zst")
  await writeFile(record, zstdCompressSync(Buffer.from(lines)))
  const plain = Buffer.byteLength(lines)

  const before = await descriptors()
  for (let read = 0; read < 25; read++) {
    // The first bytes only: the read stops long before the file's end.
    const chunks = []
    for await (const chunk of recordChunks(record, 10, 200)) chunks.push(chunk.bytes)
    assert.equal(Buffer.concat(chunks).toString(), lines.slice(10, 200))
    // A caller that breaks out of the read.
    for await (const chunk of recordChunks(record, 0, plain)) {
      assert.ok(chunk.bytes.length > 0)
      break
    }
  }
  await settle()
  assert.equal(await descriptors(), before, "every compressed read that stopped early closed its file")

  // Read whole, it still yields every byte.
  const whole = []
  for await (const chunk of recordChunks(record, 0, plain)) whole.push(chunk.bytes)
  assert.equal(Buffer.concat(whole).toString(), lines)
  await settle()
  assert.equal(await descriptors(), before)
  // A reading copy's header is its first line: reading it closes the copy, however long the rest.
  const copy = join(folder, "long.copy")
  await writeFile(copy, `${JSON.stringify({ not: "a header" })}\n${"x".repeat(1_000)}\n`.repeat(2_000))
  for (let read = 0; read < 25; read++) assert.equal(await readCopyHeader(copy), null)
  await settle()
  assert.equal(await descriptors(), before, "every header read closed its copy")
  console.log("record-files-close: ok")
} finally {
  await rm(folder, { recursive: true, force: true })
}
