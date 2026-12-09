import assert from "node:assert/strict"
import { TURN_CHANGES_VERSION, type TurnChangedFile, type TurnChanges } from "@mako/host/contracts/turn-changes"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import { foldTestFiles, foldedTestWords } from "../src/lib/test-files.ts"
import { changedTurnRows, steppedTurn, turnChoices, turnStepping } from "../src/state/review-turns.ts"

/**
 * Changes, turn by turn (`review-turns.ts`, which the Review stream steps with): seven turns of a conversation on a
 * small ledger project, each changing a few files, some of them tests. "Turn 3 of 7" among the turns that changed files
 * in this repository, Earlier and Later stepping through them and stopping at either end, and test files folded out
 * of a turn's list and the Files list while the turn still counts every file.
 */
const ROOT = "/work/ledger"
const OTHER = "/work/site"
const conversation = "2b6e9d14-7c3a-4f0e-9a21-5d8c4b3e1f70"
interface Change { path: string; kind: TurnChangedFile["kind"]; added: number; removed: number }
const TURNS: { text: string; files: Change[]; root?: string }[] = [
  { text: "Add a ledger entry model", files: [
    { path: "src/ledger/entry.ts", kind: "create", added: 18, removed: 0 },
    { path: "src/ledger/entry.test.ts", kind: "create", added: 26, removed: 0 },
  ] },
  { text: "Parse amounts as integer cents", files: [
    { path: "src/ledger/money.ts", kind: "create", added: 22, removed: 0 },
    { path: "src/ledger/money.test.ts", kind: "create", added: 31, removed: 0 },
  ] },
  // A turn that changed files in another repository only: no turn of this one's.
  { text: "Fix the site's footer", root: OTHER, files: [{ path: "src/footer.ts", kind: "modify", added: 2, removed: 1 }] },
  { text: "Group entries by month for the summary", files: [
    { path: "src/ledger/summary.ts", kind: "create", added: 24, removed: 0 },
    { path: "src/ledger/entry.ts", kind: "modify", added: 4, removed: 1 },
    { path: "src/ledger/__tests__/summary.ts", kind: "create", added: 38, removed: 0 },
    { path: "tests/fixtures/march.json", kind: "create", added: 12, removed: 0 },
  ] },
  { text: "Export the summary as CSV", files: [
    { path: "src/export/csv.ts", kind: "create", added: 20, removed: 0 },
    { path: "tests/export/csv.test.ts", kind: "create", added: 17, removed: 0 },
    { path: "docs/export.md", kind: "modify", added: 6, removed: 0 },
  ] },
  // A question that changed nothing.
  { text: "What does the cache key on?", files: [] },
  { text: "Handle refunds as negative entries", files: [
    { path: "src/ledger/entry.ts", kind: "modify", added: 7, removed: 2 },
    { path: "src/ledger/money.ts", kind: "modify", added: 5, removed: 1 },
    { path: "src/ledger/entry.test.ts", kind: "modify", added: 14, removed: 0 },
  ] },
  { text: "Cache monthly totals", files: [
    { path: "src/ledger/summary.ts", kind: "modify", added: 9, removed: 3 },
    { path: "src/ledger/cache.ts", kind: "create", added: 15, removed: 0 },
  ] },
  { text: "Write the release note", files: [{ path: "CHANGELOG.md", kind: "modify", added: 5, removed: 0 }] },
]

const ref = (fill: string) => `sha256:${fill.repeat(64)}`
const requestId = (index: number) => `2b6e9d14-${String(index).padStart(4, "0")}-4f0e-9a21-5d8c4b3e1f70`
const requests: LiveRequest[] = TURNS.map((turn, index) => {
  const root = turn.root ?? ROOT
  const files = [...turn.files].sort((a, b) => a.path.localeCompare(b.path)).map((file, at): TurnChangedFile => ({
    path: `${root}/${file.path}`, root: `r-${root}`, relative: file.path, kind: file.kind,
    own: { added: file.added, removed: file.removed },
    before: file.kind === "create" ? null : ref(String.fromCharCode(97 + at)), after: ref(String.fromCharCode(101 + at)),
    entries: { first: 100 * index + at, last: 100 * index + at + 4 },
  }))
  const changes: TurnChanges = {
    version: TURN_CHANGES_VERSION, state: "settled", thread: "fixture-thread", turn: requestId(index),
    own: { files: files.length, added: turn.files.reduce((sum, file) => sum + file.added, 0), removed: turn.files.reduce((sum, file) => sum + file.removed, 0) },
    maybe: { files: 0, added: 0, removed: 0 }, others: { files: 0, added: 0, removed: 0 },
    files, more: 0, journal: "9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f", through: 100 * index + 50, at: 1_700_000_000_000 + index * 600_000,
  }
  return { id: requestId(index), text: turn.text, attachments: [], status: "completed", changes }
})

