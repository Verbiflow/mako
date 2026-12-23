// What a turn's changes counted again cost the host's thread (`LiveTurnChanges`): each settled count also counts earlier
// turns whose checkout has newer entries, and each count was a commit on the host's thread, 834 of a 10-Fin
// bench:host-load run's 1,093 request commits at 1.6 ms each on a busy disk. A journal of 40 finished turns takes
// `--counts` such counts, written by its own connection (as before) and handed to the journal writer (`streamed`).
// The budget holds the second to a hand-off.
//   npx tsx --tsconfig tsconfig.scripts.json scripts/bench-journal-recount.ts [--counts 400]
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { performance } from "node:perf_hooks"
import { parseArgs } from "node:util"
import type { LiveRequest, LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { TURN_CHANGES_VERSION, type TurnChanges } from "@mako/host/contracts/turn-changes"
import { JournalWriter } from "@mako/host/conversations/journal-writer"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { auditSnapshot } from "./performance-audit-fixtures.ts"

const { values } = parseArgs({ options: { counts: { type: "string", default: "400" } } })
const COUNTS = Number(values.counts)
const TURNS = 40
/** Mean milliseconds of the host's thread for a count handed to the writer. */
const BUDGET_MS = 0.3

const counted = (turn: string, through: number): TurnChanges => ({
  version: TURN_CHANGES_VERSION, state: "settled", thread: "bench-thread", turn,
  own: { files: 3, added: through, removed: 1 }, maybe: { files: 0, added: 0, removed: 0 }, others: { files: 0, added: 0, removed: 0 },
  files: Array.from({ length: 3 }, (_, index) => ({
    path: `/Users/someone/project/src/file-${index}.ts`, root: "r-1", relative: `src/file-${index}.ts`, kind: "modify" as const,
    own: { added: through, removed: 1 }, before: `sha256:${"a".repeat(64)}`, after: `sha256:${"b".repeat(64)}`, entries: { first: 1, last: through },
  })),
  more: 0, journal: "bench-journal", through, at: 1_790_000_000_000 + through,
})

const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "mako-journal-recount-"))
/** Host-thread milliseconds of each count's commit, by a journal given `writer` or none. */
async function counts(writer: JournalWriter | undefined): Promise<number[]> {
  const first = auditSnapshot(0)
  const journal = new LiveJournal(root, first.session.id)
  const requests: LiveRequest[] = Array.from({ length: TURNS }, (_, index) => {
    const id = randomUUID()
    return { id, createdAt: index, status: "completed", text: `turn ${index}`, attachments: [], changes: counted(id, 1) }
  })
  let snapshot: LiveSnapshot = { ...first, session: { ...first.session, status: "ready" }, requests, revision: first.revision + 1 }
  journal.commit(snapshot)
  if (writer) journal.writeWith(writer)
  const ms: number[] = []
  for (let count = 0; count < COUNTS; count++) {
    const previous = snapshot
    const at = count % TURNS
    const recounted = previous.requests.map((request, index) => index === at ? { ...request, changes: counted(request.id, count + 2) } : request)
    snapshot = { ...previous, requests: recounted, revision: previous.revision + 1 }
    const start = performance.now()
    journal.commit(snapshot, previous)
    ms.push(performance.now() - start)
  }
  assert.deepEqual(journal.read()?.requests, snapshot.requests, "every count is in the journal")
  if (writer) assert.ok(journal["writes"], "the counts went to the writer")
  await journal.close()
  return ms
}
const summary = (ms: number[]) => {
  const sorted = [...ms].sort((left, right) => left - right)
  const total = ms.reduce((sum, each) => sum + each, 0)
  return { totalMs: Number(total.toFixed(1)), meanMs: Number((total / ms.length).toFixed(3)), p99Ms: Number(sorted[Math.floor(sorted.length * 0.99)]!.toFixed(3)) }
}

const writer = new JournalWriter()
try {
  assert.ok(await writer.started())
  const own = summary(await counts(undefined))
  const handed = summary(await counts(writer))
  console.log(JSON.stringify({ counts: COUNTS, turns: TURNS, ownConnection: own, writer: handed, budgetMeanMs: BUDGET_MS }))
  assert.ok(handed.meanMs <= BUDGET_MS, `a count handed to the writer took ${handed.meanMs} ms of the host's thread, over ${BUDGET_MS}`)
} finally {
  await writer.stop()
  rmSync(root, { recursive: true, force: true })
}
