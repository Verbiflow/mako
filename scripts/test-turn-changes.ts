import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TurnChanges as TurnChangesView } from "../src/components/transcript/turn-changes.tsx"
import { TranscriptSourceContext } from "../src/components/transcript/source-context.ts"
import { acpStore, type LiveAcpConversation } from "../src/state/acp.ts"
import { RunSnapshotsSchema } from "@mako/host/contracts/workspace-snapshots"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { LiveRequest, LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { TURN_CHANGES_VERSION, type TurnChanges } from "@mako/host/contracts/turn-changes"
import { LiveJournal, LiveRequestSchema } from "@mako/host/conversations/live-journal"
import { residentOf } from "@mako/host/conversations/live-runtime"
import { LiveTurnChanges, type TurnLedger } from "@mako/host/conversations/live-turn-changes"
import { changeCounts } from "../src/state/thread-changes.ts"
import { recordedTurnChanges, turnChangeSummary, turnChangeWords, UNSURE_LABEL, unsureWords } from "../src/lib/turn-changes.ts"
import { clearReviewHighlightKeys } from "../src/lib/review-highlight-keys.ts"
import { diffQueue, type ReviewRead } from "../src/lib/review-diffs.ts"
import type { GitDiff } from "../src/lib/types.ts"
import type { TurnFileWriters } from "@mako/host/contracts/turn-review"
import { writerLabel } from "../src/lib/turn-writers.ts"
import { undoneWords } from "../src/lib/turn-undone.ts"
import { requestedTurn, type TurnReviewRequest } from "../src/state/review-scope.ts"

// A timeout remains stored for rewind, with no unsolicited transcript note.
const timedOutPoint = RunSnapshotsSchema.parse({ before: { kind: "unavailable", reason: "still waiting", timedOut: true } }).before

// The line's words carry their noun, one file or many.
assert.equal(turnChangeWords(1), "Changed a file")
assert.equal(turnChangeWords(4), "Changed 4 files")
assert.equal(turnChangeWords(1200), "Changed 1,200 files")

// Counts sum over the files that report one; a binary file adds to the files only.
assert.deepEqual(
  turnChangeSummary([
    { insertions: 12, deletions: 9 },
    { insertions: 41, deletions: 3 },
    { insertions: null, deletions: null },
  ]),
  { files: 3, insertions: 53, deletions: 12, unsure: { lines: 0, files: 0 }, settling: false }
)
assert.deepEqual(turnChangeSummary([{ insertions: 5, deletions: null }]), { files: 1, insertions: 5, deletions: null, unsure: { lines: 0, files: 0 }, settling: false })
assert.deepEqual(turnChangeSummary([{ insertions: null, deletions: null }]), { files: 1, insertions: null, deletions: null, unsure: { lines: 0, files: 0 }, settling: false })
assert.deepEqual(turnChangeSummary([]), { files: 0, insertions: null, deletions: null, unsure: { lines: 0, files: 0 }, settling: false })

// A requested turn is the scope only in the repository its checkpoints saved.
const request: TurnReviewRequest = { workspace: "/repo", turn: { kind: "turn", conversation: "c", requestId: "r", prompt: "Fix it" } }
assert.equal(requestedTurn(request, "/repo"), request.turn)
assert.equal(requestedTurn(request, "/other"), null)
assert.equal(requestedTurn(null, "/repo"), null)


// ---------------------------------------------------------------------------
// The line from the request's own record, live and reopened alike.

const summary: TurnChanges = {
  version: TURN_CHANGES_VERSION,
  state: "settled",
  thread: "T1",
  turn: "9b2f6c1e-5d4a-4e3b-8c2d-1a0b9c8d7e6f",
  own: { files: 2, added: 14, removed: 3 },
  maybe: { files: 1, added: 2, removed: 0 },
  others: { files: 0, added: 0, removed: 0 },
  files: [
    { path: "/repo/src/a.ts", root: "r-1", relative: "src/a.ts", kind: "modify", own: { added: 12, removed: 3 }, before: `sha256:${"a".repeat(64)}`, after: `sha256:${"b".repeat(64)}`, entries: { first: 4, last: 9 } },
    { path: "/repo/src/b.ts", root: "r-1", relative: "src/b.ts", kind: "create", own: { added: 2, removed: 0 }, before: null, after: `sha256:${"c".repeat(64)}`, entries: { first: 5, last: 5 } },
    { path: "/repo/notes.md", root: "r-1", relative: "notes.md", kind: "modify", maybe: { added: 2, removed: 0 }, before: `sha256:${"d".repeat(64)}`, after: `sha256:${"e".repeat(64)}`, entries: { first: 7, last: 7 } },
  ],
  more: 0,
  journal: "5f1e2d3c-4b5a-4968-8776-655443322110",
  through: 9,
  at: 1_790_000_000_000,
}
// The agent's own files and lines; what is not sure whose is counted apart.
assert.deepEqual(recordedTurnChanges(summary), { files: 2, insertions: 14, deletions: 3, unsure: { lines: 2, files: 0 }, settling: false })
// Changes › Turn in the turn's repository reads the same as the line under the answer.
assert.deepEqual(recordedTurnChanges(summary, "/repo"), recordedTurnChanges(summary), "one count, the header's and the line's")
// A turn across two repositories: each one's header counts its own files, and the two add up to the line.
const across: TurnChanges = {
  ...summary,
  own: { files: 3, added: 15, removed: 3 },
  files: [...summary.files, { path: "/api/x.ts", root: "r-2", relative: "x.ts", kind: "modify", own: { added: 1, removed: 0 }, maybe: { added: 0, removed: 1 }, before: `sha256:${"f".repeat(64)}`, after: `sha256:${"0".repeat(64)}`, entries: { first: 8, last: 8 } }],
  maybe: { files: 2, added: 2, removed: 1 },
}
assert.deepEqual(recordedTurnChanges(across, "/repo"), { files: 2, insertions: 14, deletions: 3, unsure: { lines: 2, files: 0 }, settling: false })
assert.deepEqual(recordedTurnChanges(across, "/api"), { files: 1, insertions: 1, deletions: 0, unsure: { lines: 1, files: 0 }, settling: false })
assert.equal(recordedTurnChanges({ version: TURN_CHANGES_VERSION, state: "pending" }), undefined, "nothing drawn while the count is on its way")
assert.equal(recordedTurnChanges(undefined), undefined, "a turn from before the record falls back to its checkpoints")
assert.equal(recordedTurnChanges({ ...summary, state: "settling" })?.settling, true)
// One name for it everywhere: the line, the header, the writer rows.
assert.equal(unsureWords({ lines: 2, files: 0 }), "2 lines not sure whose")
assert.equal(unsureWords({ lines: 1, files: 0 }), "1 line not sure whose")
assert.equal(unsureWords({ lines: 0, files: 1 }), "1 file not sure whose", "a picture counts whole")
assert.equal(unsureWords({ lines: 3, files: 2 }), "3 lines and 2 files not sure whose")
// A picture the turn may or may not have made counts as a file, never as no lines.
const picture: TurnChanges = { ...summary, maybe: { files: 1, added: 0, removed: 0 }, files: [...summary.files.slice(0, 2), { path: "/repo/shot.png", root: "r-1", relative: "shot.png", kind: "create", maybe: null, before: null, after: `sha256:${"9".repeat(64)}`, entries: { first: 8, last: 8 } }] }
assert.deepEqual(recordedTurnChanges(picture)?.unsure, { lines: 0, files: 1 })
assert.equal(writerLabel({ writer: "maybe" }), UNSURE_LABEL)
assert.match(undoneWords({ at: 1_790_000_000_000, scope: "turn", files: 2, left: 1, backup: "refs/mako/moves/x" }), /^Undone at .+: this turn's lines came out of 2 files\. 1 stretch someone had edited since was left as it was\. The checkout from before is kept as refs\/mako\/moves\/x\.$/)

// The record as the conversation's journal keeps it is the record the live line drew: reopened, the line is the same.
const root = mkdtempSync(join(tmpdir(), "mako-turn-changes-"))
const id = "c0ffee00-1234-4abc-8def-0123456789ab"
const snapshotOf = (requests: LiveRequest[]): LiveSnapshot => ({
  session: { connection: "connected", id, harness: "claude", cwd: "/repo", status: "ready", modes: [], currentMode: null, configOptions: [] },
  revision: 1,
  createdAt: 1_790_000_000_000,
  blocks: [],
  base: null,
  permissions: [],
  requests,
})
const drawTurn = (request: LiveRequest, streaming: boolean) => {
  const conversation: LiveAcpConversation = {
    key: id, draftKey: id, kind: "live", harness: "claude", cwd: "/repo", blocks: [], queued: [], hiddenUserPrompt: null,
    createdAt: 1, updatedAt: 1, permission: null, sending: false, canceling: false,
    session: snapshotOf([request]).session, requests: [request],
    control: { activeBindingId: id, bindings: [], merges: [], transfers: [], actions: [] },
  }
  acpStore.set({ activeKey: id, conversations: { [id]: conversation } })
  return renderToStaticMarkup(createElement(TranscriptSourceContext.Provider, { value: { liveId: id } }, createElement(TurnChangesView, { requestId: request.id, streaming })))
}
const live: LiveRequest = { id: summary.turn, text: "Add b.ts", attachments: [], status: "completed", changes: summary, snapshots: { before: timedOutPoint } }
for (const streaming of [true, false]) {
  const drawn = drawTurn(live, streaming)
  assert.doesNotMatch(drawn, /data-turn-rewind-unavailable|No rewind point/)
  if (!streaming) assert.match(drawn, /Changed 2 files/, "attributed changes remain visible")
}
try {
  const journal = new LiveJournal(root, id)
  journal.commit(snapshotOf([live]))
  await journal.close()
  const reopened = new LiveJournal(root, id)
  const saved = reopened.read()?.requests[0]
  await reopened.close()
  assert.deepEqual(saved?.changes, summary, "stored whole")
  assert.deepEqual(saved?.snapshots?.before, timedOutPoint, "rewind unavailability survives journal reload")
  assert.ok(saved)
  assert.doesNotMatch(drawTurn(saved, false), /data-turn-rewind-unavailable|No rewind point/, "reopening does not show a timeout note")
  assert.deepEqual(recordedTurnChanges(saved?.changes), recordedTurnChanges(live.changes), "the reopened line is the live one")
  // An undo is kept on the request beside its record, and reads back the same.
  const undone = { at: 1_790_000_100_000, scope: "turn" as const, files: 1, left: 0, backup: "refs/mako/moves/undo" }
  const keptRoot = mkdtempSync(join(tmpdir(), "mako-turn-undone-"))
  const kept = new LiveJournal(keptRoot, id)
  kept.commit(snapshotOf([{ ...live, undone }]))
  await kept.close()
  const again = new LiveJournal(keptRoot, id)
  assert.deepEqual(again.read()?.requests[0]?.undone, undone, "the undo survives a reopen")
  await again.close()
  rmSync(keptRoot, { recursive: true, force: true })
  assert.equal(LiveRequestSchema.parse({ ...live, undone: { at: "soon" } }).undone, undefined, "an undo this build can't read is dropped")
  // A record of a version this build doesn't read is dropped, never misread.
  assert.equal(LiveRequestSchema.parse({ ...live, changes: { ...summary, version: 99 } }).changes, undefined)
} finally {
  rmSync(root, { recursive: true, force: true })
}

// Counting: pending as the turn ends, settling once the journal has every change heard, settled once it settles them.
{
  const counted: TurnChanges[] = []
  let settledYet = false
  let barrier = Promise.resolve()
  const ledger: TurnLedger = {
    placement: () => ({ thread: "T1", session: "S1" }),
    flushed: () => barrier,
    countTurn: async (thread, turn, state) => ({ ...summary, thread, turn, state }),
    settledThrough: () => settledYet,
    counted: (record) => counted.push(record),
    turnsChangedAfter: () => new Map(),
    settleMs: 20,
  }
  const scratch = mkdtempSync(join(tmpdir(), "mako-turn-counting-"))
  const journal = new LiveJournal(scratch, id)
  const request: LiveRequest = { id: summary.turn, text: "Add b.ts", attachments: [], status: "completed" }
  const resident = residentOf(snapshotOf([request]), journal)
  let flushes = 0
  const counts = new LiveTurnChanges({ ledger: () => ledger, flush: () => void flushes++ })
  const state = () => resident.snapshot.requests[0]!.changes?.state
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.ok(done())
  }
  counts.ended(resident, request.id)
  assert.equal(state(), "pending")
  assert.equal(resident.counting, 1, "kept in memory while its count is due")
  await until(() => state() === "settling")
  // The journal hasn't settled the turn's changes yet: the count waits.
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(state(), "settling")
  settledYet = true
  await until(() => state() === "settled")
  assert.equal(resident.counting, 0)
  assert.deepEqual(counted.map((record) => [record.turn, record.state]), [[summary.turn, "settled"]], "kept beside the entries for changes made")
  assert.ok(flushes >= 3)
  // A conversation reopened with a count still due is counted when it loads.
  const loaded = residentOf(snapshotOf([{ ...request, changes: { ...summary, state: "settling" } }]), journal)
  counts.loaded(loaded)
  await until(() => loaded.snapshot.requests[0]!.changes?.state === "settled")
  // A turn that ended before the journal opened stays due, and is counted once it opens (`journalOpened`).
  let open: TurnLedger | undefined
  const early = new LiveTurnChanges({ ledger: () => open, flush: () => void flushes++ })
  const before = residentOf(snapshotOf([{ ...request }]), journal)
  early.ended(before, request.id)
  assert.equal(before.snapshot.requests[0]!.changes?.state, "pending")
  assert.equal(before.counting ?? 0, 0, "nothing to wait on while the journal is closed")
  open = ledger
  early.loaded(before)
  await until(() => before.snapshot.requests[0]!.changes?.state === "settled")
  // New shell work heard after the first count must finish before the final count is committed.
  settledYet = false
  const late = residentOf(snapshotOf([{ ...request }]), journal)
  counts.ended(late, request.id)
  await until(() => late.snapshot.requests[0]!.changes?.state === "settling")
  const release = Promise.withResolvers<void>()
  barrier = release.promise
  settledYet = true
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(late.snapshot.requests[0]!.changes?.state, "settling", "the final count must recheck the shell delivery barrier")
  release.resolve()
  await until(() => late.snapshot.requests[0]!.changes?.state === "settled")
  await journal.close()
  rmSync(scratch, { recursive: true, force: true })
}

// "Changes made" says paths outside the checkouts were touched only when the Thread's calls named them.
{
  const thread = { files: { created: 0, changed: 2, deleted: 0, renamed: 0 }, lines: { added: 4, removed: 2 }, commands: 0, maybe: 0 }
  assert.equal(changeCounts({ ...thread, outside: { named: 0, maybe: 5 } })?.outside, 0, "five paths that only changed while it ran aren't its")
  assert.equal(changeCounts({ ...thread, outside: { named: 2, maybe: 5 } })?.outside, 2)
}

console.log("turn changes record: ok")

// A refreshed status can reach the same mounted header before its very first read returns.
const path = "app.ts"
const body = (contents: string): GitDiff => ({
  path, binary: false, oldFile: { name: path, contents: "before\n" }, newFile: { name: path, contents },
})
const shared: TurnFileWriters = { path, body: "journal", runs: [{ side: "additions", start: 1, length: 1, writer: "person" }] }
const afterReads = () => new Promise<void>((resolve) => setImmediate(resolve))

// A hit saves parsing only. Every status must read the path again, even if the counts are identical.
{
  const visible: ReviewRead[] = []
  const queue = diffQueue((_, read) => visible.push(read))
  let calls = 0
  async function refresh(diff: GitDiff, writers?: TurnFileWriters) {
    const revision = Symbol()
    const before = calls
    queue.use(revision, async () => { calls++; return diff }, async () => writers ?? null)
    queue.need(diff.path)
    await afterReads()
    assert.equal(calls, before + 1)
    const read = visible.at(-1)!
    assert.equal(read.revision, revision)
    return read.loaded
  }
  const text = body("after")
  const first = await refresh(text, shared)
  assert.equal(first.kind, "diff")
  assert.ok(visible.at(-1)?.writers)
  const other = { ...body("after"), path: "other.ts" }
  const second = await refresh(other)
  assert.notEqual(second, first)
  assert.equal(await refresh(other), second)
  assert.equal(await refresh(body("after")), first)
  assert.equal(visible.at(-1)?.writers, undefined)
  assert.ok(text.newFile)
  text.newFile.contents = "later"
  const changed = await refresh(text)
  assert.equal(changed.kind, "diff")
  assert.equal(changed.fileDiff.additionLines.join(""), "later")
  assert.notEqual(changed, first)
  text.newFile.name = "renamed.ts"
  const renamed = await refresh(text)
  assert.equal(renamed.kind, "diff")
  assert.notEqual(renamed, changed)
  assert.notEqual(renamed.fileDiff.cacheKey, changed.fileDiff.cacheKey)
  assert.ok(text.oldFile)
  text.oldFile.contents = "older!\n"
  assert.notEqual(await refresh(text), renamed)
  const deletion: GitDiff = { path, binary: false, oldFile: text.oldFile, newFile: null }
  const deleted = await refresh(deletion)
  assert.equal(await refresh(deletion), deleted)
  assert.notEqual(await refresh({ ...deletion, newFile: { name: path, contents: "" } }), deleted)
  const patch = (line: string, limited = false): GitDiff => ({
    path, binary: false, oldFile: null, newFile: null,
    preview: { kind: "patch", limited, contents: `diff --git a/app.ts b/app.ts\n--- a/app.ts\n+++ b/app.ts\n@@ -1 +1 @@\n-old\n+${line}\n` },
  })
  const parsed = await refresh(patch("one"))
  assert.equal(parsed.kind, "diff")
  assert.equal(await refresh(patch("one")), parsed)
  assert.notEqual(await refresh(patch("one", true)), parsed)
  const replaced = await refresh(patch("two", true))
  assert.equal(replaced.kind, "diff")
  assert.equal(replaced.fileDiff.additionLines.join(""), "two\n")
  assert.equal((await refresh({ ...deletion, binary: true })).kind, "binary")
  assert.notEqual(await refresh(patch("two", true)), replaced)
  const restored = await refresh(body("after"))
  queue.use(Symbol(), async () => { throw new Error("no longer available") })
  queue.need(path)
  await afterReads()
  assert.deepEqual(visible.at(-1)?.loaded, { kind: "unavailable", reason: "no longer available" })
  const retried = await refresh(body("after"))
  assert.notEqual(retried, restored)
  queue.close()
  const reopened = await refresh(body("after"))
  assert.notEqual(reopened, retried)
  assert.equal(reopened.kind, "diff")
  assert.equal(reopened.fileDiff.cacheKey, first.fileDiff.cacheKey, "only the highlight key survives reopening")
  queue.close()
  clearReviewHighlightKeys()
  const cold = await refresh(body("after"))
  assert.equal(cold.kind, "diff")
  assert.notEqual(cold.fileDiff.cacheKey, reopened.fileDiff.cacheKey)
  for (let index = 0; index < 16; index++) await refresh({ ...body("after"), path: String(index) })
  const evicted = await refresh(body("after"))
  assert.equal(evicted.kind, "diff")
  assert.notEqual(evicted, cold)
  assert.notEqual(evicted.fileDiff.cacheKey, cold.fileDiff.cacheKey)
  const large = body("x".repeat(140_000))
  assert.notEqual(await refresh(large), await refresh(large))
  queue.close()
}

for (const fails of [false, true]) {
  const first = Promise.withResolvers<GitDiff>()
  const calls: number[] = []
  const visible: ReviewRead[] = []
  const queue = diffQueue((_, read) => visible.push(read))
  queue.use(Symbol(), () => first.promise)
  queue.need(path)
  for (let i = 1; i <= 4; i++) {
    queue.use(Symbol(), async () => { calls.push(i); return body(String(i)) })
    queue.need(path)
    queue.need(path)
  }
  assert.deepEqual(calls, [])
  if (fails) first.reject(new Error("obsolete"))
  else first.resolve(body("obsolete"))
  await afterReads()
  assert.deepEqual(calls, [4])
  assert.equal(visible.length, 1)
  assert.equal(visible[0]?.loaded.kind, "diff")
}

for (const outcome of ["shared", "failed", "closed", "replaced", "wrong file"]) {
  const notes = Promise.withResolvers<TurnFileWriters>()
  const visible: ReviewRead[] = []
  const queue = diffQueue((_, read) => visible.push(read))
  queue.use(Symbol(), async () => body("after"), () => notes.promise)
  queue.need(path)
  await afterReads()
  assert.equal(visible.length, 1, "the body is readable before its writers")
  const content = visible[0]!.loaded
  assert.equal(content.kind, "diff")
  if (outcome === "closed") queue.close()
  if (outcome === "replaced") {
    queue.use(Symbol(), async () => body("newer"))
    queue.need(path)
  }
  if (outcome === "failed") notes.reject(new Error("writers unavailable"))
  else notes.resolve(outcome === "wrong file" ? { ...shared, path: "other.ts" } : shared)
  await afterReads()
  if (outcome === "shared") {
    assert.equal(visible[1]?.loaded, content, "attribution preserves the diff and its Viewed signature")
    assert.equal(visible[1]?.writers?.get("additions:1")?.writer, "person")
  } else if (outcome === "replaced") {
    const latest = visible[1]!.loaded
    assert.equal(latest.kind, "diff")
    assert.notEqual(content.signature, latest.signature)
    assert.ok(visible.every((read) => !read.writers))
  } else assert.equal(visible.length, 1)
}

{
  const gate = Promise.withResolvers<GitDiff>()
  const calls: string[] = []
  const queue = diffQueue(() => assert.fail("a closed review received an answer"))
  queue.use(Symbol(), (file) => { calls.push(file); return gate.promise })
  for (const file of ["a", "b", "c", "d", "e"]) queue.need(file)
  queue.drop("e")
  queue.use(Symbol(), async () => body("removed"))
  queue.need("a")
  queue.drop("a")
  assert.deepEqual(calls, ["a", "b", "c", "d"])
  gate.resolve(body("obsolete"))
  await afterReads()
  queue.close()
}
console.log("ok  Review refreshes the newest body and late writers leave it intact")

// Compare raw changed lines, including their terminators. A later duplicate must retract both ends.
{
  const { parseDiffFromFile, getSingularPatch } = await import("@pierre/diffs")
  const { matchIndex, reviewMatches } = await import("../src/lib/review-matches.ts")
  function finish<T>(steps: Generator<void, T>): T {
    let next = steps.next()
    while (!next.done) next = steps.next()
    return next.value
  }
  const code = [
    "export function formatPrice(order: Order) {",
    "  const subtotal = order.subtotal",
    "  const currency = order.currency",
    "  return displayPrice(subtotal, currency)",
    "}", "",
  ].join("\n")
  const file = (contents: string) => ({ name: "file.ts", contents })
  const removed = (text: string) => parseDiffFromFile(file(text), null)
  const added = (text: string) => parseDiffFromFile(null, file(text))
  const index = matchIndex()
  finish(index.add("price.ts", added("// region\n" + code)))
  finish(index.add("order.ts", removed(code)))
  const results = finish(index.results())
  const forward = results?.get("order.ts")?.[0]
  const reverse = results?.get("price.ts")?.[0]
  assert.deepEqual(forward?.there, { path: "price.ts", side: "additions", start: 2 })
  assert.deepEqual(reverse?.there, { path: "order.ts", side: "deletions", start: 1 })
  assert.equal(forward?.length, 5)
  finish(index.add("copy.ts", added(code)))
  assert.equal(finish(index.results())?.size, 0)
  const patch = getSingularPatch("diff --git a/order.ts b/order.ts\n--- a/order.ts\n+++ b/order.ts\n@@ -49,5 +48,0 @@\n-" + code.trimEnd().replaceAll("\n", "\n-") + "\n")
  const partial = matchIndex()
  finish(partial.add("order.ts", patch))
  finish(partial.add("price.ts", added(code)))
  assert.equal(finish(partial.results())?.get("price.ts")?.[0]?.there.start, 49)
  for (const [a, b, name] of [
    [code, code.replaceAll("\n", "\r\n"), "price.ts"],
    [code, code, "order.ts"],
    [code, code, "price.generated.ts"],
    [code, "// Code generated. Do not edit.\n" + code, "price.ts"],
    [code, code + code, "price.ts"],
    [code, code.split("\n").slice(0, 3).join("\n"), "price.ts"],
    [code, code.replace("order.currency", "other.currency"), "price.ts"],
    [code, code.replace("formatPrice", "formatTax"), "price.ts"],
    ...["// a comment that people repeat\n".repeat(9), "import {\n  originalFirstHelper,\n  originalSecondHelper,\n  originalThirdHelper,\n} from 'example'\n"].map((text) => [text, text, "price.ts"]),
  ]) {
    assert.ok(a && b && name)
    const candidate = matchIndex()
    finish(candidate.add("order.ts", removed(a)))
    finish(candidate.add(name, added(b)))
    assert.equal(finish(candidate.results())?.size ?? 0, 0, name)
  }
  const jobs = new Set<() => void>()
  const live = reviewMatches((run) => {
    jobs.add(run)
    return () => { jobs.delete(run) }
  })
  const revision = Symbol()
  const next = Symbol()
  live.reset(revision)
  live.add(revision, "order.ts", removed(code))
  live.add(revision, "price.ts", added(code))
  assert.equal(jobs.size, 1, "previews share one deferred job")
  assert.equal(live.get(revision, "order.ts"), undefined)
  live.reset(next)
  live.add(revision, "other.ts", added(code))
  assert.equal(jobs.size, 0, "a new revision retires queued and late work")
  live.add(next, "price.ts", added(code))
  live.add(next, "order.ts", removed(code))
  for (const job of jobs) {
    jobs.delete(job)
    job()
  }
  assert.equal(live.get(next, "order.ts")?.length, 1)
  assert.equal(live.get(revision, "order.ts"), undefined)
  const blank = added(" ")
  for (let i = 0; i < 511; i++) live.add(next, i + ".ts", blank)
  assert.equal(jobs.size, 0)
  assert.equal(live.get(next, "order.ts"), undefined, "the preview cap releases both links")
  finish(index.add("too-many.ts", added("x\n".repeat(20_001))))
  assert.ok(index.exhausted())
  assert.equal(finish(index.results())?.size, 0)
}
console.log("ok  Exact matches in both directions, patch positions, ambiguous and generated lines, limits")
