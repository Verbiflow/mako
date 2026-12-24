import assert from "node:assert/strict"
import { closeSync, fstatSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { parseArgs } from "node:util"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { JournalWriter } from "@mako/host/conversations/journal-writer"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { auditSnapshot } from "./performance-audit-fixtures.ts"

/**
 * The pages a streaming turn's flushes write: an answer growing a word a flush, 50 ms apart as `LIVE_FRAME_MS` sends
 * them, written by the journal writer as a host does. A WAL commit appends one frame per page it changed, so frames per
 * flush are what streaming costs the disk: here counted from the WAL's own frame headers and put to their tables by
 * `dbstat`. With `--budget`, a flush may write at most `BUDGET` frames.
 *
 *   tsx scripts/bench-journal-stream-pages.ts [--flushes 1500] [--budget]
 */
const BUDGET = 2.5
const { values } = parseArgs({ options: { flushes: { type: "string", default: "1500" }, budget: { type: "boolean", default: false } } })
const flushes = Number(values.flushes)
const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "mako-stream-pages-"))
const writer = new JournalWriter()

/** The page numbers of the frames committed to `wal` since the last call, by its salts and frame headers. */
function frameReader(wal: string): () => number[] {
  let offset = 32, salts = Buffer.alloc(8)
  return () => {
    const fd = openSync(wal, "r")
    try {
      const head = Buffer.alloc(32)
      readSync(fd, head, 0, 32, 0)
      const size = head.readUInt32BE(8)
      // A checkpoint that starts the log again gives it new salts: its frames start at the top again.
      if (!head.subarray(16, 24).equals(salts)) {
        salts = Buffer.from(head.subarray(16, 24))
        offset = 32
      }
      const pages: number[] = [], frame = Buffer.alloc(24), end = fstatSync(fd).size
      for (; offset + 24 + size <= end; offset += 24 + size) {
        readSync(fd, frame, 0, 24, offset)
        if (!frame.subarray(8, 16).equals(salts)) break
        pages.push(frame.readUInt32BE(0))
      }
      return pages
    } finally {
      closeSync(fd)
    }
  }
}

try {
  assert.ok(await writer.started(), "the writer starts")
  const first = auditSnapshot(0)
  const journal = new LiveJournal(root, first.session.id)
  let snapshot: LiveSnapshot = { ...first, blocks: [...first.blocks, { type: "text", id: "answer", text: "" }], revision: first.revision + 1 }
  journal.commit(snapshot)
  journal.writeWith(writer)
  const frames = frameReader(join(root, `${first.session.id}.sqlite-wal`))
  frames()
  const written: number[][] = []
  for (let at = 0; at < flushes; at++) {
    const previous = snapshot
    const blocks = previous.blocks.slice()
    const answer = blocks.at(-1)
    assert.ok(answer?.type === "text")
    blocks[blocks.length - 1] = { ...answer, text: answer.text + `word${at} and some more of it. ` }
    snapshot = { ...previous, blocks, revision: previous.revision + 1, activityAt: 1_000_000 + at * 50 }
    journal.commit(snapshot, previous)
    journal["settleWrites"]()
    written.push(frames())
  }
  await journal.close()
  const db = new DatabaseSync(join(root, `${first.session.id}.sqlite`), { readOnly: true })
  const owner = new Map(db.prepare("SELECT name, pageno FROM dbstat").all().map((row) => [Number(row.pageno), String(row.name)]))
  db.close()
  const byTable = new Map<string, number>()
  let total = 0
  for (const pages of written) for (const page of pages) {
    total++
    const name = page === 1 ? "header (page 1)" : owner.get(page) ?? "freed or other"
    byTable.set(name, (byTable.get(name) ?? 0) + 1)
  }
  const perFlush = Math.round(total / flushes * 100) / 100
  console.log(JSON.stringify({
    flushes, framesPerFlush: perFlush, budget: BUDGET,
    byTable: Object.fromEntries([...byTable].sort((a, b) => b[1] - a[1]).map(([name, count]) => [name, Math.round(count / flushes * 100) / 100])),
  }))
  if (values.budget) assert.ok(perFlush <= BUDGET, `a streamed flush wrote ${perFlush} frames, past ${BUDGET}`)
} finally {
  await writer.stop()
  rmSync(root, { recursive: true, force: true })
}
