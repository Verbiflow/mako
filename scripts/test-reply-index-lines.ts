import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { atOnce } from "@mako/sessions/slices"
import { replyOpened, type Entry } from "@mako/sessions/entries"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { ColdJournal, LiveJournal, buildTurnIndex, coldScan, indexReplies, readTurnIndex, replyLines, type ColdScan } from "@mako/host/conversations/live-journal"
import { replyRowOf } from "@mako/host/conversations/reply-index"

/**
 * A journal's reply index has three readings of which blocks have a line, and they must agree: the host's as it writes
 * a block (`replyRowOf`), a walk of every block for both indexes (`coldScan`), and a walk for the reply index alone
 * (`replyLines`, for a journal a build from before the index wrote). Should two part, a journal built from one names a
 * long reply by another opener than the host that wrote it, and a watcher's desk names it otherwise than the owner's.
 * Random journals of every kind of line; on each, the three agree, and a cold read finds where a reply opened as a
 * read of every block does, from the index and in steps.
 */
const rid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`
const id = "00000000-0000-4000-9000-0000000000c1"

function snapshotOf(blocks: Entry[], requests: number): LiveSnapshot {
  return {
    session: { id, harness: "codex", nativeId: "native", cwd: "/tmp", connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [] },
    revision: 1, createdAt: 1, base: null, blocks, permissions: [],
    requests: Array.from({ length: requests }, (_, n) => ({ id: rid(n), text: "ask", attachments: [], status: "completed" as const, createdAt: 1 })),
  }
}

/** Every reading of a journal's reply lines, and where a reply opened, checked against each other. */
function check(blocks: Entry[], requests: number, pick: () => number, label: string): number {
  const root = mkdtempSync(join(tmpdir(), "mako-reply-lines-"))
  try {
    const journal = new LiveJournal(root, id)
    journal.commit(snapshotOf(blocks, requests))
    journal.close()
    const db = new DatabaseSync(join(root, `${id}.sqlite`))
    let scan: ColdScan | undefined
    try {
      db.exec("BEGIN")
      const walked = coldScan(db)
      const lines = replyLines(db)
      // The lines the host wrote with its blocks, whole or not.
      const written = db.prepare("SELECT id, type, model, usage, retries FROM reply_index ORDER BY id").all().map((row) => ({ ...row }))
      db.exec("COMMIT")
      const ofBlocks = blocks.flatMap((block, index) => {
        const row = replyRowOf(block)
        return row ? [{ id: index, type: row[0], model: row[1], usage: row[2], retries: row[3] }] : []
      })
      assert.deepEqual(written, ofBlocks, `${label}: the host writes a line for what replyRowOf says has one`)
      assert.deepEqual(walked.replies, ofBlocks, `${label}: a walk of every block reads the same lines`)
      assert.deepEqual(lines, ofBlocks, `${label}: a walk for the reply index alone reads the same lines`)
      // Both indexes built from the walk, then the reply index as a build from before it left the journal, built again
      // from its own walk.
      assert.ok(buildTurnIndex(db, walked))
      db.exec("DROP TABLE reply_index; DELETE FROM progress WHERE id=3")
      assert.deepEqual(indexReplies(db), { built: true, revision: 1 }, `${label}: built again alone`)
      db.exec("BEGIN")
      scan = readTurnIndex(db)
      assert.deepEqual(scan?.replies, ofBlocks, `${label}: and holds the same lines`)
      db.exec("COMMIT")
    } finally {
      db.close()
    }
    assert.ok(scan)
    const indexed = atOnce(ColdJournal.opening(root, id, scan))!
    const stepped = atOnce(ColdJournal.opening(root, id, { ...scan, replies: undefined }))!
    let lookups = 0
    try {
      for (let index = -1; index <= blocks.length; index++) {
        for (const from of [0, Math.floor(pick() * Math.max(1, index + 1)), Math.max(0, index - 3)]) {
          const want = index < 0 || index >= blocks.length ? undefined : replyOpened((at) => blocks[at], index, from)
          assert.equal(indexed.replyOpened(index, from), want, `${label}: from the index, block ${index} from ${from}`)
          assert.equal(stepped.replyOpened(index, from), want, `${label}: in steps, block ${index} from ${from}`)
          lookups++
        }
      }
    } finally {
      indexed.close()
      stepped.close()
    }
    return lookups
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// Every kind of line once: a marker, retries recovered and failed, an unread record line, words naming their model,
// words carrying usage, thinking naming its model, and a prompt and a harness's own turn naming either (no line).
const kinds: Entry[] = [
  { type: "user", id: "u-0", text: "ask", requestId: rid(0) },
  { type: "text", id: "t-1", text: "words" },
  { type: "event", id: "e-2", label: "Context compacted" },
  { type: "event", id: "r-3", label: "Retrying", retries: { count: 1, outcome: "recovered" } },
  { type: "text", id: "t-4", text: "words", model: "m" },
  { type: "unread", id: "x-5", kind: "fixture", reason: "unknown" },
  { type: "thinking", id: "th-6", text: "thinking", model: "m" },
  { type: "text", id: "t-7", text: "words", usage: { input: 1, output: 1 } },
  { type: "tool", id: "c-8", name: "Bash", status: "completed", input: "{}", output: "ok" },
  { type: "provider-turn", id: "pt-9", reason: "Its agent finished" },
  { type: "event", id: "r-10", label: "Retrying", retries: { count: 2, outcome: "gave-up" } },
  { type: "text", id: "t-11", text: "words" },
]
let lookups = check(kinds, 1, () => 0.5, "every kind")

// Random journals: 1103515245 and 12345 are glibc's rand, so each seed's journals are the same every run.
for (const start of [1, 2, 3]) {
  let seed = start
  const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  for (let journal = 0; journal < 8; journal++) {
    let requests = 1
    const blocks: Entry[] = [{ type: "user", id: "u-first", text: "ask", requestId: rid(0) }]
    const length = 50 + Math.floor(random() * 600)
    for (let n = 1; n < length; n++) {
      const kind = random()
      const model = random() < 0.08 ? { model: "m" } : {}
      const usage = random() < 0.08 ? { usage: { input: 1, output: 1 } } : {}
      if (kind < 0.06) blocks.push({ type: "user", id: `u-${n}`, text: "ask", requestId: rid(requests++) })
      else if (kind < 0.12) blocks.push({ type: "event", id: `e-${n}`, label: "Context compacted" })
      else if (kind < 0.15) blocks.push({ type: "event", id: `r-${n}`, label: "Retrying", retries: { count: 1, outcome: random() < 0.5 ? "recovered" : "gave-up" } })
      else if (kind < 0.18) blocks.push({ type: "unread", id: `x-${n}`, kind: "fixture", reason: "unknown" })
      else if (kind < 0.5) blocks.push({ type: "tool", id: `c-${n}`, name: "Bash", status: "completed", input: "{}", output: "ok" })
      else if (kind < 0.75) blocks.push({ type: "text", id: `t-${n}`, text: "w", ...model, ...usage })
      else blocks.push({ type: "thinking", id: `th-${n}`, text: "w", ...model })
    }
    lookups += check(blocks, requests, random, `seed ${start} journal ${journal}`)
  }
}
console.log(`reply index lines: the host's, a whole walk's and the reply index's own walk agree; ${lookups} lookups of where a reply opened agree, from the index and in steps`)
