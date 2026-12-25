import assert from "node:assert/strict"
import { z } from "zod"
import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { join } from "node:path"
import type { Entry } from "@mako/sessions/entries"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { ColdJournal, LiveJournal, buildTurnIndex, coldScan, journalIndexes, type ReplyIndexBuild } from "@mako/host/conversations/live-journal"
import { JournalReaders } from "@mako/host/conversations/journal-readers"
import { StoppableWorker } from "@mako/host/base/worker-stop"
import { DatabaseSync } from "node:sqlite"
import { JournalReclaims } from "@mako/host/conversations/journal-reclaim"
import { NativeAgentSchema } from "@mako/host/contracts/native-agents"
import { HistoryVersions, arrayBlocks, historyPage } from "@mako/host/contracts/history-pages"
import { HISTORY_VIEW_EXPIRED, type LiveHistoryChunk, type LiveHistoryPage, type LiveHistoryRead } from "@mako/host/contracts/live-history"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { ThreadPage } from "@mako/sessions"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

/**
 * A window reads a conversation no host holds in memory where its journal lies (`ColdJournal`): the same pages a
 * conversation in memory gives, from rows held as they were when the view opened, and the conversation is never read
 * in for it. Reading it in lets the cold views go; a journal its last host left running is read in as before.
 */
const harness = "test-provider"
/** What a test reads of an ask a journal reader is posted: a reply index build's. */
const AskSeenSchema = z.object({ path: z.string(), replies: z.literal(true).optional() })
const root = mkdtempSync(join(tmpdir(), "mako-cold-history-"))
const host = join(root, "host")
const requestId = (turn: number) => `00000000-0000-4000-8000-${turn.toString(16).padStart(12, "0")}`
const words = (n: number, chars: number) => `${n} `.repeat(Math.ceil(chars / `${n} `.length)).slice(0, chars)

/** A long conversation's blocks: prompts (one steering), a provider's own turn, thinking, calls with long output, replies. */
function blocksOf(turns: number): Entry[] {
  const blocks: Entry[] = []
  for (let turn = 0; turn < turns; turn++) {
    if (turn % 9 === 4) blocks.push({ type: "provider-turn", id: `pt-${turn}`, reason: "Its agent finished" })
    else blocks.push({ type: "user", id: `u-${turn}`, text: `Ask ${turn}`, requestId: requestId(turn) })
    blocks.push({ type: "thinking", id: `th-${turn}`, text: words(turn, 300) })
    blocks.push({ type: "tool", id: `call-${turn}`, name: "Bash", status: "completed", input: JSON.stringify({ command: `ls ${turn}` }), output: words(turn, turn % 5 ? 900 : 12_000) })
    if (turn % 7 === 3) blocks.push({ type: "user", id: `s-${turn}`, text: `Also ${turn}`, requestId: requestId(10_000 + turn), steeringFor: requestId(turn) })
    blocks.push({ type: "text", id: `t-${turn}`, text: words(turn, 500) })
  }
  return blocks
}

