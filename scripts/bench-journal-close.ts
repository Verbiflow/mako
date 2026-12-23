// What closing a journal costs the host's thread when the memory sweep lets its conversation go (`LiveRecords.unload`).
// Closing the last connection to a WAL database checkpoints whatever its log holds on the thread that closes it, which
// was 2.4 to 4 s of a 10-Fin bench:host-load run's host thread. Each journal here commits about 2 MB its log keeps
// (under the 4 MB at which a commit checkpoints itself), then closes: as before, and with the primer's worker holding
// the file first (`LiveJournal.holdForClose`), so the close here isn't the last and the worker's, after it, does that
// work. The budget holds the second to a close that leaves the file to the worker.
//   npx tsx --tsconfig tsconfig.scripts.json scripts/bench-journal-close.ts [--journals 16]
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { performance } from "node:perf_hooks"
import { parseArgs } from "node:util"
import type { Entry } from "@mako/sessions/entries"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { WalPrimer } from "@mako/host/conversations/wal-primer"

const { values } = parseArgs({ options: { journals: { type: "string", default: "16" } } })
const JOURNALS = Number(values.journals)
/** Milliseconds of the host's thread for each close with the worker holding the file. */
const BUDGET_MS = 1

const text = (index: number) => `reply ${index} `.repeat(1_000)
function snapshotOf(id: string): LiveSnapshot {
  const blocks = Array.from({ length: 200 }, (_, index): Entry => ({ type: "text", id: `text-${index}`, text: text(index) }))
  return {
    session: { id, harness: "fixture", cwd: "/Users/someone/project", status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
    revision: 1, createdAt: 1, base: null, blocks, permissions: [], requests: [],
  }
}

const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "mako-journal-close-"))
const primer = new WalPrimer()
/** Journals that have committed and hold their connection open, their logs ahead of the checkpoint. */
function written(): LiveJournal[] {
  return Array.from({ length: JOURNALS }, () => {
    const id = randomUUID()
    const journal = new LiveJournal(root, id)
    journal.commit(snapshotOf(id))
    journal.checkpointWith(primer)
    return journal
  })
}
/** The host's thread's milliseconds for each journal's close, once each has closed and its log is gone. */
async function closes(journals: LiveJournal[]): Promise<number[]> {
  const closing: Array<Promise<void>> = []
  const ms = journals.map((journal) => {
    const start = performance.now()
    closing.push(journal.close())
    return performance.now() - start
  })
  await Promise.all(closing)
  for (const journal of journals) assert.equal(existsSync(`${journal.file}-wal`), false, "the last close removed its log")
  return ms
}
const summary = (ms: number[]) => {
  const sorted = [...ms].sort((left, right) => left - right)
  const total = ms.reduce((sum, each) => sum + each, 0)
  return { totalMs: Number(total.toFixed(1)), meanMs: Number((total / ms.length).toFixed(2)), maxMs: Number(sorted.at(-1)!.toFixed(2)) }
}

try {
  const before = summary(await closes(written()))
  const journals = written()
  const holdStart = performance.now()
  await Promise.all(journals.map((journal) => {
    const holding = journal.holdForClose()
    assert.ok(holding, "the worker was asked to hold every journal's file")
    return holding
  }))
  const holdWallMs = performance.now() - holdStart
  const after = summary(await closes(journals))
  console.log(JSON.stringify({ journals: JOURNALS, closeAsBefore: before, closeWorkerHolding: after, holdWallMs: Number(holdWallMs.toFixed(1)), budgetMeanMs: BUDGET_MS }))
  assert.ok(after.meanMs <= BUDGET_MS, `a close with the worker holding the file took ${after.meanMs} ms of the host's thread, over ${BUDGET_MS}`)
} finally {
  await primer.stop()
  rmSync(root, { recursive: true, force: true })
}