const turns = turnChoices(changedTurnRows(conversation, requests, ROOT))
assert.deepEqual(turns.map((turn) => [turn.number, turn.scope.prompt]), [
  [7, "Write the release note"],
  [6, "Cache monthly totals"],
  [5, "Handle refunds as negative entries"],
  [4, "Export the summary as CSV"],
  [3, "Group entries by month for the summary"],
  [2, "Parse amounts as integer cents"],
  [1, "Add a ledger entry model"],
], "newest first, numbered among the turns that changed files here; another repository's turn and one that changed nothing aren't among them")
assert.ok(turns.every((turn) => turn.scope.kind === "turn" && turn.scope.conversation === conversation))
const third = turns.findIndex((turn) => turn.number === 3)
assert.deepEqual(turns[third]!.files, 4, "turn 3 counts every file it changed, its tests included")
assert.deepEqual([turns[third]!.added, turns[third]!.removed], [78, 1])
assert.deepEqual(turnChoices(changedTurnRows(conversation, requests, OTHER)).map((turn) => [turn.number, turn.scope.prompt]), [[1, "Fix the site's footer"]], "the other repository numbers its own")
assert.deepEqual(turnChoices(""), [], "no turns, nothing to step through")

// "Turn 3 of 7", between Earlier and Later.
assert.deepEqual(turnStepping(3, 7), { words: "Turn 3 of 7", earlier: true, later: true })
assert.deepEqual(turnStepping(1, 7), { words: "Turn 1 of 7", earlier: false, later: true }, "Earlier is off on the first turn")
assert.deepEqual(turnStepping(7, 7), { words: "Turn 7 of 7", earlier: true, later: false }, "Later is off on the last")

// The steps: Later goes to turn 4, Earlier back down to the first, and nothing before it.
const step = (from: number, by: 1 | -1) => steppedTurn(turns, turns.findIndex((turn) => turn.number === from), by)?.number
assert.equal(step(3, 1), 4)
assert.equal(step(4, -1), 3)
assert.deepEqual([4, 3, 2].map((from) => step(from, -1)), [3, 2, 1])
assert.equal(step(1, -1), undefined, "nothing before the first turn")
assert.equal(step(7, 1), undefined, "nothing after the last")
assert.equal(steppedTurn(turns, -1, -1)?.number, 7, "from another scope, Earlier is the last turn")
assert.equal(steppedTurn(turns, -1, 1), undefined, "and Later goes nowhere")

// Test files folded out of a turn's list: one quiet line counting them, the turn's count unchanged.
const listed = (index: number) => [...TURNS.filter((turn) => !turn.root && turn.files.length)[index]!.files].map((file) => ({ path: file.path })).sort((a, b) => a.path.localeCompare(b.path))
const first = foldTestFiles(listed(0), true)
assert.deepEqual(first.shown.map((file) => file.path), ["src/ledger/entry.ts"])
assert.equal(foldedTestWords(first.folded), "1 test file folded")
const grouped = foldTestFiles(listed(2), true)
assert.deepEqual(grouped.shown.map((file) => file.path), ["src/ledger/entry.ts", "src/ledger/summary.ts"], "the fixtures folder and __tests__ fold too")
assert.equal(foldedTestWords(grouped.folded), "2 test files folded")
assert.deepEqual(foldTestFiles(listed(2), false).shown.map((file) => file.path), ["src/ledger/__tests__/summary.ts", "src/ledger/entry.ts", "src/ledger/summary.ts", "tests/fixtures/march.json"], "Show lists them again")

// The Files list on what isn't committed (the last three turns that changed files here), folded the same way.
const uncommitted = new Map<string, { path: string }>()
for (const turn of TURNS.slice(4)) for (const file of turn.files) uncommitted.set(file.path, { path: file.path })
assert.equal(uncommitted.size, 9)
const files = foldTestFiles([...uncommitted.values()], true)
assert.equal(files.shown.length, 7)
assert.equal(files.folded, 2)
assert.ok(!files.shown.some((file) => file.path === "tests/export/csv.test.ts" || file.path === "src/ledger/entry.test.ts"), JSON.stringify(files.shown))

console.log("Review turns: Turn 3 of 7 among this repository's turns, steps stop at either end, tests fold while the turn counts them")