function snapshotOf(id: string, blocks: Entry[], status: LiveSnapshot["session"]["status"] = "ready", control?: LiveSnapshot["control"]): LiveSnapshot {
  const turns = blocks.filter((block) => block.type === "user" && block.requestId && !("steeringFor" in block && block.steeringFor))
  return {
    session: { id, harness, nativeId: `native-${id}`, cwd: root, title: "A long Fin", status, connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
    revision: 1, createdAt: 1, base: null, blocks, permissions: [], ...control && { control },
    requests: turns.map((block) => ({ id: block.type === "user" ? block.requestId! : "", text: "Ask", attachments: [], status: "completed" as const, createdAt: 1 })),
  }
}

/** Writes a journal as a host leaves it, then grows its last reply, so the journal keeps that as an append. */
function writeJournal(id: string, blocks: Entry[], status?: LiveSnapshot["session"]["status"], control?: LiveSnapshot["control"]): void {
  const journal = new LiveJournal(host, id)
  const first = snapshotOf(id, blocks, status, control)
  journal.commit(first)
  const last = blocks.at(-1)!
  const grown = last.type === "text" ? { ...last, text: `${last.text} and the end of it.` } : last
  journal.commit({ ...first, revision: 2, blocks: [...blocks.slice(0, -1), grown] }, first)
  journal.close()
}

async function read<T>(reader: LiveHistoryReader, live: LiveConversations, id: string, input: LiveHistoryRead): Promise<T> {
  let part: LiveHistoryChunk = await reader.read(id, input, () => live.refreshedSnapshot(id), passive => live.coldView(id, { passive }))
  const pieces = [part.data]
  while (part.next !== null) {
    part = await reader.read(id, { kind: "part", record: part.record, offset: part.next }, () => live.refreshedSnapshot(id))
    pieces.push(part.data)
  }
  // SAFETY: a history read's parts are the JSON of the typed value the reader answered.
  return JSON.parse(pieces.join("")) as T
}

/** A page as a window reads it, as JSON: its entries without the versions each reader numbers its own way. */
// SAFETY: these are entries, read back from their own JSON as a window reads them.
const unversioned = (entries: readonly Entry[]) => (JSON.parse(JSON.stringify(entries)) as Entry[]).map((entry) => {
  if (entry.type !== "tool" || !entry.historyVersion) return entry
  const { historyVersion: _version, ...rest } = entry
  return rest
})

const driver: ProviderLiveDriver = {
  ...noCapabilities,
  resume: fixtureResume(),
  approvalEvidence: { kind: "submission-only", reason: "fixture" },
  launchEnvironment: { kind: "unavailable", reason: "fixture" },
  nativeIdentity: { kind: "unavailable", reason: "fixture" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  planning: { via: "setting", option: "plan", proposal: "fixture", feedback: { kind: "next-message", reason: "fixture" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "fixture" },
  turnRecovery: { kind: "manual", reason: "fixture" },
  provider: harness,
  available: () => true,
  start: async () => { throw new Error("no session starts here") },
  prompt: async () => {}, permission: async () => {}, cancel: async () => {}, close: () => {}, setMode: async () => {},
}

const quiet = "00000000-0000-4000-9000-000000000001"
const running = "00000000-0000-4000-9000-000000000002"
const blocks = blocksOf(240)
writeJournal(quiet, blocks)
writeJournal(running, blocksOf(12), "running")
// A journal that dropped most of what it held: its close would compact it.
const shrunk = "00000000-0000-4000-9000-000000000009"
{
  const journal = new LiveJournal(host, shrunk)
  const big = blocksOf(1200)
  const full = snapshotOf(shrunk, big)
  journal.commit(full)
  const kept = big.slice(0, 40)
  journal.commit({ ...snapshotOf(shrunk, kept), revision: 2 }, full)
  journal.close()
}
// Two whose history is their session's record: one it covers whole, with nothing to merge, and one that merges.
const RECORD_PAGE = 50
const recordEntries: Entry[] = Array.from({ length: 230 }, (_, n) => n % 4 === 0
  ? { type: "user", id: `r-u-${n}`, text: `Recorded ask ${n}` }
  : { type: "text", id: `r-t-${n}`, text: words(n, 200) })
const recordPath = join(root, "native-record.jsonl")
const recordPage = async (path: string, before?: number): Promise<ThreadPage | null> => {
  if (path === stampedPath) return { ref: { harness, nativeId: "native-stamped", path, title: "Stamped" }, entries: stampedEntries, start: 0, total: stampedEntries.length, hasEarlier: false }
  if (path !== recordPath) return null
  const end = before ?? recordEntries.length
  const start = Math.max(0, end - RECORD_PAGE)
  return { ref: { harness, nativeId: "native-record", path: recordPath, title: "Recorded" }, entries: recordEntries.slice(start, end), start, total: recordEntries.length, hasEarlier: start > 0 }
}
const recorded = "00000000-0000-4000-9000-000000000007"
const merging = "00000000-0000-4000-9000-000000000008"
for (const [id, liveStart] of [[recorded, undefined], [merging, 0]] as const) {
  const journal = new LiveJournal(host, id)
  const covered = blocksOf(6)
  journal.commit({ ...snapshotOf(id, covered), baseSource: { harness, nativeId: "native-record", path: recordPath }, baseCoveredBlocks: covered.length, ...liveStart !== undefined && { baseLiveStart: liveStart } })
  journal.close()
}
const long = "00000000-0000-4000-9000-000000000003"
writeJournal(long, blocksOf(3000))
// One long reply: thousands of calls and words naming no model, after one prompt. Its newest page begins inside it.
const longReply = "00000000-0000-4000-9000-00000000000a"
writeJournal(longReply, [{ type: "user", id: "u-reply", text: "Ask", requestId: requestId(0) }, ...Array.from({ length: 6_000 }, (_, n): Entry => n % 2
  ? { type: "text", id: `t-${n}`, text: `Step ${n} done.` }
  : { type: "tool", id: `call-${n}`, name: "Bash", status: "completed", input: JSON.stringify({ command: `ls ${n}` }), output: "ok" })])
/** A long reply in a journal a build from before the reply index wrote: its turn index whole, no reply index. */
function writeUpgraded(id: string, steps: number): void {
  writeJournal(id, [{ type: "user", id: "u-old", text: "Ask", requestId: requestId(0) }, ...Array.from({ length: steps }, (_, n): Entry => n % 2
    ? { type: "text", id: `t-${n}`, text: `Step ${n} done.` }
    : { type: "tool", id: `call-${n}`, name: "Bash", status: "completed", input: JSON.stringify({ command: `ls ${n}` }), output: "ok" })])
  const db = new DatabaseSync(join(host, `${id}.sqlite`))
  db.exec("BEGIN")
  const walked = coldScan(db)
  db.exec("COMMIT")
  assert.ok(buildTurnIndex(db, walked))
  db.exec("DROP TABLE reply_index; DELETE FROM progress WHERE id=3")
  db.close()
}
const upgraded = "00000000-0000-4000-9000-00000000000b"
writeUpgraded(upgraded, 6_000)
// Three more such, opened one after another as a search reads them.
const searched = ["00000000-0000-4000-9000-0000000000b1", "00000000-0000-4000-9000-0000000000b2", "00000000-0000-4000-9000-0000000000b3"]
for (const id of searched) writeUpgraded(id, 3_000)
// Two for the readers alone.
const queued = ["00000000-0000-4000-9000-0000000000b4", "00000000-0000-4000-9000-0000000000b5"]
for (const id of queued) writeUpgraded(id, 3_000)
// One binding whose session holds the whole history: a read may refresh it from the harness's record, so it's read in.
// One that covers none of it: nothing to refresh, read cold.
const bound = (id: string, covered: number): LiveSnapshot["control"] => ({ merges: [], transfers: [], activeBindingId: id,
  bindings: [{ id, provider: harness, nativeId: `native-${id}`, path: join(root, `native-${id}`), coveredBlocks: covered, includesBase: true }] })
// One whose record covers every block and merges with them, with one binding: a passive look merges it where it lies.
const stamped = "00000000-0000-4000-9000-0000000000c1"
const stampedBlocks = blocksOf(6)
const stampedPath = join(root, "native-stamped.jsonl")
// The record says each block in its own words: its own ids but a call's, no request, as a harness's record does.
const stampedEntries: Entry[] = stampedBlocks.map((block, n): Entry => block.type === "user"
  ? { type: "user", id: `rec-${n}`, text: block.text } : block.type === "tool" ? block : { ...block, id: `rec-${n}` })
{
  const journal = new LiveJournal(host, stamped)
  const control: LiveSnapshot["control"] = { merges: [], transfers: [], activeBindingId: stamped, bindings: [{ id: stamped, provider: harness,
    nativeId: "native-stamped", path: stampedPath, coveredBlocks: stampedBlocks.length, includesBase: true }] }
  journal.commit({ ...snapshotOf(stamped, stampedBlocks, "ready", control),
    baseSource: { harness, nativeId: "native-stamped", path: stampedPath }, baseCoveredBlocks: stampedBlocks.length, baseLiveStart: 0 })
  journal.close()
}
const refreshable = "00000000-0000-4000-9000-000000000004"
const opened12 = blocksOf(12)
writeJournal(refreshable, opened12, "ready", bound(refreshable, opened12.length))
const uncovered = "00000000-0000-4000-9000-000000000005"
writeJournal(uncovered, blocksOf(12), "ready", bound(uncovered, 0))
const raced = "00000000-0000-4000-9000-000000000006"
writeJournal(raced, blocksOf(30))
// An Apex: its Fins are its children engine's, never its journal's.
const fin = NativeAgentSchema.parse({ nativeId: "mako-child:fin", title: "fin-1", bindingId: "mako:children", provider: "mako", observedAt: 1,
  state: { kind: "working" }, child: { thread: "00000000-0000-4000-8000-00000000f1f1", name: "fin-1", origin: "started" } })
const whole = new LiveJournal(host, quiet)
const expected = whole.read()!
whole.close()
const reply = expected.blocks.at(-1)
assert.ok(reply?.type === "text" && reply.text.endsWith("and the end of it."), "the journal kept the reply's end as an append")

let roster = [fin]
let reader!: LiveHistoryReader
const live = new LiveConversations({
  appPath: root, root: host, driver: () => driver, emit: () => {},
  history: recordPage,
  historyPaged: (id) => reader.paged(id),
  historyReleased: (id) => reader.released(id),
  historyLoaded: (id) => reader.loaded(id),
  historyHeld: () => reader.coldBytes(),
  historyHolds: (key) => reader.holds(key),
  agents: () => ({
    roster: (id) => (id === quiet ? roster : []),
    stopChild: async () => false, settled: () => {}, leadsFins: () => true, frontDoor: () => [], ruleLines: () => ({}),
  }),
  resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
})
// Compactions as the host asks for them, here the test's: a cold view puts one off, and its going asks again.
const reclaims = new JournalReclaims((key) => reader.holds(key))
reader = new LiveHistoryReader(recordPage, undefined, undefined, (id) => live.held(id), (key) => void reclaims.released(key))
try {
  // The newest page, read where the journal lies: nothing of the conversation is read in.
  const opened = await read<LiveSnapshot>(reader, live, quiet, { kind: "snapshot", passive: "project" })
  assert.equal(live.held(quiet), undefined, "a window's read leaves the conversation on disk")
  assert.equal(live.residency().memory.loaded, 0)
  assert.equal(opened.session.status, "ready")
  assert.deepEqual(opened.nativeAgents?.agents.map((agent) => agent.child?.name), ["fin-1"], "an Apex read cold shows its Fins, as read in")
  assert.equal(opened.requests.length, expected.requests.length)
  const token = opened.history!.token
  const versions = new HistoryVersions()
  const tail = historyPage(token, expected, { blocks: expected.blocks.length, base: 0 }, versions, arrayBlocks(expected.blocks))
  assert.deepEqual(unversioned(opened.blocks), unversioned(tail.blocks), "the newest page is the one memory would give")
  assert.deepEqual(opened.history, tail.history, "with the same counts of turns and requests before it")

  // Every earlier page, back to the first, as memory would give it.
  let before = opened.history!.before
  let pages = 0
  let previewed: Entry | undefined
  while (before) {
    const page = await read<LiveHistoryPage>(reader, live, quiet, { kind: "earlier", token, before })
    const memory = historyPage(token, expected, before, versions, arrayBlocks(expected.blocks))
    assert.deepEqual(unversioned(page.blocks), unversioned(memory.blocks), `page ${pages} is the one memory would give`)
    assert.deepEqual(page.history, memory.history, `page ${pages}'s counts`)
    previewed ??= page.blocks.find((block) => block.type === "tool" && block.historyRest)
    before = page.history.before
    pages++
  }
  assert.ok(pages > 3, "the conversation has several pages")
  assert.equal(live.held(quiet), undefined, "paging back reads nothing in")

  // A call's whole output, read by the version its preview named.
  assert.ok(previewed?.type === "tool" && previewed.historyVersion)
  const index = expected.blocks.findIndex((block) => block.id === previewed!.id)
  const detail = await read<Entry>(reader, live, quiet, { kind: "detail", token, at: { kind: "live", index } })
  assert.ok(detail.type === "tool")
  assert.equal(detail.output, expected.blocks[index]!.type === "tool" ? expected.blocks[index]!.output : undefined, "the whole output")
  assert.equal(detail.historyVersion, previewed.historyVersion, "the version its preview named")
  assert.ok(reader.coldBytes() > 0, "what the view read is counted for the conversations' budget")
  // Nothing compacts a journal a cold view holds: its read transaction would hold the compaction up.
  const key = join(realpathSync(host), `${quiet}.sqlite`)
  assert.ok(reader.holds(key))
  assert.deepEqual(await new JournalReclaims((held) => reader.holds(held)).reclaim(join(host, `${quiet}.sqlite`)), { skipped: true }, "a compaction skips a journal a cold view holds")

  roster = []
  const without = await read<LiveSnapshot>(reader, live, quiet, { kind: "snapshot", passive: "project",
    epoch: opened.epoch, ifCurrent: { token, revision: opened.revision } })
  assert.notEqual(without.history!.token, token, "the same journal gets a fresh token when the roster changes")
  assert.equal(without.nativeAgents?.agents.length ?? 0, 0)
  assert.equal(live.loaded(quiet), false)

  // Rows written after the view opened don't reach it: its read transaction holds the journal as it was.
  const writer = new LiveJournal(host, quiet)
  const now = writer.read()!
  writer.commit({ ...now, revision: now.revision + 1, blocks: [...now.blocks, { type: "text", id: "later", text: "Written later" }] }, now)
  writer.close()
  const again = await read<LiveHistoryPage>(reader, live, quiet, { kind: "earlier", token, before: opened.history!.before! })
  assert.deepEqual(unversioned(again.blocks), unversioned(historyPage(token, expected, opened.history!.before!, versions, arrayBlocks(expected.blocks)).blocks))

  // Reading the conversation in lets its cold views go: a window reading one opens it again, from memory.
  const written = await read<LiveSnapshot>(reader, live, quiet, { kind: "snapshot", passive: "project" })
  assert.equal(written.blocks.at(-1)?.id, "later", "an identical passive request checks for a journal write")
  assert.ok(live.loaded(quiet))
  assert.ok(live.snapshot(quiet))
  assert.equal(reader.coldBytes(), 0, "its cold view went when it was read in")
  await assert.rejects(read(reader, live, quiet, { kind: "earlier", token, before: opened.history!.before! }), new RegExp(HISTORY_VIEW_EXPIRED.slice(0, 30)))
  const reopened = await read<LiveSnapshot>(reader, live, quiet, { kind: "snapshot" })
  assert.equal(reopened.blocks.at(-1)?.id, "later", "read again, from memory, with what was written since")

  // One its last host left running is read in, as a window's read always did.
  assert.equal(await live.coldView(running, { passive: true }), undefined)
  assert.equal(await live.coldView(running), undefined)
  await read<LiveSnapshot>(reader, live, running, { kind: "snapshot" })
  assert.ok(live.held(running), "read in")

  assert.equal(ColdJournal.open(host, "00000000-0000-4000-9000-00000000ffff"), undefined, "no journal, no cold view")

  // One a read could refresh from its harness's record is read in, where that refresh runs; one with nothing to refresh isn't.
  assert.equal(await live.coldView(refreshable), undefined, "a single binding holding the whole history is read in")
  const cold = await live.coldView(uncovered)
  assert.ok(cold, "a binding that covers none of it is read cold")
  cold.journal.close()

  // A compaction asked for while a cold view holds the journal waits for the view, then runs when it goes.
  const shrunkPath = join(host, `${shrunk}.sqlite`)
  await read<LiveSnapshot>(reader, live, shrunk, { kind: "snapshot" })
  const sizeBefore = statSync(shrunkPath).size
  assert.deepEqual(await reclaims.reclaim(shrunkPath), { skipped: true }, "put off while the view holds it")
  reader.released(shrunk)
  await reclaims.settled()
  const sizeAfter = statSync(shrunkPath).size
  assert.ok(sizeAfter < sizeBefore / 2, `compacted once the view went: ${sizeBefore} -> ${sizeAfter} bytes`)
  assert.equal(reclaims.released(join(realpathSync(host), `${shrunk}.sqlite`)), undefined, "and owed no longer")

  // One whose history is its record, covering every block: its newest page, then the one before, nothing read in.
  const passive = await read<LiveSnapshot>(reader, live, recorded, { kind: "snapshot", passive: "project" })
  const recordedView = await read<LiveSnapshot>(reader, live, recorded, { kind: "snapshot" })
  assert.equal(passive.history!.token, recordedView.history!.token)
  assert.equal(live.held(recorded), undefined, "a record's history is read where it lies too")
  assert.deepEqual(recordedView.base?.entries.map((entry) => entry.id), recordEntries.slice(-RECORD_PAGE).map((entry) => entry.id).slice(-recordedView.base!.entries.length), "the record's newest page")
  assert.equal(recordedView.blocks.length, 0, "every block is the record's")
  const earlierRecord = await read<LiveHistoryPage>(reader, live, recorded, { kind: "earlier", token: recordedView.history!.token, before: recordedView.history!.before! })
  const shown = recordedView.base!.start
  assert.deepEqual(earlierRecord.base?.entries.at(-1)?.id, recordEntries[shown - 1]!.id, "the page before it is the record's")
  assert.equal(live.held(recorded), undefined)
  // The earlier page extended the pinned view. An identical newest page validates it, even with no checkpoint.
  const reread = await read<LiveSnapshot>(reader, live, recorded, { kind: "snapshot", passive: "project" })
  assert.equal(reread.history!.token, recordedView.history!.token)
  assert.equal(live.loaded(recorded), false)
  recordEntries[recordEntries.length - 1] = { type: "text", id: "changed", text: words(42, 200) }
  const changed = await read<LiveSnapshot>(reader, live, recorded, { kind: "snapshot", passive: "project" })
  assert.equal(changed.base?.entries.at(-1)?.id, "changed", "an unchanged record size and missing checkpoint do not prove identity")
  // One that merges its record with its blocks is read in, where the merge runs.
  assert.equal(await live.coldView(merging, { passive: true }), undefined, "a merge without a matching binding needs a resident")
  assert.equal(await live.coldView(merging), undefined, "a record that merges with its blocks is read in")
  // A cold view names the record's copy of each item as the conversation read in does: by the block it stands for.
  // One whose record stands alone (`recorded`) has no block to name, cold or read in.
  const places = (base: ThreadPage | null | undefined) => base?.entries.map((entry) => [entry.id, entry.block])
  const stampedCold = await live.coldView(stamped, { passive: true })
  assert.ok(stampedCold, "a record merging with its blocks under its one binding is looked at where it lies")
  const coldPlaces = places(stampedCold.snapshot.base)
  stampedCold.journal.close()
  assert.deepEqual(coldPlaces, stampedEntries.map((entry, n) => [entry.id, n]), "each record entry is stamped with its block")
  assert.deepEqual(places((await live.refreshedSnapshot(stamped))?.base), coldPlaces, "and read in, named alike")
  assert.ok(recordedView.base?.entries.every((entry) => entry.block === undefined))
  assert.deepEqual(places((await live.refreshedSnapshot(recorded))?.base)?.slice(-recordedView.base!.entries.length).map(([, block]) => block),
    recordedView.base!.entries.map(() => undefined), "a record standing alone names no block, read in either")

  // Read in between the cold journal opening and its view being held: the view isn't held, the read is from memory.
  const read0 = await reader.read(raced, { kind: "snapshot" }, () => live.refreshedSnapshot(raced), async () => {
    const opening = await live.coldView(raced)
    assert.ok(live.snapshot(raced), "read in meanwhile")
    return opening
  })
  assert.ok(read0.data.length > 0)
  assert.equal(reader.holds(join(realpathSync(host), `${raced}.sqlite`)), false, "no view pins a journal a host now writes")

  // A window's first read of a page inside a long reply reads where the reply opened in steps first (`repliesRead`),
  // never at once from inside the page's read, which held the loop 287-495 ms for a 50,000-block reply.
  const scans: [number, number][] = []
  const scan = ColdJournal.prototype.repliesOpenedSteps
  ColdJournal.prototype.repliesOpenedSteps = function (lo, hi, from) {
    scans.push([lo, hi])
    return scan.call(this, lo, hi, from)
  }
  try {
    const inReply = await read<LiveSnapshot>(reader, live, longReply, { kind: "snapshot", passive: "project" })
    assert.equal(inReply.history?.replyOpened, 1, "the page names the reply by where it opened")
    assert.equal(live.held(longReply), undefined, "read where the journal lies")
    assert.ok(scans.length > 0 && scans.every(([lo, hi]) => hi - lo > 1), `the reply's rows are read once for the page, in steps: ${JSON.stringify(scans)}`)
  } finally {
    ColdJournal.prototype.repliesOpenedSteps = scan
  }

  // That journal as a build from before the reply index left it opens from its turn index at once, its reply read in
  // steps, waiting on no walk of its rows: a 150 MB journal's took 2.3 s, 8 to 10 s out of the disk's cache. A reader
  // builds the reply index meanwhile, once, and the next open reads it.
  const upgradedPath = join(host, `${upgraded}.sqlite`)
  const { revision: upgradedRevision, ...upgradedIndexes } = journalIndexes(upgradedPath)
  assert.deepEqual(upgradedIndexes, { turns: true, replies: false })
  const asked: string[] = []
  const realBuild = JournalReaders.prototype.indexReplies
  const realScan = JournalReaders.prototype.scan
  let answer: ((build: ReplyIndexBuild) => void) | undefined
  // The reader answers only when the test lets it, and walks nothing for the open: the open must not wait for it.
  JournalReaders.prototype.indexReplies = function (path) {
    asked.push(path)
    return new Promise((resolve) => { answer = resolve })
  }
  JournalReaders.prototype.scan = () => Promise.reject(new Error("the open walks no row of a journal whose turn index is whole"))
  try {
    const view = await live.coldView(upgraded)
    assert.ok(view, "the open waits on no reader's walk")
    assert.equal(view.journal.replyOpened(view.journal.length - 1, 0), 1, "and reads where the reply opened in steps")
    view.journal.close()
    reader.released(upgraded)
    const second = await live.coldView(upgraded)
    assert.ok(second)
    second.journal.close()
    reader.released(upgraded)
    assert.deepEqual(asked, [upgradedPath, upgradedPath], "each open asks for the build, which the readers do once")
    // A build that can't be done (a read-only file, a full disk) isn't asked again at that revision, only once a
    // commit moves it.
    answer?.({ built: false, revision: upgradedRevision })
    await new Promise((resolve) => setImmediate(resolve))
    const unbuilt = await live.coldView(upgraded)
    assert.ok(unbuilt)
    unbuilt.journal.close()
    reader.released(upgraded)
    assert.equal(asked.length, 2, "a build that didn't build isn't asked again at its revision")
    const moved = new DatabaseSync(upgradedPath)
    moved.prepare("INSERT OR REPLACE INTO progress VALUES (1, ?), (2, ?)").run(upgradedRevision + 1, upgradedRevision + 1)
    moved.close()
    const after = await live.coldView(upgraded)
    assert.ok(after)
    after.journal.close()
    reader.released(upgraded)
    assert.equal(asked.length, 3, "and is asked again once a commit moves the journal")
  } finally {
    JournalReaders.prototype.indexReplies = realBuild
    JournalReaders.prototype.scan = realScan
  }
  const built = await live.coldView(upgraded)
  assert.ok(built)
  built.journal.close()
  reader.released(upgraded)
  for (const deadline = Date.now() + 10_000; !journalIndexes(upgradedPath).replies; await new Promise((resolve) => setTimeout(resolve, 10)))
    assert.ok(Date.now() < deadline, "the reader built the reply index")
  const indexed = await live.coldView(upgraded)
  assert.ok(indexed)
  try {
    assert.equal(indexed.journal.replyOpened(indexed.journal.length - 1, 0), 1, "the next open reads where it opened from the index")
    assert.ok(indexed.journal.repliesOpenedSteps(0, indexed.journal.length, 0).next().done, "and reads no rows for it")
  } finally {
    indexed.journal.close()
    reader.released(upgraded)
  }

  // Such journals opened one after another, as a search reads them: their builds go one at a time, so the readers a
  // window's read waits on never hold several (behind twelve 60 MB journals' builds asked at once, a window's read
  // went from 205 to 933 ms). Each is asked of a reader only once the one before it is built.
  const builds: { path: string; before: boolean[] }[] = []
  const posted: string[] = []
  const realPost = StoppableWorker.prototype.postMessage
  StoppableWorker.prototype.postMessage = function (message, ...rest) {
    const ask = AskSeenSchema.safeParse(message).data
    if (ask?.replies) builds.push({ path: ask.path, before: posted.map((path) => journalIndexes(path).replies) })
    if (ask?.replies) posted.push(ask.path)
    return realPost.call(this, message, ...rest)
  }
  try {
    const paths = searched.map((id) => join(host, `${id}.sqlite`))
    for (const id of searched) {
      const view = await live.coldView(id)
      assert.ok(view)
      view.journal.close()
      reader.released(id)
    }
    for (const deadline = Date.now() + 20_000; !paths.every((path) => journalIndexes(path).replies); await new Promise((resolve) => setTimeout(resolve, 10)))
      assert.ok(Date.now() < deadline, "every searched journal's reply index is built")
    assert.deepEqual(builds.map((build) => build.path), paths, "a reader is asked to build each, in the order they were opened")
    assert.ok(builds.every((build) => build.before.every(Boolean)), `each once the one before it was built: ${JSON.stringify(builds)}`)
  } finally {
    StoppableWorker.prototype.postMessage = realPost
  }
  // The readers themselves: a build waits for the read under way, is asked once however often it's asked meanwhile,
  // and a read that comes during one goes to another reader.
  {
    const readers = new JournalReaders()
    const seen: { replies: boolean; worker: unknown; asked: number }[] = []
    StoppableWorker.prototype.postMessage = function (message, ...rest) {
      seen.push({ replies: Boolean(AskSeenSchema.safeParse(message).data?.replies), worker: this, asked: readers["asked"].size })
      return realPost.call(this, message, ...rest)
    }
    try {
      const [first, second] = queued.map((id) => join(host, `${id}.sqlite`))
      const reading = readers.read(join(host, `${long}.sqlite`), false)
      const build = readers.indexReplies(first!)
      assert.equal(readers.indexReplies(first!), build, "asked again meanwhile, it's the same build")
      assert.ok(!seen.some((ask) => ask.replies), "no build is asked of a reader while a read is under way")
      await reading
      assert.deepEqual(await build, { built: true, revision: journalIndexes(first!).revision })
      assert.ok(seen.filter((ask) => ask.replies).every((ask) => ask.asked === 1), "a build goes once nothing else is asked")
      seen.length = 0
      const next = readers.indexReplies(second!)
      const during = readers.read(join(host, `${long}.sqlite`), false)
      const [building, read] = seen
      assert.ok(building?.replies && read && !read.replies)
      if (availableParallelism() > 2) assert.notEqual(read.worker, building.worker, "a read during a build goes to another reader")
      await Promise.all([next, during])
    } finally {
      StoppableWorker.prototype.postMessage = realPost
      await readers.stop()
    }
  }

  // A long one's first read goes on a turn at a time: its requests are parsed a slice at a time, its page on a turn of
  // its own. Read whole, a 122 MB Fin's held the loop 73 ms opening and 41 ms paging.
  // What the loop's own thread spent between two turns, not the time between them: under load, another process's
  // turn on the core, which no slicing here changes, made the time between them pass 50 ms.
  let longest = 0
  let last = process.threadCpuUsage()
  const sampler = setInterval(() => {
    const now = process.threadCpuUsage()
    longest = Math.max(longest, (now.user - last.user + now.system - last.system) / 1000)
    last = now
  }, 1)
  const longRead = await read<LiveSnapshot>(reader, live, long, { kind: "snapshot" })
  clearInterval(sampler)
  assert.equal(longRead.requests.length, snapshotOf(long, blocksOf(3000)).requests.length, "every request")
  assert.ok(longest < 50, `the loop was held ${Math.round(longest)} ms`)
  assert.equal(live.held(long), undefined)
  console.log(`cold history: a 3,000-turn journal's first read held the loop at most ${Math.round(longest)} ms of its thread's time`)
  console.log(`cold history: ${pages + 1} pages and a call's whole output read where the journal lies, the same as memory gives, nothing read in; reading it in lets the view go`)
} finally {
  // The reader owns cold transactions even for conversations that never became resident.
  for (const id of [quiet, running, shrunk, recorded, raced, long, longReply, upgraded, ...searched, ...queued]) reader.released(id)
  await reclaims.stop()
  await live.stop()
  rmSync(root, { recursive: true, force: true })
}
