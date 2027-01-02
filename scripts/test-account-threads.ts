import { forkHistory } from "@mako/host/conversations/live-forks"
import { journalActivity } from "@mako/host/conversations/last-moved"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { CodexProvider, homePlace, type ThreadRef } from "@mako/sessions"
import type { CloudAccountState } from "@mako/host/contracts/cloud-account"
import type { SessionReview } from "@mako/host/contracts/sync-status"
import { HostMethods } from "@mako/host/transport/methods"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { fixtureListener } from "./fixtures/host-listener.js"
import { invokeRuntimeEncoded } from "@mako/host/transport/connection"
import { GATEWAY_KEPT } from "@mako/host/transport/kept-updates"
import { withHostClient } from "@mako/host/base/host-client"
import { hostCallSchema, type HostArguments } from "@mako/host/contracts/host-call-inputs"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { publishedWork } from "@mako/host/conversations/fin-window"
import { declareSessionReview } from "@mako/host/conversations/session-review"
import { splitThreadId, undoThreadSplits } from "@mako/host/threads/thread-split"
import { ThreadStore } from "@mako/host/threads/store"
import { QuietSessions } from "@mako/host/conversations/quiet-sessions"
import { HistoryHeadsSchema, HistoryWriteSchema, type HistoryHeads, type HistoryWrite } from "@mako/protocol/session-history"
import { PrincipalIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import type { Waiting } from "@mako/protocol/attention"
import assert from "node:assert/strict"
import { test } from "node:test"
import { z } from "zod"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { mkdirSync, mkdtempSync, realpathSync, statSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { numberFloor } from "@mako/host/base/update-numbers"
import { journalOpened } from "@mako/host/conversations/journal-reclaim"
import { listJournals } from "@mako/host/conversations/live-records"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { zstdCompressSync } from "node:zlib"
import { BASE_PATCH_LIVE_FORM, BASE_PATCH_LIVE_VERSION, COMPACT_LIVE_FORM, MAX_EVENT_BYTES, NUMBERED_LIVE_VERSION, WHOLE_LIVE_FORM, serveRuntime, sessionStream, type Payload } from "@mako/protocol"
import { LISTED_FINS, LISTED_PER_OWNER, ListedSessionSchema, ReportedSessionSchema, rowsForLink, type ListedFin, type ListedSession, type ReportedSession, type SessionsReport } from "@mako/protocol/thread-listing"
import { randomUUID } from "node:crypto"
import { entryState, type ChildState } from "@mako/host/contracts/agents"
import { childLine, childStateOf, childWord, finsAsChildren, listedFins, orderedChildren, rollup } from "@mako/host/contracts/children"
import { CHILDREN_BINDING, type NativeAgent } from "@mako/host/contracts/native-agents"
import { AccountSessions } from "@mako/protocol/account-sessions"
import { MovesUnderWay } from "@mako/host/conversations/moves-under-way"
import { SENT_EVERY_MS, SentProgress } from "@mako/host/conversations/cloud-moves"
import type { MoveSent } from "@mako/host/contracts/cloud-threads"
import { ACTIVITY_REPORT_MS, RESEND_MS, conversationShown, FINS_COALESCE_MS, finAsking, nativeConversation, ownedSessions, ReportWindow, REPORT_WORK, SessionPublisher, SessionReporter, SWEEP_MS, type ConversationShown, type NativeRow, type ReportSources, type SessionLink } from "@mako/host/conversations/session-report"
import { namedWork } from "@mako/host/base/event-loop"
import type { ExternalThreadActivity } from "@mako/host/contracts/host-events-boot"
import type { CheckoutHead } from "@mako/host/contracts/checkout-heads"
import { projectFolderOf, worktreeIn } from "@mako/host/contracts/worktree-paths"
import { WorktreeOrigins } from "@mako/host/threads/worktree-origins"
import { SessionUploadLooks, SessionUploads, sessionTitles, syncStatusOf, uploadScope, UPLOAD_BATTERY_FLOOR, WITHHELD, type UploadLinks, type Withheld } from "@mako/host/conversations/session-uploads"
import { describeSending } from "@mako/host/contracts/sync-status"
import { followHostLog } from "@mako/host/base/host-log"
import { SYNC_WINDOW_MS } from "@mako/host/conversations/sync-window"
import { threadArchiveKey } from "@mako/host/contracts/thread-lifecycle"
import { parsePower, type PowerReading } from "@mako/host/base/power"
import type { RecordsLink } from "@mako/sessions/record-sync"
import type { CatalogSyncStatus, SyncFailure, SyncScope } from "@mako/sessions/scoped-uploads"
import type { LifecycleWork } from "@mako/host/contracts/app-lifecycle"
import type { LiveSummary } from "@mako/host/contracts/live-conversations"
import { nativeStartedAt, personPromptedAt } from "@mako/host/contracts/worked-at"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { auditSnapshot } from "./performance-audit-fixtures.js"
import { DeviceIdSchema, MoveIdSchema, RuntimeIdSchema, type SessionExecution } from "@mako/host/contracts/thread-execution"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { decodeRuntimeValue, encodeRuntimeEvent, readEventLine, runtimeEventLine, splitRuntimeEventLine } from "@mako/host/contracts/runtime-value"
import { traceOf } from "@mako/host/contracts/live-conversations"
import { SyncRecorder, describeFollow, describeList, describeOwner } from "@mako/host/contracts/sync-readings"

/**
 * The account's list of Sessions on both of its ends in Mako: what a host owns and says of it (`ownedSessions`,
 * `SessionReporter`, `SessionPublisher`), and a device holding the list in step with the account's stream
 * (`AccountSessions`).
 */

const NOW = Date.parse("2026-10-24T20:00:00.000Z")
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const summary = (id: string, createdAt: number, session: Partial<LiveSummary["session"]> = {}): LiveSummary => ({
  session: { id, harness: "codex", cwd: "/Users/ana/api", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [], ...session },
  revision: 1,
  createdAt,
})
const work = (id: string, status: LifecycleWork["status"]): LifecycleWork => ({ id, token: id, title: "", provider: "codex", cwd: "", status, stoppable: true })

/** A host with conversations c-1.. filed under Sessions uuid(1).. of Thread uuid(100), each owned here unless `executions` says. */
function host(summaries: LiveSummary[], options: { work?: LifecycleWork[]; executions?: Record<string, SessionExecution>; waiting?: Record<string, Waiting>; moved?: Record<string, number>; title?: string; native?: NativeRow[]; activity?: Record<string, ExternalThreadActivity>; archived?: string[]; threads?: Record<string, number> } = {}): ReportSources {
  const index = (id: string) => Number(id.slice(2))
  return {
    summaries: () => summaries,
    native: () => options.native ?? [],
    activity: (path) => options.activity?.[path],
    work: () => options.work ?? [],
    waitingOn: (id) => options.waiting?.[id],
    hidden: () => new Set((options.archived ?? []).map((id) => threadArchiveKey({ kind: "live", id }))),
    lastMoved: (id) => options.moved?.[id],
    // SAFETY: test IDs in the Thread store's shapes, which brand plain UUIDs.
    placement: (id) => ({ thread: uuid(options.threads?.[id] ?? 100), session: uuid(index(id)) }) as never,
    executions: (sessions) => new Map(sessions.flatMap((session) => {
      const execution = options.executions?.[session]
      return execution ? [[session, execution] as const] : []
    })),
    titles: (threads) => new Map(threads.map((thread) => [thread, options.title ? { title: options.title, titleSource: "user" } : { title: "made by Mako", titleSource: "auto" }] as const)),
    now: () => NOW,
  }
}

test("a host lists the Sessions it owns, at work first, then newest first, each as the lifecycle sees it, at the generation its store holds", () => {
  const here = (generation: number): SessionExecution => ({ state: "here", owner: { kind: "device", device: DeviceIdSchema.parse(uuid(900)) }, generation })
  const rows = ownedSessions(host(
    [
      summary("c-1", NOW - 10_000, { status: "failed", title: "Fix the flaky test" }),
      summary("c-2", NOW - 1_000, { status: "running" }),
      summary("c-3", NOW - 5_000),
      summary("c-4", NOW - 3_000),
      summary("c-5", NOW - 2_000, { status: "closed" }),
      summary("c-6", NOW - 2_500),
      summary("c-7", NOW - 2_600),
    ],
    {
      work: [work("c-2", "waiting"), work("c-3", "running")],
      waiting: { "c-2": { for: "approval", line: "Approve: npm test" } },
      executions: {
        [uuid(4)]: here(3),
        [uuid(6)]: { state: "elsewhere", owner: { kind: "cloud", runtime: RuntimeIdSchema.parse(uuid(901)) }, generation: 5 },
        [uuid(7)]: { state: "in-transit", generation: 4, move: MoveIdSchema.parse(uuid(902)), target: { kind: "cloud", runtime: RuntimeIdSchema.parse(uuid(901)) } },
      },
      title: "Webhooks",
    },
  ))
  assert.deepEqual(rows.map((row) => [row.conversation, row.state, row.generation]), [
    ["c-2", "waiting", 1],
    ["c-7", "moving", 4],
    ["c-3", "working", 1],
    ["c-5", "idle", 1],
    ["c-4", "idle", 3],
    ["c-1", "failed", 1],
  ], "the ones at work first, then the newest; a closed conversation is listed (another device's message reopens it), one elsewhere isn't; a Session in transit is, as moving, at its generation")
  assert.equal(rows[0]?.waitingOn, "Approve: npm test")
  assert.equal(rows[0]?.waitingFor, "approval", "what it waits for is said, never left to be read from the words")
  assert.equal(rows[0]?.threadTitle, "Webhooks")
  assert.equal(rows.find((row) => row.conversation === "c-1")?.title, "Fix the flaky test")
  assert.equal(ownedSessions(host([summary("c-1", NOW)]))[0]?.threadTitle, "made by Mako", "a title Mako generated is the Thread's name on every device, as a rename is")
})

test("a fork's row says the Session it was forked from, read for every row in one call; a Session that began another way says nothing", () => {
  const asked: number[] = []
  const sources: ReportSources = {
    ...host([summary("c-1", NOW - 3_000), summary("c-2", NOW - 2_000), summary("c-3", NOW - 1_000)]),
    // SAFETY: test IDs in the Thread store's shapes, which brand plain UUIDs.
    forks: (sessions) => (asked.push(sessions.length), new Map([[uuid(2), uuid(1)]]) as never),
  }
  const rows = ownedSessions(sources)
  assert.deepEqual(rows.map((row) => [row.conversation, row.forkOf]), [["c-3", undefined], ["c-2", uuid(1)], ["c-1", undefined]])
  assert.deepEqual(asked, [3])
})

test("a Thread worked in within the week is listed whole, its older Sessions too; an older one only while a Session of it works or waits", () => {
  const old = NOW - SYNC_WINDOW_MS - 1
  const threads = { "c-1": 101, "c-2": 102, "c-3": 103, "c-4": 103 }
  const rows = ownedSessions(host([summary("c-1", old), summary("c-2", old), summary("c-3", old), summary("c-4", old)], { work: [work("c-2", "running")], moved: { "c-3": NOW - 60_000 }, threads }))
  assert.deepEqual(rows.map((row) => row.conversation), ["c-2", "c-3", "c-4"], "at work first; then Thread 103 whole, its Session of 8 days ago with it")
  assert.equal(rows.find((row) => row.conversation === "c-3")?.activityAt, new Date(NOW - 60_000).toISOString())
})


test("only quiet Threads enter the history inventory and an archive withdraws the row", async () => {
  const day = 86_400_000
  const sessions = [summary("c-1", NOW - 15 * day, { nativeId: "first" }), summary("c-2", NOW - 8 * day, { nativeId: "second" })]
  const writes: HistoryWrite[] = []
  const inventory = new QuietSessions(() => ({
    accountId: () => uuid(300), deviceId: async () => uuid(400),
    historyHeads: async () => ({ revision: writes.length, held: [] }),
    publishHistory: async (page) => ({ revision: writes.push(HistoryWriteSchema.parse(page)), held: page.rows.map(row => row.session) }),
  }), async () => "github.com/example/tools")
  const sweep = async (archived: string[]) => {
    let reported: Promise<void> | undefined
    const live = ownedSessions(host(sessions, { archived, moved: { "c-1": NOW - day }, threads: { "c-1": 101, "c-2": 102 } }),
      (quiet) => { reported = inventory.update(quiet) })
    assert.deepEqual(live.map((row) => row.session), [uuid(1)])
    await reported
  }
  await sweep([])
  await sweep([])
  assert.equal(writes.length, 1, "an unchanged sweep sends nothing")
  assert.deepEqual(writes[0]!.rows.map((row) => row.session), [uuid(2)])
  assert.doesNotMatch(JSON.stringify(writes), /Users|title|asked/)
  await sweep(["c-2"])
  assert.deepEqual(writes[1]?.rows, [])
  assert.deepEqual(writes[1]?.withdrawn, [uuid(2)])
})

function quietFixture(count: number) {
  const sessions = Array.from({ length: count }, (_, i) => summary(`c-${i + 1}`, NOW - SYNC_WINDOW_MS - 1, { nativeId: String(i + 1) }))
  let rows: ReportedSession[] = []
  ownedSessions(host(sessions), quiet => { rows = quiet })
  const writes: HistoryWrite[] = []
  const probes: string[][] = []
  const held = new Set(rows.map(row => row.session))
  const clock = { now: NOW, folders: 0, account: uuid(400) }
  const cloud = {
    accountId: () => clock.account, deviceId: async () => uuid(500),
    historyHeads: async (check: HistoryHeads) => {
      const ids = HistoryHeadsSchema.parse(check).rows.map(row => row.session)
      probes.push(ids)
      return { revision: writes.length, held: ids.filter(id => held.has(id)) }
    },
    publishHistory: async (page: HistoryWrite) => {
      assert.equal(page.revision, writes.length)
      writes.push(HistoryWriteSchema.parse(page))
      return { revision: writes.length, held: page.rows.map(row => row.session).filter(id => held.has(id)) }
    },
  }
  const inventory = new QuietSessions(() => cloud, async () => {
    clock.folders++
    return "github.com/example/tools"
  }, () => clock.now)
  return { rows, writes, probes, held, inventory, clock, cloud }
}

test("unchanged missing backups are checked in rotation and only a newly held copy is sent again", async () => {
  const { rows, writes, probes, held, inventory, clock } = quietFixture(34)
  held.clear()
  await inventory.update(rows)
  const baseline = writes.length
  for (let i = 0; i < 10; i++) await inventory.update([...rows].reverse())
  assert.equal(clock.folders, 1)
  assert.deepEqual(probes, [[]])
  held.add(uuid(34))
  clock.now += SWEEP_MS
  await inventory.update(rows)
  assert.equal(probes[1]?.length, 32)
  assert.equal(writes.length, baseline)
  clock.now += SWEEP_MS
  await inventory.update(rows)
  assert.deepEqual(probes[2]?.slice(0, 2), [uuid(33), uuid(34)])
  assert.deepEqual(writes.slice(baseline).flatMap(page => page.rows.map(row => row.session)), [uuid(34)])
  assert.deepEqual(writes.at(-1)?.withdrawn, [])
  console.log("quiet history recovery", { probes: probes.map(ids => ids.length), edits: writes.length - baseline, bytes: Buffer.byteLength(JSON.stringify(writes.at(-1))) })
})

test("equal reports don't interrupt writes and the latest different report sends only its edits", async () => {
  const { rows, writes, probes, inventory, cloud } = quietFixture(65)
  const send = cloud.publishHistory
  cloud.publishHistory = async page => {
    if (writes.length < 4) void inventory.update([...rows])
    return send(page)
  }
  await inventory.update(rows)
  assert.deepEqual(writes.map(page => page.rows.length), [32, 32, 1])
  assert.equal(probes.length, 1)
  assert.equal(writes.filter(page => page.first).length, 1)
  const latest = rows.slice(1)
  cloud.publishHistory = async page => {
    if (writes.length === 3) void inventory.update(latest)
    return send(page)
  }
  await inventory.update(rows.slice(0, 2))
  assert.deepEqual(writes.slice(3, 5).map(page => page.withdrawn?.length), [32, 31])
  assert.deepEqual(writes.slice(5).flatMap(page => page.withdrawn), [uuid(1)])
  assert.deepEqual(writes.slice(5).flatMap(page => page.rows.map(row => row.session)), rows.slice(2).map(row => row.session))
})

test("an interrupted report resumes at the acknowledged boundary and never crosses sign-ins", async () => {
  const { rows, writes, inventory, cloud, clock } = quietFixture(65)
  const send = cloud.publishHistory
  cloud.publishHistory = async page => {
    if (writes.length === 1) throw new Error("offline")
    return send(page)
  }
  await assert.rejects(inventory.update(rows), /offline/)
  cloud.publishHistory = send
  await inventory.update(rows)
  assert.deepEqual(writes.map(page => [page.first, page.last, page.rows.length]), [[true, false, 32], [false, false, 32], [false, true, 1]])
  cloud.publishHistory = async page => {
    clock.account = uuid(600)
    return send(page)
  }
  await inventory.update([])
  assert.equal(writes.length, 4, "a sign-in change stops the remaining withdrawal pages")
})

test("an idle fork keeps its recorded activity through a listing, checkpoint, restore and revision changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "mako-journal-activity-"))
  const snapshot = auditSnapshot(1, "codex")
  const { id, harness } = snapshot.session
  const file = join(root, id + ".sqlite")
  const old = NOW - SYNC_WINDOW_MS - 86_400_000
  const prompted = old - 1000
  snapshot.createdAt = prompted - 1000
  snapshot.goal = { objective: "Check the fixture", status: "active", by: "mako", setAt: prompted, updatedAt: old }
  snapshot.session.status = "ready"
  snapshot.requests[0] = { ...snapshot.requests[0]!, status: "completed", createdAt: prompted, actor: { kind: "person", principal: PrincipalIdSchema.parse(randomUUID()) } }
  snapshot.control = {
    ancestry: { kind: "fork", parentId: randomUUID(), sourceRevision: 2, point: JSON.stringify({ kind: "run", requestId: randomUUID() }) },
    activeBindingId: id, bindings: [{ id, provider: harness, coveredBlocks: 0, includesBase: false }], transfers: [], merges: [],
  }
  const open = (listed?: Awaited<ReturnType<typeof listJournals>>) => new LiveConversations({ root, appPath: root, listed, driver: () => undefined, history: async () => null, emit: () => {} })
  const placement = host([]).placement("c-1")
  const rows = (owner: LiveConversations, busy = false) => ownedSessions({
    ...host(owner.summaries(), { work: busy ? [work(id, "running")] : [] }),
    placement: () => placement,
    lastMoved: (key) => owner.lastMoved(key),
  })
  let owner: LiveConversations | undefined
  let opens = 0
  const unsubscribe = journalOpened.subscribe(() => { opens++ })
  try {
    const journal = new LiveJournal(root, id)
    journal.commit(snapshot)
    await journal.close()
    const db = new DatabaseSync(file)
    try {
      // An older journal, with a progress-only flush after the last event. The listing must rebuild the prompt cache.
      db.exec("DROP TABLE IF EXISTS activity; DELETE FROM prompted; UPDATE progress SET revision=4 WHERE id=1")
      db.prepare("UPDATE log SET at=?").run(old)
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
      utimesSync(file, new Date(old), new Date(old))
      const listed = await listJournals(root)
      assert.ok(statSync(file + "-wal").size > 0, "listing filled the missing cache")
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
      assert.ok(statSync(file).mtimeMs > old, "the checkpoint rewrote the file")
      writeFileSync(join(root, "last-moved.json"), JSON.stringify({ version: 1, moved: { [id]: [4, NOW] } }))
      opens = 0
      owner = open(listed)
    } finally {
      db.close()
    }
    assert.equal(owner.listedOne(id)?.revision, 4)
    assert.equal(owner.lastMoved(id), old, "a settled file stamp at this revision cannot promote the fork")
    assert.deepEqual(rows(owner), [], "outside the seven-day list")
    assert.deepEqual(rows(owner, true).map(row => [row.activityAt, row.promptedAt]), [[new Date(old).toISOString(), new Date(prompted).toISOString()]])
    assert.equal(owner.loaded(id), false, "listing never loads history")
    assert.equal(opens, 0, "the startup listing and reports did not open the journal again")
    assert.equal(owner.snapshot(id)?.goal?.status, "paused", "recovery wrote a change to the log")
    assert.ok(owner.offerSuggestion(id, { by: "utility", after: snapshot.requests[0]!.id, text: "Try another case" }))
    assert.equal(owner.listedOne(id)?.revision, 5, "a suggestion advances only the revision")
    assert.equal(owner.lastMoved(id), old)
    await owner.stop()
    owner = open()
    assert.equal(owner.lastMoved(id), old, "reading it left it quiet at the next start too")
    assert.deepEqual(rows(owner), [])
    await owner.stop()
    const working = new LiveJournal(root, id)
    const previous = working.read()!
    const control = previous.control!
    const checkpoint = { ...previous, revision: previous.revision + 1, control: { ...control, bindings: control.bindings.map(binding => ({ ...binding, coveredBlocks: 1 })) } }
    working.commit(checkpoint, previous)
    assert.equal(working.makoLog().at(-1)?.kind, "binding.changed")
    assert.equal(working.lastMoved, old, "recording coverage is maintenance")
    const active = { ...checkpoint, revision: checkpoint.revision + 1, activityAt: NOW, blocks: [...previous.blocks, { type: "text" as const, text: "New output" }] }
    working.commit(active, checkpoint)
    await working.close()
    owner = open()
    assert.deepEqual(rows(owner).map(row => [row.activityAt, row.promptedAt]), [[new Date(NOW).toISOString(), new Date(prompted).toISOString()]], "new output returns it to the list with the original prompt time")
  } finally {
    unsubscribe()
    await owner?.stop()
    rmSync(root, { recursive: true, force: true })
  }
})

test("a Thread that started Fins stays listed past the window while one is at work or started within it; ended long ago, it ages out as any Thread", () => {
  const old = NOW - SYNC_WINDOW_MS - 1
  const threads = { "c-1": 101, "c-2": 102, "c-3": 103 }
  const fin = (state: ListedFin["state"], startedAt: number): ListedFin => ({ thread: ThreadIdSchema.parse(randomUUID()), name: "a Fin", harness: "claude", state, startedAt: new Date(startedAt).toISOString() })
  const fins = {
    "c-1": [fin({ kind: "ended", outcome: "done" }, old - 86_400_000)],
    "c-2": [fin({ kind: "ended", outcome: "done" }, old - 86_400_000), fin({ kind: "working" }, old)],
    "c-3": [fin({ kind: "ended", outcome: "done" }, NOW - 86_400_000)],
  }
  const finsOf = new Map(Object.entries(fins))
  const rows = ownedSessions({ ...host([summary("c-1", old), summary("c-2", old), summary("c-3", old)], { moved: { "c-1": old, "c-2": old, "c-3": old }, threads }), fins: (id) => finsOf.get(id) })
  assert.deepEqual(rows.map((row) => row.conversation).sort(), ["c-2", "c-3"], "a Fin at work, or started this week, keeps it; Fins that ended weeks ago don't")
  const apex = ownedSessions({ ...host([summary("c-1", old)], { moved: { "c-1": old }, threads }), fins: (id) => finsOf.get(id), apex: () => ({ name: "Release", at: old }) })
  assert.deepEqual(apex.map((row) => row.conversation), ["c-1"], "an Apex the person made stays however quiet")
  // A Fin that finished weeks ago leaving the person a decision: its ask is read off this row by every Inbox.
  const decided = new Map([["c-1", [fin({ kind: "ended", outcome: "done", decision: { question: "Merge #371?", on: "person" } }, old - 86_400_000)]], ["c-2", [fin({ kind: "ended", outcome: "done", decision: { question: "Merge #372?", on: "lead" } }, old - 86_400_000)]]])
  const owed = ownedSessions({ ...host([summary("c-1", old), summary("c-2", old)], { moved: { "c-1": old, "c-2": old }, threads }), fins: (id) => decided.get(id) })
  assert.deepEqual(owed.map((row) => row.conversation), ["c-1"], "a decision the person owes keeps its Thread listed; its lead's doesn't")
})

/** A session a harness keeps on this Mac, as the rail lists it, placed in Session uuid(n) of Thread uuid(200 + n). */
const nativeRow = (n: number, updatedAt: number, fields: Partial<NativeRow> = {}): NativeRow => ({
  harness: "claude",
  nativeId: `native-${n}`,
  path: `/Users/ana/.claude/projects/-Users-ana-api/native-${n}.jsonl`,
  cwd: "/Users/ana/api",
  title: `Terminal session ${n}`,
  startedAt: new Date(updatedAt - 60_000).toISOString(),
  updatedAt: new Date(updatedAt).toISOString(),
  threadId: uuid(200 + n),
  sessionId: uuid(n),
  ...fields,
})

test("the sessions a terminal or another app runs are listed beside Mako's own, one row per Session, each as its process stands", () => {
  const activity = (status: ExternalThreadActivity["status"], detail?: string): ExternalThreadActivity => {
    const read: ExternalThreadActivity = { provider: "claude", since: NOW - 5_000, status }
    if (detail !== undefined) read.detail = detail
    return read
  }
  const live = summary("c-1", NOW - 1_000, { status: "running", nativeId: "native-1" })
  live.threadPath = nativeRow(1, 0).path
  // Another session's file this conversation reads too (a reopen journal's binding).
  live.nativePaths = [nativeRow(31, 0).path]
  const rows = ownedSessions(host([live], {
    native: [
      // Mako's own conversation's session: that conversation's row says it.
      nativeRow(1, NOW - 1_000),
      // Waiting on a person in the terminal, and at work there.
      nativeRow(21, NOW - 2_000),
      nativeRow(22, NOW - 3_000, { harness: "codex" }),
      // Two sessions of one Session (a conversation that went on in another harness): the newer is the row.
      nativeRow(23, NOW - 9_000),
      nativeRow(24, NOW - 4_000, { sessionId: uuid(23), threadId: uuid(223) }),
      // At rest, within the week; and older than the list keeps.
      nativeRow(25, NOW - 6_000),
      nativeRow(26, NOW - SYNC_WINDOW_MS - 1),
      // Deleted or archived by its harness; moved to the cloud; never placed in a Thread.
      nativeRow(27, NOW - 1_000, { archived: true }),
      nativeRow(28, NOW - 1_000, { nativeArchived: true }),
      nativeRow(29, NOW - 1_000),
      nativeRow(30, NOW - 1_000, { sessionId: undefined }),
      nativeRow(31, NOW - 1_000),
    ],
    activity: {
      [nativeRow(21, 0).path]: activity("needs-input", "Approve: rm -rf dist"),
      [nativeRow(22, 0).path]: activity("active"),
      [nativeRow(25, 0).path]: activity("open"),
    },
    executions: { [uuid(29)]: { state: "elsewhere", owner: { kind: "cloud", runtime: RuntimeIdSchema.parse(uuid(901)) }, generation: 2 } },
  }))
  assert.deepEqual(rows.map((each) => [each.conversation, each.state]), [
    ["c-1", "working"],
    [nativeConversation(uuid(21)), "waiting"],
    [nativeConversation(uuid(22)), "working"],
    [nativeConversation(uuid(23)), "idle"],
    [nativeConversation(uuid(25)), "idle"],
  ])
  assert.equal(rows[0]?.nativeId, "native-1", "a conversation names its native session too")
  assert.equal(rows[0]?.capture, undefined, "and is called as itself")
  const waiting = rows[1]
  assert.equal(waiting?.waitingOn, "Approve: rm -rf dist")
  assert.equal(waiting?.waitingFor, "needs-you", "a terminal's harness says only that it waits for input")
  assert.equal(waiting?.title, "Terminal session 21")
  assert.equal(waiting?.folder, "/Users/ana/api")
  assert.deepEqual(waiting?.capture, { path: nativeRow(21, 0).path }, "its device opens it by the path its catalog reads it at")
  assert.equal(rows[3]?.nativeId, "native-24", "the newer of a Session's two sessions")
  assert.deepEqual(rows.map((each) => each.openElsewhere), [undefined, undefined, undefined, undefined, true], "the one its app has open, at rest, wears the ring this Mac's rail draws")
  const held = ownedSessions(host([], {
    native: [nativeRow(41, NOW - 1_000, { locked: true }), nativeRow(42, NOW - 2_000, { locked: true, heldBy: "Mako's host (pid 81)" })],
  }))
  assert.deepEqual(held.map((each) => each.openElsewhere), [true, undefined], "a session file its app locks is open there; one another Mako host holds is still Mako's")
  assert.equal(nativeConversation(uuid(21)), nativeConversation(uuid(21)), "named from its Session, the same on every device")
})

test("a report reads the Thread store once for every row's Session and once for their Threads, however many rows it has", () => {
  const sources = host(Array.from({ length: 40 }, (_, index) => summary(`c-${index + 1}`, NOW - index * 1_000)), {
    native: Array.from({ length: 40 }, (_, index) => nativeRow(100 + index, NOW - index * 1_000)),
    title: "Webhooks",
  })
  const executions: number[] = []
  const titles: number[] = []
  const rows = ownedSessions({
    ...sources,
    executions: (sessions) => (executions.push(sessions.length), sources.executions(sessions)),
    titles: (threads) => (titles.push(threads.length), sources.titles(threads)),
  })
  assert.equal(rows.length, 80)
  assert.deepEqual({ executions, titles }, { executions: [80], titles: [41] }, "one read of the 80 Sessions, one of their 41 Threads")
})

test("a link older than version 6 hears neither a session Mako hasn't opened nor native IDs", () => {
  const rows: ReportedSession[] = [
    { ...row(1), nativeId: "native-1" },
    { ...row(2), nativeId: "native-2", capture: { path: "/Users/ana/native-2.jsonl" } },
  ]
  assert.deepEqual(rowsForLink(rows, 6), rows)
  assert.deepEqual(rowsForLink(rows, 5), [row(1)])
  assert.equal(rows[0]?.nativeId, "native-1", "the rows themselves are left as they were")
})

const row = (n: number, state: ReportedSession["state"] = "idle"): ReportedSession => ({ session: uuid(n), thread: uuid(100), conversation: `c-${n}`, harness: "codex", state, createdAt: new Date(NOW).toISOString(), activityAt: new Date(NOW).toISOString(), generation: 1 })

const gateway = createFakeGateway()
const newLink = () => gateway.connectRuntime()

test("a link hears everything owned first, then only what changed and what went; a new link hears everything again", async () => {
  const reporter = new SessionReporter()
  const link = await newLink()
  const rows = Array.from({ length: 250 }, (_, index) => row(index + 1))
  const first = reporter.reports(link, rows)
  assert.equal(first.length, 2, "rows go 200 to a report")
  assert.equal(first[0]?.owned?.length, 250, "the first says every Session it owns")
  assert.equal(first[1]?.owned, undefined)
  reporter.sent(rows)
  assert.deepEqual(reporter.reports(link, rows), [], "nothing changed: nothing said")
  const changed = [row(1, "working"), ...rows.slice(1, 249)]
  const next = reporter.reports(link, changed)
  assert.deepEqual(next.map((report) => [report.listed.map((each) => each.conversation), report.gone.map((each) => each.session)]), [[["c-1"], [uuid(250)]]])
  reporter.sent(changed)
  const fresh = reporter.reports(await newLink(), changed)
  assert.equal(fresh[0]?.owned?.length, 249, "a new link: everything again")
})

test("reader enrollment requires one current journal and its matching published desktop row", async () => {
  const item = row(1)
  const scope = { ...item, runtimeId: `d-${uuid(900)}` }
  let held = [listed(1)]
  let enrollment = "first"
  const publication = {
    review: false, conversations: new Set([item.conversation]), threads: new Set([item.thread]),
    sessions: new Set([item.session]), natives: new Map<string, string>(),
  }
  const publisher = new SessionPublisher({
    rows: () => [item], held: () => held, enrollment: () => enrollment, publication: () => publication,
    now: () => NOW, schedule: () => {},
  })
  const current = () => publisher.readerPublished(scope, "first")
  assert.equal(current(), false)
  publisher.report({ link: await newLink(), served: { version: 6, sessions: () => true, ephemeral: () => false, live: () => true } })
  assert.equal(current(), true)
  for (const change of [{ generation: item.generation + 1 }, { runtimeId: `d-${uuid(901)}` }, { thread: uuid(15) }])
    assert.equal(publisher.readerPublished({ ...scope, ...change }, "first"), false)
  held = [{ ...listed(1), generation: item.generation + 1 }]
  assert.equal(current(), false)
  held = [listed(1), { ...listed(2), conversation: item.conversation }]
  assert.equal(current(), false)
  held = [listed(1)]
  publication.review = true
  assert.equal(current(), false)
  publication.review = false
  publication.conversations.clear()
  assert.equal(current(), false)
  publication.conversations.add(item.conversation)
  assert.equal(current(), true)
  enrollment = "next"
  assert.equal(current(), false)
  publisher.report(undefined)
  assert.equal(publisher.readerPublished(scope, enrollment), false)
  publisher.close()
})

test("the owner limit can split a Thread without losing its overflow from history", async () => {
  let now = NOW
  const last = LISTED_PER_OWNER + 1
  const sessions = Array.from({ length: last }, (_, i) => summary(`c-${i + 1}`, NOW - i, { nativeId: String(i + 1) }))
  const overflow: string[][] = []
  const report = () => ownedSessions(host(sessions), rows => overflow.push(rows.map(item => item.session)))
  const publisher = new SessionPublisher({
    rows: report,
    rowsOf: () => ({ rows: ownedSessions(host(sessions)), threads: new Set([uuid(100)]) }),
    now: () => now, schedule: () => {},
  })
  const link = { link: await newLink(), served: { version: 6, sessions: () => true, ephemeral: () => false, live: () => true } }
  publisher.report(link)
  assert.equal(publisher.listed()?.length, LISTED_PER_OWNER)
  assert.deepEqual(overflow, [[uuid(last)]])
  sessions[last - 1]!.createdAt = NOW + 1
  publisher.conversationMoved(`c-${last}`)
  now += 2_000
  publisher.report(link)
  assert.equal(publisher.listed()?.length, LISTED_PER_OWNER)
  assert.equal(publisher.listed()?.[0]?.session, uuid(last))
  assert.deepEqual(overflow, [[uuid(last)], [uuid(last - 1)]])
})

test("a publisher reports when something changed, reconciles every few minutes regardless, and relays a conversation's updates only while watched on that link", async () => {
  let now = NOW
  let rows = [row(1)]
  const sent: SessionsReport[] = []
  const live: string[] = []
  const served = (version = 5) => ({ version, sessions: (report: SessionsReport) => (sent.push(report), true), ephemeral: () => false, live: (conversation: string, event: Payload) => (live.push(`${conversation} ${event.text.length > 0}`), true) })
  const soon: Array<{ run: () => void; afterMs: number }> = []
  // The link the host serves now, as its account holds it: what a report soon after a change goes on, as the tick's does.
  let serving: SessionLink | undefined
  const work = namedWork()
  const computedAs: (string | undefined)[] = []
  const publisher = new SessionPublisher({
    rows: () => (computedAs.push(work.current()), rows),
    now: () => now,
    reportNow: () => publisher.report(serving),
    work,
    schedule: (run, afterMs) => { soon.push({ run, afterMs }) },
  })
  publisher.changed()
  assert.equal(soon.length, 0, "before a link, a change waits for the tick")
  const link = { link: await newLink(), served: served() }
  serving = link
  publisher.report(link)
  assert.equal(sent.length, 1)
  publisher.report(link)
  assert.equal(sent.length, 1, "not again within the second")
  now += 2_000
  publisher.report(link)
  assert.equal(sent.length, 1, "nothing changed: nothing recomputed")
  rows = [row(1, "working")]
  publisher.changed()
  publisher.changed()
  assert.deepEqual(soon.map((each) => each.afterMs), [200], "a change asks for a report soon, once")
  soon.shift()?.run()
  assert.equal(sent.length, 2, "and the report goes then, not at the next tick")
  assert.equal(computedAs.at(-1), REPORT_WORK, "named as the tick's job is, so what it reads in is counted to it")
  rows = [row(1, "waiting")]
  publisher.changed()
  soon.shift()?.run()
  assert.equal(sent.length, 2, "within the second of the last, it waits for the tick")
  now += 2_000
  // The link changed between the change and its report: the report goes on the one served now, never the one before.
  const replaced: SessionsReport[] = []
  const replacement = { link: await newLink(), served: { ...served(), sessions: (report: SessionsReport) => (replaced.push(report), true) } }
  rows = [row(1, "working")]
  publisher.changed()
  serving = replacement
  soon.shift()?.run()
  assert.deepEqual([sent.length, replaced.length], [2, 1], "reported on the link served when it went")
  serving = link
  now += 2_000
  publisher.report(link)
  assert.equal(sent.length, 3, "and back on the first, everything again")
  rows = [row(1, "idle")]
  now += 31_000
  publisher.report(link)
  assert.equal(sent.length, 3, "half a minute on, nothing changed by an event, nothing recomputed")
  now += SWEEP_MS
  publisher.report(link)
  assert.equal(sent.length, 4, "the reconcile finds what changed without an event")

  // SAFETY: a batch as a live driver sends one, filled only as far as the publisher reads it (its conversation).
  const batch = (conversation: string) => encodeRuntimeEvent({ type: "live-batch", batch: { id: conversation, revision: 2, updates: [] } } as never)
  publisher.event("event", batch("c-1"))
  assert.deepEqual(live, [], "nobody watches")
  publisher.watch(link.link, ["c-1"])
  publisher.event("event", batch("c-1"))
  publisher.event("event", batch("c-2"))
  assert.deepEqual(live, ["c-1 true"])
  // A new link: what was watched on the old one isn't watched here until this one says so.
  const next = { link: await newLink(), served: served() }
  publisher.report(next)
  publisher.event("event", batch("c-1"))
  assert.deepEqual(live, ["c-1 true"])
  publisher.watch(next.link, ["c-1"])
  publisher.event("event", batch("c-1"))
  assert.deepEqual(live, ["c-1 true", "c-1 true"])
  // The host's own batches, as its conversations emit them: relayed only while watched, as their encoded line.
  // SAFETY: a host event as a live driver emits one, filled only as far as the publisher reads it.
  const own = (conversation: string) => ({ type: "live-batch", batch: { id: conversation, revision: 3, updates: [] } }) as never
  publisher.own(own("c-2"))
  assert.deepEqual(live, ["c-1 true", "c-1 true"], "its own batch nobody watches goes nowhere")
  publisher.own(own("c-1"))
  assert.deepEqual(live, ["c-1 true", "c-1 true", "c-1 true"], "its own batch a device watches goes to it")
  // A gateway older than the frame hears nothing.
  const older = new SessionPublisher({ rows: () => rows, now: () => now, schedule: () => {} })
  const before = sent.length
  older.report({ link: await newLink(), served: served(4) })
  assert.equal(sent.length, before)
})

test("a row says what its owner's rail shows of it: the project it's filed under and that project's checkout, its worktree, its earlier agents, its background work", () => {
  const heads = new Map<string, CheckoutHead>([["/Users/ana/api", { kind: "rebasing", name: "pricing-table" }], ["/Users/ana/site", { kind: "branch", name: "main", linked: { path: "/Users/ana/site", repoRoot: "/Users/ana/site" } }]])
  const live = summary("c-1", NOW - 1_000, { cwd: "/Users/ana/.mako/worktrees/api-3f2a/retry-webhooks/src" })
  live.nativeIds = [{ provider: "devin", nativeId: "d-1" }, { provider: "claude", nativeId: "cl-1" }, { provider: "claude", nativeId: "cl-2" }, { provider: "codex", nativeId: "cx-1" }]
  const waiting = summary("c-2", NOW - 2_000, { cwd: "/Users/ana/site" })
  const sources: ReportSources = {
    ...host([live, waiting], { work: [work("c-2", "running")], native: [nativeRow(41, NOW - 3_000, { cwd: "/Users/ana/api-wt/payments", worktrees: [{ path: "/Users/ana/api-wt", repoRoot: "/Users/ana/api" }], lineage: [{ harness: "devin" }] })] }),
    worktree: (folder) => (folder.startsWith("/Users/ana/.mako/worktrees/api-3f2a/retry-webhooks") ? { project: `/Users/ana/api${folder.slice("/Users/ana/.mako/worktrees/api-3f2a/retry-webhooks".length)}`, branch: "mako/retry-webhooks" } : undefined),
    head: (project) => heads.get(project),
    background: (id) => (id === "c-2" ? 25 : undefined),
  }
  const rows = ownedSessions(sources)
  const row = (conversation: string) => rows.find((each) => each.conversation === conversation)
  assert.deepEqual(row("c-1")?.project, { folder: "/Users/ana/api/src" }, "a Thread worktree's Session is filed under the project it was made from, at the same place inside")
  assert.deepEqual(row("c-1")?.worktree, { branch: "mako/retry-webhooks" })
  assert.deepEqual(row("c-1")?.lineage, ["devin", "claude"], "the agents it ran in before its current one, each once in a row")
  assert.equal(row("c-1")?.background, undefined, "nothing left running: no count")
  assert.deepEqual(row("c-2")?.project, { folder: "/Users/ana/site", head: { kind: "branch", name: "main" } }, "the project's checkout, without where its main checkout is")
  assert.deepEqual([row("c-2")?.state, row("c-2")?.background], ["working", 25], "at work on what its ended turn left running, and how many")
  const terminal = rows.find((each) => each.capture)
  assert.deepEqual(terminal?.project, { folder: "/Users/ana/api/payments" }, "a terminal's session in a linked worktree is filed under its main checkout")
  assert.deepEqual(terminal?.lineage, ["devin"])
  heads.set("/Users/ana/api/src", { kind: "branch", name: "main" })
  assert.deepEqual(ownedSessions(sources).find((each) => each.conversation === "c-1")?.project?.head, { kind: "branch", name: "main" }, "once the project's checkout is read, its rows say it")
  assert.equal(conversationShown({ session: { id: "c-3", status: "running" }, working: "running", waitingOn: () => undefined, background: 3 }).background, undefined, "a turn at work is at work, whatever else runs")
})

test("a row in a worktree made from a worktree is filed under the project, live or not, and when the worktree between them is gone", () => {
  const trees = "/Users/ana/.mako/worktrees"
  const base = "0".repeat(40)
  const thread = (n: number) => ThreadIdSchema.parse(`00000000-0000-4000-8000-00000000010${n}`)
  // This Mac's Thread worktrees: an Apex's of the project, its Fin's made from that, and a Fin's whose Apex's was removed.
  const made = [
    { thread: thread(1), path: `${trees}/api-1/apex`, repoRoot: "/Users/ana/api", project: "/Users/ana/api", branch: "mako/apex", base, createdAt: 0 },
    { thread: thread(2), path: `${trees}/apex-2/fin`, repoRoot: `${trees}/api-1/apex`, project: `${trees}/api-1/apex`, branch: "mako/fin", base, createdAt: 0 },
    ...["web", "api"].flatMap((name) => [
      { thread: thread(5), path: `${trees}/suite-1/parent/${name}`, repoRoot: `/Users/someone/suite/${name}`, project: "/Users/someone/suite", branch: "mako/parent", base, createdAt: 0 },
      { thread: thread(6), path: `${trees}/parent-2/retry/${name}`, repoRoot: `${trees}/suite-1/parent/${name}`, project: `${trees}/suite-1/parent`, branch: "fix/retry", base, createdAt: 0 },
    ]),
    { thread: thread(3), path: `${trees}/old-3/fin/web`, repoRoot: `${trees}/suite-1/old/web`, project: `${trees}/suite-1/old`, branch: "mako/left", base, createdAt: 0 },
  ]
  // What hosts remember of checkouts that are gone: the removed Apex's, and a Fin's of it retired since.
  const folder = mkdtempSync(join(tmpdir(), "mako-report-origins-"))
  try {
    const memory = join(folder, "worktree-origins.json")
    const seenAt = Date.now()
    writeFileSync(memory, JSON.stringify({ worktrees: { [`${trees}/suite-1/old`]: { repoRoot: "/Users/ana/suite", seenAt }, [`${trees}/old-3/retired`]: { repoRoot: `${trees}/suite-1/old`, seenAt } } }))
    const origins = new WorktreeOrigins(memory)
    const sources: ReportSources = {
      ...host([
        summary("c-1", NOW - 1_000, { cwd: `${trees}/apex-2/fin/src` }),
        summary("c-2", NOW - 2_000, { cwd: `${trees}/old-3/fin` }),
        summary("c-3", NOW - 3_000, { cwd: `${trees}/old-3/retired` }),
        summary("c-4", NOW - 4_000, { cwd: "/Users/ana/site" }),
        summary("c-5", NOW - 5_000, { cwd: `${trees}/parent-2/retry` }),
      ], { native: [nativeRow(51, NOW - 5_000, { cwd: `${trees}/old-3/retired/web`, worktrees: [{ path: `${trees}/old-3/retired`, repoRoot: `${trees}/suite-1/old`, mirrors: true }] })] }),
      // As the host answers them (`core.ts`): the store's worktrees followed to the project, then what hosts remember.
      worktree: (at) => {
        const found = worktreeIn(made, at)
        return found && { project: projectFolderOf(found, at, made), branch: found.worktree.branch }
      },
      origin: (at) => origins.projectFolder(at),
    }
    const rows = ownedSessions(sources)
    const project = (conversation: string) => rows.find((each) => each.conversation === conversation)?.project
    assert.deepEqual(project("c-1"), { folder: "/Users/ana/api/src" }, "a Fin's worktree, made from its Apex's: the project's same folder")
    assert.deepEqual(project("c-2"), { folder: "/Users/ana/suite" }, "a Fin's checkout whose Apex's is gone: the project that one mirrored, as hosts remember it")
    assert.deepEqual(project("c-3"), { folder: "/Users/ana/suite" }, "a conversation in a checkout that's gone itself, which carries no worktrees")
    const nested = rows.find((each) => each.conversation === "c-5")
    assert.deepEqual([nested?.folder, nested?.project, nested?.worktree], [`${trees}/parent-2/retry`, { folder: "/Users/someone/suite" }, { branch: "fix/retry" }])
    assert.deepEqual(project("c-4"), { folder: "/Users/ana/site" }, "a project stays itself")
    assert.deepEqual(rows.find((each) => each.capture)?.project, { folder: "/Users/ana/suite/web" }, "a terminal's session told what its checkout was made from")
    assert.deepEqual(rows.find((each) => each.conversation === "c-2")?.worktree, { branch: "mako/left" }, "and its worktree is still its own")
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("a Windows row reported in the extended spelling is listed under the project its worktree was made from", () => {
  const main = "C:\\Users\\someone\\.mako\\projects\\shop"
  const apex = "C:\\Users\\someone\\.mako\\worktrees\\shop-1\\feat-lab"
  const fin = "C:\\Users\\someone\\.mako\\worktrees\\feat-lab-2\\feat-review"
  const base = "0".repeat(40)
  const made = [
    { thread: ThreadIdSchema.parse("00000000-0000-4000-8000-000000000201"), path: apex, repoRoot: main.replaceAll("\\", "/"), project: main, branch: "feat/lab", base, createdAt: 0 },
    { thread: ThreadIdSchema.parse("00000000-0000-4000-8000-000000000202"), path: fin, repoRoot: apex.replaceAll("\\", "/"), project: apex, branch: "feat/review", base, createdAt: 0 },
  ]
  const rows = ownedSessions({
    ...host([summary("c-1", NOW - 1_000, { cwd: `\\\\?\\${apex}` }), summary("c-2", NOW - 2_000, { cwd: `\\\\?\\${fin}` })]),
    worktree: (at) => {
      const found = worktreeIn(made, at)
      return found && { project: projectFolderOf(found, at, made), branch: found.worktree.branch }
    },
  })
  const listed = (conversation: string) => rows.find((each) => each.conversation === conversation)
  assert.deepEqual([listed("c-1")?.project, listed("c-1")?.worktree], [{ folder: main.replaceAll("\\", "/") }, { branch: "feat/lab" }])
  assert.deepEqual(listed("c-2")?.project, { folder: main.replaceAll("\\", "/") }, "a Fin's, made from its Apex's: never its Apex's worktree, named for a branch")
})

test("an Apex's row waits on its Fin's ask that's the person's, saying what it stood at under it, and its own ask goes first", () => {
  const fin = ThreadIdSchema.parse("00000000-0000-4000-8000-00000000f1f1")
  const asks = finAsking({ fin, name: "push-wording", line: "Which tone? Plain or friendly?", ask: { kind: "report", id: "report:1", options: [{ label: "Plain" }, { label: "x".repeat(120) }, ...Array.from({ length: 6 }, (_, index) => ({ label: `more ${index}` }))], recommended: 7 }, more: 2 })
  assert.deepEqual(asks?.asking, { fin, name: "push-wording", ask: "report:1", options: ["Plain", `${"x".repeat(79)}…`, "more 0", "more 1", "more 2", "more 3"], more: 2 }, "six options at most, each clipped, and a recommendation past them dropped")
  const allowedAsked: string[] = []
  const withheld = conversationShown({ session: { id: "apex", status: "ready" }, working: undefined,
    waitingOn: () => undefined, asking: () => asks, finAllowed: (asker) => (allowedAsked.push(asker), false) })
  assert.equal(withheld.asking, undefined)
  assert.equal(withheld.waitingOn, undefined, "a private Fin's question stays off its parent's account row")
  assert.deepEqual([...allowedAsked], [fin], "whether a Fin may be shown is asked of the Fin asking")
  conversationShown({ session: { id: "apex", status: "running" }, working: "running", waitingOn: () => undefined, asking: () => undefined, finAllowed: (asker) => (allowedAsked.push(asker), true) })
  assert.deepEqual([...allowedAsked], [fin], "and of nothing when no Fin asks: the publication behind it isn't read for every batch")
  const working = conversationShown({ session: { id: "apex", status: "running" }, working: "running", waitingOn: () => undefined, background: 2, asking: () => asks })
  assert.deepEqual({ state: working.state, waitingOn: working.waitingOn, waitingFor: working.waitingFor, under: working.asking?.under, background: working.background }, { state: "waiting", waitingOn: "push-wording: Which tone? Plain or friendly?", waitingFor: "question", under: "working", background: undefined })
  assert.equal(conversationShown({ session: { id: "apex", status: "ready" }, working: undefined, waitingOn: () => undefined, asking: () => asks }).asking?.under, "idle", "an Apex at rest under it rests")
  // What its own agent asked through Mako's tools leaves it working and waits on the person; its Fins stay on its row.
  const fins: ListedFin[] = [{ thread: ThreadIdSchema.parse(randomUUID()), name: "first", harness: "cursor", state: { kind: "working" }, startedAt: new Date(NOW).toISOString() }]
  const asked = conversationShown({ session: { id: "apex", status: "running" }, working: "running", waitingOn: () => undefined, background: 2, asking: () => asks, asked: () => ({ for: "needs-you", line: "Wants to move this Thread to the cloud" }), fins: () => fins })
  assert.deepEqual([asked.state, asked.waitingFor, asked.waitingOn, asked.background, asked.asking, asked.fins], ["waiting", "needs-you", "Wants to move this Thread to the cloud", undefined, undefined, fins])
  const own = conversationShown({ session: { id: "apex", status: "running" }, working: "waiting", waitingOn: () => ({ for: "approval", line: "Approve: git push" }), asking: () => asks })
  assert.deepEqual({ state: own.state, waitingOn: own.waitingOn, asking: own.asking }, { state: "waiting", waitingOn: "Approve: git push", asking: undefined }, "its own ask first")
  const approval = finAsking({ fin, name: "sheet-motion", line: "Approve: npm ci", ask: { kind: "approval", id: "a-1" }, more: 0 })
  assert.deepEqual(approval, { waiting: { for: "approval", line: "sheet-motion: Approve: npm ci" }, asking: { fin, name: "sheet-motion", ask: "a-1" } })
  // A limit's notice asks nothing and is no Fin's: no "has a question", and its line isn't cut short by a name.
  const notice = finAsking({ fin, name: "Usage", line: "Cursor is out until Sun 12:00 AM PST", ask: { kind: "report", id: "limit:cursor::1", options: [{ label: "Got it" }] }, more: 0 })
  assert.deepEqual(notice?.waiting, { for: "needs-you", line: "Cursor is out until Sun 12:00 AM PST" })
})

test("a Thread moving to the cloud says so on every row of it from the move's first step, each step once, and not after it ends", () => {
  let now = NOW
  const moves = new MovesUnderWay(() => now)
  const thread = uuid(100)
  const sources = { ...host([summary("c-1", NOW - 60_000), summary("c-2", NOW - 50_000)], { threads: { "c-2": 200 } }), moving: (id: string) => moves.of(id) }
  assert.equal(moves.stepped(thread, "m-1", { kind: "packing" }), true, "its first step is news to every list")
  assert.equal(moves.stepped(thread, "m-1", { kind: "packing", sent: { bytes: 10, of: 100 } }), false, "how far its upload got isn't: that goes to whoever watches it")
  const packing = ownedSessions(sources)
  assert.deepEqual(packing.find((row) => row.conversation === "c-1")?.move, { to: "cloud", step: "packing", since: new Date(NOW).toISOString() })
  assert.equal(packing.find((row) => row.conversation === "c-1")?.state, "idle", "its state is still what it was: it's still here")
  assert.equal(packing.find((row) => row.conversation === "c-2")?.move, undefined, "another Thread's rows say nothing")
  now += 5_000
  assert.equal(moves.stepped(thread, "m-1", { kind: "handing-over" }), true)
  assert.equal(ownedSessions(sources).find((row) => row.conversation === "c-1")?.move?.since, new Date(NOW + 5_000).toISOString(), "a step says when it began")
  assert.equal(moves.stepped(thread, "m-1", { kind: "moved", conversations: ["c-1"] }), true, "its end is news too")
  assert.equal(ownedSessions(sources).find((row) => row.conversation === "c-1")?.move, undefined)
  assert.equal(moves.stepped(thread, "m-1", { kind: "kept-here", reason: "x" }), false, "and only once")
  assert.equal(moves.stepped(undefined, "m-2", { kind: "packing" }), false, "a conversation the store can't place moves nothing it lists")
  // A move that stops running here without its last step (it threw after the release) is listed no longer.
  moves.stepped(thread, "m-4", { kind: "handing-over" })
  assert.equal(moves.ended("m-5"), false, "another move's end changes nothing")
  assert.equal(moves.of(thread)?.step, "handing-over")
  assert.equal(moves.ended("m-4"), true, "its end is news")
  assert.equal(moves.of(thread), undefined)
  assert.equal(moves.ended("m-4"), false, "and only once")
  // A Thread long idle is listed while it moves, as one at work is.
  moves.stepped(thread, "m-3", { kind: "packing" })
  const old = { ...sources, summaries: () => [summary("c-1", NOW - SYNC_WINDOW_MS * 3)], lastMoved: () => NOW - SYNC_WINDOW_MS * 3 }
  assert.equal(ownedSessions(old).length, 1)
  assert.equal(rowsForLink(ownedSessions(old), 10)[0]?.move, undefined, "a gateway before link version 11 hears the row without it")
})

test("a move's upload says how much went, a quarter second apart at most, and the whole at its end; a file already there adds nothing", () => {
  let now = NOW
  const said: MoveSent[] = []
  const progress = new SentProgress((sent) => said.push(sent), () => now)
  const first = progress.adding(4_000_000)
  first(1_000_000)
  first(2_000_000)
  now += SENT_EVERY_MS
  first(3_000_000)
  first(4_000_000)
  const second = progress.adding(1_000_000)
  now += SENT_EVERY_MS
  second(500_000)
  progress.done()
  assert.deepEqual(said, [
    { bytes: 1_000_000, of: 4_000_000 },
    { bytes: 3_000_000, of: 4_000_000 },
    { bytes: 4_500_000, of: 5_000_000 },
    { bytes: 5_000_000, of: 5_000_000 },
  ])
  const nothing: MoveSent[] = []
  new SentProgress((sent) => nothing.push(sent)).done()
  assert.deepEqual(nothing, [], "nothing to send: nothing said")
})

test("a move's steps go to a device watching the conversation it was asked from, as its window hears them, and nowhere else", async () => {
  const live: string[] = []
  const link = { link: await newLink(), served: { version: 11, sessions: () => true, ephemeral: () => false, live: (conversation: string, event: Payload) => (live.push(`${conversation} ${JSON.parse(splitRuntimeEventLine(event.text)?.payload ?? "{}").step?.kind}`), true) } }
  const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
  publisher.report(link)
  // SAFETY: a host event as the moves emit it.
  publisher.own({ type: "thread-move-step", conversationId: "c-1", move: "m-1", step: { kind: "packing" } } as never)
  assert.deepEqual(live, [], "nobody watches")
  publisher.watch(link.link, ["c-1"])
  // SAFETY: a host event as the moves emit it.
  publisher.own({ type: "thread-move-step", conversationId: "c-1", move: "m-1", step: { kind: "packing", sent: { bytes: 1, of: 2 } } } as never)
  // SAFETY: a host event as the moves emit it.
  publisher.own({ type: "thread-move-step", conversationId: "c-2", move: "m-2", step: { kind: "packing" } } as never)
  // SAFETY: a host event as the way back emits it.
  publisher.own({ type: "thread-return-step", conversationId: "c-1", move: "m-3", step: { kind: "bringing" } } as never)
  assert.deepEqual(live, ["c-1 packing", "c-1 bringing"])
})

test("a row whose last activity alone moved is said once it's moved a minute; with anything else a list shows, at once", async () => {
  const reporter = new SessionReporter()
  const link = await newLink()
  const at = (row: ReportedSession, ms: number): ReportedSession => ({ ...row, activityAt: new Date(NOW + ms).toISOString() })
  reporter.sent(reporter.reports(link, [row(1)]).flatMap((report) => report.listed))
  // A conversation streaming: its activity moves with every batch, and nothing else a list shows does.
  for (const ms of [1_000, 20_000, 40_000, ACTIVITY_REPORT_MS - 1]) {
    assert.deepEqual(reporter.reports(link, [at(row(1), ms)]), [], `nothing said ${ms} ms on`)
    reporter.sent([at(row(1), ms)])
  }
  const minute = reporter.reports(link, [at(row(1), ACTIVITY_REPORT_MS)])
  assert.equal(minute[0]?.listed[0]?.activityAt, new Date(NOW + ACTIVITY_REPORT_MS).toISOString(), "a minute after the one the link holds: said")
  reporter.sent([at(row(1), ACTIVITY_REPORT_MS)])
  const ended = reporter.reports(link, [at(row(1, "working"), ACTIVITY_REPORT_MS + 5_000)])
  assert.deepEqual(ended[0]?.listed.map((each) => [each.state, each.activityAt]), [["working", new Date(NOW + ACTIVITY_REPORT_MS + 5_000).toISOString()]], "with a state that moved, at once and with its activity")
  reporter.sent([at(row(1, "working"), ACTIVITY_REPORT_MS + 5_000)])
  // Its worktree's branch tracked since, the row idle: a continue clones what the row says, so it goes at once.
  const tracked = { ...at(row(1, "working"), ACTIVITY_REPORT_MS + 5_000), repository: { url: "https://github.com/octocat/Hello-World", branch: "master" } }
  assert.deepEqual(reporter.reports(link, [tracked])[0]?.listed.map((each) => each.repository), [tracked.repository], "a repository that moved: at once")
  reporter.sent([tracked])
  assert.deepEqual(reporter.reports(link, [tracked]), [], "said once")
})

test("a move alone, its start, each step and its end, is said at once: a row that differs only by its move isn't held as unchanged", async () => {
  const reporter = new SessionReporter()
  const link = await newLink()
  reporter.sent(reporter.reports(link, [row(1)]).flatMap((report) => report.listed))
  const since = new Date(NOW).toISOString()
  const moving = (step: string): ReportedSession => ({ ...row(1), move: { to: "cloud", step, since } })
  for (const step of ["packing", "uploading", "starting"]) {
    assert.deepEqual(reporter.reports(link, [moving(step)])[0]?.listed.map((each) => each.move?.step), [step], `${step}: said`)
    reporter.sent([moving(step)])
    assert.deepEqual(reporter.reports(link, [moving(step)]), [], `${step}: said once`)
  }
  assert.deepEqual(reporter.reports(link, [row(1)])[0]?.listed.map((each) => each.move), [undefined], "its end: said")
})

test("a row says when the person last sent its Session a message, from whichever device; Mako's and an agent's turns aren't theirs; a new one is said at once", async () => {
  const person = { kind: "person" } as const
  const requests = [
    { actor: person, createdAt: NOW - 50_000 },
    { createdAt: NOW - 40_000 },
    { actor: { kind: "service" } as const, createdAt: NOW - 30_000 },
    { actor: { kind: "agent" } as const, createdAt: NOW - 20_000 },
    { actor: person },
  ]
  assert.equal(personPromptedAt(requests), NOW - 40_000, "a goal's next turn and an agent's handoff aren't the person's; a host without a Thread store names nobody, and that's them")
  assert.equal(personPromptedAt([]), undefined)
  // SAFETY: the two fields `personPromptedAt` reads of an action.
  const steer = (createdAt: number, kind: "steer" | "compact") => ({ input: { kind }, createdAt }) as never
  assert.equal(personPromptedAt(requests, [steer(NOW - 10_000, "steer"), steer(NOW - 5_000, "compact")]), NOW - 10_000, "a steer into a running turn is a message; compacting isn't")

  const rows = ownedSessions(host([{ ...summary("c-1", NOW - 60_000), promptedAt: NOW - 10_000 }, summary("c-2", NOW - 30_000)]))
  assert.deepEqual(rows.map((row) => [row.conversation, row.promptedAt]), [["c-2", undefined], ["c-1", new Date(NOW - 10_000).toISOString()]], "the summary's time, said on the row; none while the person's sent nothing")
  assert.equal(conversationShown({ session: { id: "c-1", status: "running" }, working: "running", waitingOn: () => undefined, promptedAt: NOW - 1_000 }).promptedAt, new Date(NOW - 1_000).toISOString(), "a batch is checked against it by the row's own rule")

  const reporter = new SessionReporter()
  const link = await newLink()
  reporter.sent(reporter.reports(link, [row(1, "working")]).flatMap((report) => report.listed))
  const prompted = { ...row(1, "working"), activityAt: new Date(NOW + 1_000).toISOString(), promptedAt: new Date(NOW + 1_000).toISOString() }
  assert.equal(reporter.reports(link, [prompted])[0]?.listed[0]?.promptedAt, prompted.promptedAt, "a message into a turn already running is said at once, though its state didn't move: every rail moves its project")

  const started = nativeRow(1, NOW - 5_000)
  const nativeRows = ownedSessions(host([], { native: [started] }))
  assert.equal(nativeRows[0]?.createdAt, new Date(nativeStartedAt(started)!).toISOString(), "a terminal session starts when the rail says it did, the one rule every rail ranks it by")
  assert.equal(nativeRows[0]?.promptedAt, undefined, "and no host saw its prompts arrive")
})

test("a journal says when the person last sent it a message without being read whole, as its resident snapshot does", () => {
  const root = mkdtempSync(join(tmpdir(), "mako-prompted-"))
  try {
    const snapshot = auditSnapshot(3)
    snapshot.requests = snapshot.requests.map((request, index) => ({ ...request, createdAt: NOW + index * 1_000, actor: index === 2 ? { kind: "service", name: "goal" } : request.actor }))
    const journal = new LiveJournal(root, snapshot.session.id)
    journal.commit(snapshot)
    journal.close()
    const reopened = new LiveJournal(root, snapshot.session.id)
    assert.equal(reopened.summary()?.promptedAt, NOW + 1_000, "the goal's turn after the person's isn't theirs")
    assert.equal(personPromptedAt(snapshot.requests, snapshot.control?.actions), NOW + 1_000, "the same time a loaded one's summary reads")
    reopened.close()
    const file = join(root, `${snapshot.session.id}.sqlite`)
    const raw = new DatabaseSync(file)
    raw.exec("DELETE FROM prompted")
    raw.close()
    const older = new LiveJournal(root, snapshot.session.id)
    assert.equal(older.summary()?.promptedAt, NOW + 1_000, "a journal from before it was kept reads its requests")
    older.close()
    const read = new DatabaseSync(file, { readOnly: true })
    assert.deepEqual({ ...read.prepare("SELECT at, requests FROM prompted").get() }, { at: NOW + 1_000, requests: 3 }, "once: it keeps the answer, and how many requests it read")
    read.close()
    // An older build that knows nothing of `prompted` takes a message in, and leaves the row as it was.
    const elder = new DatabaseSync(file)
    elder.prepare("INSERT INTO requests VALUES (?, ?)").run(uuid(9), JSON.stringify({ ...snapshot.requests[0], id: uuid(9), createdAt: NOW + 9_000 }))
    elder.close()
    const upgraded = new LiveJournal(root, snapshot.session.id)
    assert.equal(upgraded.summary()?.promptedAt, NOW + 9_000, "a request the row didn't count is read again, never a stale time")
    upgraded.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a batch that moves what a list shows of its conversation is reported on the next turn, whatever the second's pacing; a batch that moves nothing a list shows waits; a state that flaps is said ten times a second at most", async () => {
  let now = NOW
  let rows = [row(1)]
  let shown: ConversationShown = { state: "idle" }
  const sent: SessionsReport[] = []
  const soon: Array<{ run: () => void; afterMs: number }> = []
  let serving: SessionLink | undefined
  const publisher = new SessionPublisher({
    rows: () => rows,
    shown: (conversation) => (conversation === "c-1" ? shown : undefined),
    now: () => now,
    reportNow: () => publisher.report(serving),
    schedule: (run, afterMs) => { soon.push({ run, afterMs }) },
  })
  serving = { link: await newLink(), served: { version: 6, sessions: (report: SessionsReport) => (sent.push(report), true), ephemeral: () => false, live: () => true } }
  publisher.report(serving)
  assert.equal(sent.length, 1, "everything, on a new link")
  // SAFETY: a host event as a live driver emits one, filled only as far as the publisher reads it.
  const batch = (conversation = "c-1") => ({ type: "live-batch", batch: { id: conversation, revision: 3, updates: [] } }) as never
  publisher.own(batch())
  assert.deepEqual(soon.map((each) => each.afterMs), [0], "the first batch heard of it is looked at on the next turn")
  soon.shift()?.run()
  assert.equal(sent.length, 1, "nothing a list shows changed: nothing said")
  now += 200
  // Tokens: every batch is checked, none moves the list.
  for (let token = 0; token < 50; token++) publisher.own(batch())
  publisher.own(batch("c-2"))
  assert.equal(soon.length, 0, "a batch that moves nothing a list shows asks for nothing")
  // The turn starts: said on the next turn, not at the tick, though the last report was a fifth of a second ago.
  shown = { state: "working" }
  rows = [row(1, "working")]
  publisher.own(batch())
  publisher.own(batch())
  assert.deepEqual(soon.map((each) => each.afterMs), [0], "once, on the next turn")
  soon.shift()?.run()
  assert.deepEqual(sent.at(-1)?.listed.map((each) => each.state), ["working"], "said within the second of the last report")
  // Two changes a moment apart (an approval asked, then answered): gathered into the report on the next turn.
  shown = { state: "waiting", waitingOn: "Approve: npm test" }
  publisher.own(batch())
  shown = { state: "working" }
  publisher.own(batch())
  assert.deepEqual(soon.map((each) => each.afterMs), [0], "gathered, on the next turn")
  soon.shift()?.run()
  // A tool call on and off, over and over: ten reports in any second, and the next waits for the second to pass.
  const waits: number[] = []
  for (let flap = 0; flap < 10; flap++) {
    shown = { state: flap % 2 ? "working" : "waiting", waitingOn: flap % 2 ? undefined : "Approve: npm test" }
    publisher.own(batch())
    waits.push(soon[0]?.afterMs ?? -1)
    if (waits.at(-1)! > 0) break
    soon.shift()?.run()
  }
  // Three went at NOW and NOW + 200 (the first look, the turn starting, the approval): seven more go at once.
  assert.deepEqual(waits, [0, 0, 0, 0, 0, 0, 0, 800], "held to ten a second")
  now += 800
  rows = [row(1, "idle")]
  shown = { state: "idle" }
  publisher.own(batch())
  soon.shift()?.run()
  assert.deepEqual([soon.length, sent.at(-1)?.listed.map((each) => each.state)], [0, ["idle"]], "what stands when it goes is what's said")
  // A Thread renamed or a Session archived here: no batch says it, and it's reported at once all the same.
  now += 1_000
  for (const event of [{ type: "thread-titles", titles: [] }, { type: "thread-archives" }]) {
    // SAFETY: host events as the Thread store emits them, filled only as far as the publisher reads them (their type).
    publisher.own(event as never)
    assert.deepEqual(soon.map((each) => each.afterMs), [0], `${event.type}: reported on the next turn`)
    soon.shift()?.run()
    now += 200
  }
  // A change before any link waits for the link's first report, which says everything.
  const later = new SessionPublisher({ rows: () => rows, shown: () => ({ state: "working" }), now: () => now, reportNow: () => {}, schedule: (run, afterMs) => { soon.push({ run, afterMs }) } })
  later.own(batch())
  assert.equal(soon.length, 0, "no link yet: nothing to report on")
})

test("an Apex's row says its Fins; a change to them alone waits a quarter second for the others with it, and anything else still goes at once", async () => {
  let rows = [row(1)]
  const fin = (name: string, state: ListedFin["state"]): ListedFin => ({ thread: ThreadIdSchema.parse(randomUUID()), name, harness: "cursor", state, startedAt: new Date(NOW).toISOString() })
  let shown: ConversationShown = { state: "working", fins: [fin("one", { kind: "working", step: "Reading a" })] }
  const sent: SessionsReport[] = []
  const soon: Array<{ run: () => void; afterMs: number }> = []
  let serving: SessionLink | undefined
  const publisher = new SessionPublisher({
    rows: () => rows,
    shown: (conversation) => (conversation === "c-1" ? shown : undefined),
    now: () => NOW,
    reportNow: () => publisher.report(serving),
    schedule: (run, afterMs) => { soon.push({ run, afterMs }) },
  })
  serving = { link: await newLink(), served: { version: 19, sessions: (report: SessionsReport) => (sent.push(report), true), ephemeral: () => false, live: () => true } }
  publisher.report(serving)
  // SAFETY: a host event as a live driver emits one, filled only as far as the publisher reads it.
  const batch = () => ({ type: "live-batch", batch: { id: "c-1", revision: 3, updates: [] } }) as never
  publisher.own(batch())
  soon.shift()?.run()
  for (const step of ["Reading b", "Reading c", "Editing d"]) {
    shown = { ...shown, fins: [fin("one", { kind: "working", step })] }
    publisher.own(batch())
  }
  assert.deepEqual(soon.map((each) => each.afterMs), [FINS_COALESCE_MS], "three steps of a Fin: one report, a quarter second on")
  rows = [{ ...row(1), fins: shown.fins }]
  soon.shift()?.run()
  assert.deepEqual(soon.map((each) => each.afterMs), [0], "then on the next turn, as any change")
  soon.shift()?.run()
  assert.deepEqual(sent.at(-1)?.listed.map((each) => each.fins?.[0]?.state), [{ kind: "working", step: "Editing d" }], "what stands when it goes is what's said")
  shown = { state: "waiting", waitingOn: "Approve: git push", fins: shown.fins }
  publisher.own(batch())
  assert.deepEqual(soon.map((each) => each.afterMs), [0], "the Apex's own change goes on the next turn, its Fins with it")
  assert.deepEqual(conversationShown({ session: { id: "apex", status: "running" }, working: "running", waitingOn: () => undefined, fins: () => shown.fins }).fins, shown.fins, "the row says the Fins its roster lists")
  assert.equal(conversationShown({ session: { id: "apex", status: "running" }, working: "running", waitingOn: () => undefined, fins: () => undefined }).fins, undefined)
})

test("a Thread's Fins go on its newest Session's row alone, not each of its rows: one roster in the list, however many Sessions", async () => {
  const roster: ListedFin[] = Array.from({ length: 65 }, (_, n) => ({ thread: ThreadIdSchema.parse(uuid(500 + n)), name: `Fin ${n} looking at the build`, harness: "claude", state: { kind: "ended", outcome: "done", reason: "Found the cause and fixed it in the reporter" }, startedAt: new Date(NOW - n * 60_000).toISOString() }))
  // An Apex's Thread as this Mac's busiest is: 14 Sessions, each row made with the Thread's whole roster.
  const sessions = Array.from({ length: 14 }, (_, n): ReportedSession => ({ ...row(n + 1), order: n, fins: roster }))
  const sent: SessionsReport[] = []
  const publisher = new SessionPublisher({ rows: () => sessions, now: () => NOW, reportNow: () => {}, schedule: () => {} })
  publisher.report({ link: await newLink(), served: { version: 19, sessions: (report: SessionsReport) => (sent.push(report), true), ephemeral: () => false, live: () => true } })
  const listed = sent.flatMap((report) => report.listed)
  assert.deepEqual(listed.filter((each) => each.fins).map((each) => each.session), [uuid(14)], "on the newest Session's row")
  assert.deepEqual(listed.find((each) => each.fins)?.fins, roster, "whole")
  const bytes = (rows: readonly ReportedSession[]) => Buffer.byteLength(JSON.stringify(rows))
  console.log(`a Thread of 14 Sessions and 65 Fins: ${bytes(sessions)} bytes listed before, ${bytes(listed)} now`)
  assert.ok(bytes(listed) * 5 < bytes(sessions))
  assert.deepEqual(publisher.named()?.filter((each) => each.fins).length, 1, "and so in the list this host's other readers take")
})

test("a report the account never applied is put right within the hour: every row is told again whole, as on a new link", async () => {
  let now = NOW
  let rows = [row(1, "working"), row(2)]
  const account = new Map<string, ReportedSession>()
  let dropping = false
  const sent: SessionsReport[] = []
  const publisher = new SessionPublisher({ rows: () => rows, now: () => now, reportNow: () => {}, schedule: () => {} })
  const serving: SessionLink = { link: await newLink(), served: { version: 19, sessions: (report: SessionsReport) => {
    sent.push(report)
    // The link took it; the account's list didn't (the gateway's call to it failed).
    if (dropping) return true
    if (report.owned) for (const session of account.keys()) if (!report.owned.some((owned) => owned.session === session)) account.delete(session)
    for (const listed of report.listed) account.set(listed.session, listed)
    for (const gone of report.gone) account.delete(gone.session)
    return true
  }, ephemeral: () => false, live: () => true } }
  publisher.report(serving)
  assert.deepEqual([...account.values()].map((each) => each.state), ["working", "idle"])
  // The turn ends, and a Session goes; the account hears neither.
  dropping = true
  rows = [row(1)]
  now += 2_000
  publisher.showsChanged()
  publisher.report(serving)
  dropping = false
  for (let at = 2_000; at < RESEND_MS; at += SWEEP_MS) {
    now = NOW + at
    publisher.report(serving)
  }
  assert.deepEqual([...account.values()].map((each) => each.state), ["working", "idle"], "within the hour, as it was")
  now = NOW + RESEND_MS + 2_000
  publisher.report(serving)
  assert.deepEqual([...account.values()].map((each) => [each.session, each.state]), [[uuid(1), "idle"]], "told whole again: the row put right, the Session gone")
  const resent = sent.at(-1)
  assert.ok(resent?.owned, "as on a new link")
})

test("a row's Fins read on another device count, order and say each Fin as its owner's roster does, for any roster", () => {
  const cut = (line: string | undefined) => line?.slice(0, 100)
  // SAFETY: a blocked Fin's ask, filled only as far as `listedFinState` reads it (it drops the ask whole).
  const states: ChildState[] = [
    { kind: "queued", reason: "place-full", ahead: 3 }, { kind: "queued", reason: "tree-running", ahead: 0 }, { kind: "starting", step: "launching" },
    { kind: "working", step: `Running ${"x".repeat(400)}` }, { kind: "working", phase: "Reading the brief" }, { kind: "working" }, { kind: "idle" },
    { kind: "blocked", question: "Which branch?", on: "person", ask: { id: "a-1", kind: "question" } as never }, { kind: "blocked", question: "Plain or friendly?", on: "lead" },
    { kind: "blocked", question: "Approve: npm ci", on: "approval" }, { kind: "ended", outcome: "done" }, { kind: "ended", outcome: "failed", reason: "exit 1" }, { kind: "ended", outcome: "stopped" },
    { kind: "queued", reason: "tree-running", ahead: 0, after: ["li-protocol", "x".repeat(300)] }, { kind: "queued", reason: "tree-running", ahead: 1, after: ["li-flage"], held: "li-flage" },
    { kind: "queued", reason: "place-full", ahead: 0, refused: `It didn't start: ${"x".repeat(300)}` }, { kind: "queued", reason: "tree-running", ahead: 0, apexStopped: true },
    { kind: "ended", outcome: "done", decision: { question: "Merge #371?", on: "person", ask: { id: "d-1", kind: "question" } } }, { kind: "ended", outcome: "done", decision: { question: "Pick one", on: "lead", ask: { id: "d-2", kind: "question" } } },
    { kind: "ended", outcome: "stopped", reason: "out of usage", unfinished: true }, { kind: "working", answered: { by: "person", answer: `Merge ${"x".repeat(390)}` } },
    { kind: "idle", waitingOn: [{ kind: "pull-request", ref: "Verbiflow/mako#386", repository: "Verbiflow/mako", number: 386, until: "checks" }, { kind: "person", what: "merge" }, { kind: "other", text: "the deploy" }], since: NOW - 60_000 },
    // What a roster says that no selector reads: it stays with the owner.
    { kind: "blocked", question: "Which?", on: "person", waitingOn: [{ kind: "person", what: "merge" }] }, { kind: "ended", outcome: "done", waitingOn: [{ kind: "other", text: "the deploy" }] },
  ]
  let seed = 7
  const next = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n)
  for (let run = 0; run < 300; run++) {
    const roster: NativeAgent[] = Array.from({ length: next(LISTED_FINS) + 1 }, (_, index) => {
      const state = states[next(states.length)]!
      const at = NOW - next(10_000) * 1_000
      return { nativeId: `mako-child:${index}`, title: `fin-${index}`, work: "agent", background: true, state: entryState(state), bindingId: CHILDREN_BINDING, provider: ["cursor", "claude", "codex"][next(3)]!, observedAt: at, startedAt: at, child: { thread: ThreadIdSchema.parse(randomUUID()), name: `fin-${index}`, origin: "started", state } }
    })
    const fins = listedFins(roster)!
    assert.ok(ReportedSessionSchema.parse({ ...row(1), fins }), "what the owner lists, the protocol carries")
    const elsewhere = finsAsChildren(ListedSessionSchema.parse({ ...row(1), runsOn: { kind: "device", deviceId: uuid(9) }, listedAt: new Date(NOW).toISOString(), fins }).fins)
    assert.deepEqual(rollup(orderedChildren(elsewhere)), rollup(roster), "the same counts every surface shows")
    assert.deepEqual(orderedChildren(elsewhere).map((agent) => agent.child?.thread), orderedChildren(roster).map((agent) => agent.child?.thread), "in the same order")
    assert.deepEqual(elsewhere.map((agent) => childWord(childStateOf(agent))), orderedChildren(roster).map((agent) => childWord(childStateOf(agent))), "each with the same word")
    assert.deepEqual(elsewhere.map((agent) => cut(childLine(childStateOf(agent), NOW))), orderedChildren(roster).map((agent) => cut(childLine(childStateOf(agent), NOW))), "and the same line, as far as a row keeps of it")
    assert.ok(finsAsChildren(fins) === finsAsChildren(fins), "the same entries while the row's Fins are")
  }
  assert.equal(listedFins([]), undefined, "an Apex with no Fins says none")
})

test("what a conversation's batch is checked against is what its row says", () => {
  const sessions = [summary("c-1", NOW, { title: "Fix the build" }), summary("c-2", NOW), summary("c-3", NOW, { status: "failed" })]
  const working = new Map<string, LifecycleWork["status"]>([["c-1", "waiting"], ["c-2", "running"]])
  const asked: Waiting = { for: "question", line: "A question: which branch?" }
  const waitingOn = (id: string) => (id === "c-1" ? asked : undefined)
  const listed = ownedSessions(host(sessions, { work: [...working].map(([id, status]) => work(id, status)), waiting: { "c-1": asked } }))
  for (const each of sessions) {
    const listedRow = listed.find((candidate) => candidate.conversation === each.session.id)
    const { state, title, waitingOn: on, waitingFor } = listedRow ?? {}
    assert.deepEqual(conversationShown({ session: each.session, working: working.get(each.session.id), waitingOn }), { state, ...title !== undefined && { title }, ...on !== undefined && { waitingOn: on }, ...waitingFor !== undefined && { waitingFor } })
  }
  assert.equal(listed.find((row) => row.conversation === "c-1")?.waitingFor, "question")
})

test("a cloud machine's tick and an account with no link report on one publisher: the list is worked out once, not each second as a new link's", async () => {
  let now = NOW
  let computed = 0
  const sent: SessionsReport[] = []
  const publisher = new SessionPublisher({ rows: () => (computed++, [row(1)]), now: () => now, schedule: () => {} })
  const link = { link: await newLink(), served: { version: 6, sessions: (report: SessionsReport) => (sent.push(report), true), ephemeral: () => false, live: () => true } }
  publisher.report(link)
  for (let second = 0; second < 20; second++) {
    now += 1_000
    publisher.report(undefined)
    publisher.report(link)
  }
  assert.deepEqual([computed, sent.length], [1, 1], "nothing changed, the link is the one it was")
  // A report that didn't go is said again in full on the next tick, as on a new link.
  const refusing = { ...link, served: { ...link.served, sessions: () => false } }
  const changed = new SessionPublisher({ rows: () => (computed++, [row(1)]), now: () => now, schedule: () => {} })
  changed.report(refusing)
  now += 1_000
  changed.report(link)
  assert.equal(sent.length, 2)
  assert.ok(sent.at(-1)?.owned, "everything again")
})

test("a batch reworks its own conversation's row, never the whole list; the whole list is worked out on a structural change and at the reconcile", async () => {
  let now = NOW
  let whole = 0
  const asked: string[][] = []
  const sent: SessionsReport[] = []
  let activity = NOW
  const rowOf = (n: number) => ({ ...row(n, "working"), activityAt: new Date(activity).toISOString() })
  const publisher = new SessionPublisher({
    rows: () => (whole++, [row(1), row(2), row(3)]),
    rowsOf: (conversations) => {
      asked.push([...conversations])
      return { rows: [...conversations].map((conversation) => rowOf(Number(conversation.slice(2)))), threads: new Set<string>() }
    },
    now: () => now,
    schedule: () => {},
  })
  const link = { link: await newLink(), served: { version: 6, sessions: (report: SessionsReport) => (sent.push(report), true), ephemeral: () => false, live: () => true } }
  publisher.report(link)
  assert.equal(whole, 1)
  // SAFETY: a host event as a live driver emits one, filled only as far as the publisher reads it.
  const batch = (conversation: string) => ({ type: "live-batch", batch: { id: conversation, revision: 3, updates: [] } }) as never
  for (let second = 1; second <= 10; second++) {
    activity = NOW + second * 1_000
    publisher.own(batch("c-2"))
    now += 1_000
    publisher.report(link)
  }
  assert.equal(whole, 1, "a working conversation's batches don't rework the whole list")
  assert.equal(asked.length, 10)
  assert.ok(asked.every((each) => each.length === 1 && each[0] === "c-2"), "each report reworks the conversation its batches came for")
  assert.deepEqual(sent.slice(1).map((each) => each.listed.map((listed) => `${listed.conversation} ${listed.state}`)), [["c-2 working"]], "and says its row alone, once, as it changed")
  assert.equal(publisher.listed()?.length, 3, "the rest of the list stays")
  now += 1_000
  publisher.report(link)
  assert.equal(asked.length, 10, "nothing moved, nothing is worked out")
  publisher.showsChanged()
  now += 1_000
  publisher.report(link)
  assert.equal(whole, 2, "a change of the list itself (an archive, a rename) reworks it whole")
  now += 30_000
  publisher.own(batch("c-1"))
  publisher.report(link)
  assert.equal(whole, 2, "half a minute on, a batch still reworks its own row alone")
  now += SWEEP_MS
  publisher.own(batch("c-1"))
  publisher.report(link)
  assert.equal(whole, 3, "and the reconcile, a few minutes after the last whole one, reworks it whole, for what moves without an event")
})

test("a conversation's work moving with no batch (a checkpoint released, a start settled) reworks its row alone, on the next turn", async () => {
  let now = NOW
  let whole = 0
  const asked: string[][] = []
  const sent: SessionsReport[] = []
  let state: ReportedSession["state"] = "working"
  const soon: Array<() => void> = []
  let serving: SessionLink | undefined
  const publisher = new SessionPublisher({
    rows: () => (whole++, [row(1), row(2, state)]),
    rowsOf: (conversations) => {
      asked.push([...conversations])
      return { rows: [...conversations].map((conversation) => row(Number(conversation.slice(2)), state)), threads: new Set<string>() }
    },
    now: () => now,
    reportNow: () => publisher.report(serving),
    schedule: (run) => { soon.push(run) },
  })
  serving = { link: await newLink(), served: { version: 6, sessions: (report: SessionsReport) => (sent.push(report), true), ephemeral: () => false, live: () => true } }
  publisher.report(serving)
  state = "idle"
  publisher.conversationMoved("c-2")
  assert.equal(soon.length, 1, "asked for at once, as a change a list shows")
  now += 10
  soon.shift()!()
  assert.equal(whole, 1, "the whole list isn't worked out")
  assert.deepEqual(asked, [["c-2"]], "its own row is")
  assert.deepEqual(sent.at(-1)!.listed.map((each) => `${each.conversation} ${each.state}`), ["c-2 idle"], "and goes now, not at the reconcile")
})

test("a Fin qualifies by its own work or start when its parent is expired or has no path", async () => {
  const cutoff = NOW - SYNC_WINDOW_MS
  const old = cutoff - 1
  const power = { onBattery: true, lowPower: true, percent: 10 }
  const fin = (id: number, state: ListedFin["state"], at = old): ListedFin => ({
    thread: ThreadIdSchema.parse(uuid(200 + id)), name: `Fin ${id}`, harness: "claude", state, startedAt: new Date(at).toISOString(),
  })
  const fins = [
    fin(2, { kind: "working" }), fin(3, { kind: "ended", outcome: "done" }, cutoff), fin(4, { kind: "ended", outcome: "done" }),
    fin(5, { kind: "blocked", question: "Continue?", on: "person" }), fin(6, { kind: "working" }), fin(7, { kind: "working" }),
    fin(8, { kind: "working" }), fin(9, { kind: "working" }), fin(10, { kind: "working" }), fin(11, { kind: "working" }), fin(12, { kind: "working" }),
  ]
  const rows = ownedSessions({ ...host([summary("c-1", old, { nativeId: "parent" })]), fins: () => fins })
  assert.equal(rows.length, 1)
  const parent = rows[0]!
  const refs = [2, 3, 4, 5, 6, 7, 8, 9, 11, 12].map(id => nativeRow(id, NOW, { archived: id === 6, nativeArchived: id === 7 }))
  const window = new ReportWindow(refs)
  const hidden = new Set([threadArchiveKey({ kind: "file", path: nativeRow(8, NOW).path }), threadArchiveKey({ kind: "native", provider: "claude", nativeId: "native-9" })])
  // Both still have local paths. One moved away and the other now belongs to a different parent.
  const lookup = window.fins(hidden, child => child === uuid(211) ? undefined : child === uuid(212) ? uuid(101) : parent.thread)
  const agents = new Map([[parent.thread, [...refs, nativeRow(10, NOW), refs[0]!]]])
  const select = (row: ReportedSession, path?: string, now = NOW) => uploadScope([row], power, () => path, now, agents, lookup)
  const ids = (scope: SyncScope) => scope.sessions.map(item => item.nativeId)
  const expected = ["native-2", "native-5", "native-3"]
  assert.deepEqual(ids(select(parent, "/parent")), expected)
  assert.deepEqual(ids(select({ ...parent, activityAt: new Date(NOW).toISOString() })), expected)
  assert.deepEqual(ids(select({ ...parent, nativeId: undefined })), expected)
  assert.deepEqual(ids(select(parent, "/parent", NOW + 1)), expected.slice(0, 2))
  assert.deepEqual(select({ ...parent, state: "working" }, "/parent").sessions.map(item => [item.nativeId, item.tier]), [
    ["parent", "now"], ["native-2", "now"], ["native-5", "now"], ["native-3", "week"],
  ], "working in the parent cannot turn an old Fin into live work")
  assert.deepEqual(ids(select({ ...parent, fins: undefined }, "/parent")), [])
  assert.deepEqual(select(parent).sessions.map(item => [item.thread, item.busy, item.tier]), [
    [parent.thread, true, "now"], [parent.thread, true, "now"], [parent.thread, false, "week"],
  ])
  const scopes: SyncScope[] = []
  const link = { id: "fixture", base: "https://example.com", authorization: randomUUID() }
  const uploads = new SessionUploads({
    rows: () => rows, agents: () => agents, fins: () => lookup, path: () => undefined,
    natives: () => new Map([["claude\nnative-2", uuid(2)]]),
    links: async () => ({ state: "on", copies: link, originals: link }), power: async () => power,
    scope: async scope => { scopes.push(scope) }, copies: async () => {}, originals: async () => {},
    status: async () => null, backfill: async () => undefined, now: () => NOW,
  })
  await uploads.tick()
  assert.deepEqual(ids(scopes[0]!), ["native-2"], "only native IDs attributed to this account can upload")
  assert.equal(scopes[0]?.paused, true)
  assert.equal(scopes[0]?.inventory?.history, "paused")
})

test("a look at the uploads that left something undone says so, and one that didn't, doesn't", async () => {
  const link = { id: "l-1", base: "https://gateway.test/", authorization: "Bearer t" }
  let refuse = true
  let throwLinks = false
  const uploads = new SessionUploads({
    rows: () => [row(1)],
    path: () => undefined,
    links: async () => {
      if (throwLinks) throw new Error("the account didn't answer")
      return { state: "on", copies: link, originals: { ...link, id: "l-2" } }
    },
    power: async () => ({ onBattery: false, percent: undefined, lowPower: false }),
    scope: async () => {},
    copies: async () => { if (refuse) throw new Error("the catalog's process was busy") },
    originals: async () => {},
    status: async () => null,
    backfill: async () => undefined,
    now: () => NOW,
  })
  await uploads.tick()
  assert.equal(uploads.needsRetry(), true, "links the catalog didn't take are tried again on their own")
  refuse = false
  await uploads.tick()
  assert.equal(uploads.needsRetry(), false, "taken, nothing's left")
  throwLinks = true
  await assert.rejects(uploads.tick())
  assert.equal(uploads.needsRetry(), true, "a look that threw is tried again")
})

test("journal and native edits replace just their Thread, including siblings that aged out together", async () => {
  let now = NOW
  const cutoff = NOW - SYNC_WINDOW_MS
  const old = cutoff - 1
  const journals = [summary("c-1", old), summary("c-2", old), summary("c-3", old), summary("c-4", NOW)]
  const moved = { "c-1": cutoff }
  const thread = uuid(100)
  const native = (at: number) => nativeRow(5, at, { threadId: thread })
  const window = new ReportWindow([native(old), nativeRow(6, NOW, { threadId: thread, archived: true }), nativeRow(7, NOW, { threadId: thread }), nativeRow(8, NOW)])
  const sources = {
    ...host(journals, { moved, threads: { "c-4": 104 }, archived: ["c-3"], native: window.rows }),
    now: () => now,
    publication: {
      conversations: new Set(journals.map(item => item.session.id)), sessions: new Set([1, 2, 3, 4, 5, 6, 8].map(uuid)),
      threads: new Set([thread, uuid(104), uuid(208)]), review: false,
      natives: new Map([5, 6, 8].map(n => [`claude\nnative-${n}`, uuid(n)])),
    },
  }
  const store = {
    journalPlacement: sources.placement,
    threadConversations: (threads: Iterable<string>) => {
      assert.deepEqual([...threads], [thread])
      return new Map([[thread, [["c-1"], ["c-2"], ["c-3"]]]])
    },
  }
  const sent: SessionsReport[] = []
  let whole = 0
  const reads: number[][] = []
  const publisher = new SessionPublisher({
    rows: () => (whole++, ownedSessions(sources)),
    rowsOf: (ids, paths) => {
      const affected = window.affected(ids, paths, store)
      assert.ok(affected)
      const { only, natives, threads } = affected
      reads.push([only.size, natives.length])
      return { rows: ownedSessions({ ...sources, summaries: () => journals.filter(item => only.has(item.session.id)), native: () => natives }), threads }
    },
    now: () => now, schedule: () => {},
  })
  const link = { link: await newLink(), served: { version: 19, sessions: (report: SessionsReport) => (sent.push(report), true), ephemeral: () => false, live: () => true } }
  const check = (count: number) => {
    publisher.report(link)
    const listed = publisher.listed()!
    assert.equal(listed.length, count)
    const sorted = (rows: readonly ReportedSession[]) => [...rows].sort((a, b) => a.session.localeCompare(b.session))
    assert.deepEqual(sorted(listed), sorted(ownedSessions(sources)))
    now += 2_000
  }
  check(5)
  const unrelated = publisher.listed()!.find(item => item.session === uuid(8))
  publisher.conversationMoved("c-2")
  check(2)
  moved["c-1"] = now
  publisher.conversationMoved("c-1")
  check(5)
  const frames = sent.length
  publisher.conversationMoved("c-2")
  publisher.nativeChanged(native(old).path)
  check(5)
  assert.equal(sent.length, frames, "unchanged siblings send no edits or removals")
  moved["c-1"] = old
  publisher.conversationMoved("c-1")
  check(2)
  assert.ok(window.update(native(now)))
  publisher.nativeChanged(native(now).path)
  check(5)
  publisher.conversationMoved("c-2")
  check(5)
  assert.equal(publisher.listed()!.find(item => item.session === uuid(8)), unrelated)
  assert.equal(whole, 1)
  assert.deepEqual(reads, Array.from({ length: 6 }, () => [3, 3]))
  assert.equal(window.affected(new Set(), new Set(["/gone"]), store), undefined)
  publisher.close()
})

test("a native session's write or catalog row reworks its own rows, never the whole list; one gone from the window reworks it whole", async () => {
  let now = NOW
  let whole = 0
  const native: string[][] = []
  const sent: SessionsReport[] = []
  let gone = false
  // Three native sessions at /n/1, /n/2 and /n/3, their rows s-1 to s-3; /n/2's goes working.
  let second: ReportedSession["state"] = "idle"
  const nativeRow = (n: number, state: ReportedSession["state"] = "idle") => ({ ...row(n, state), thread: uuid(200 + n), conversation: `native:${n}`, session: `s-${n}` })
  const publisher = new SessionPublisher({
    rows: () => (whole++, [nativeRow(1), nativeRow(2, second), nativeRow(3)]),
    rowsOf: (_, paths) => {
      native.push([...paths])
      if (gone) return undefined
      const rows = [...paths].map((path) => nativeRow(Number(path.slice(3)), path === "/n/2" ? second : "idle"))
      return { rows, threads: new Set(rows.map((each) => each.thread)) }
    },
    now: () => now,
    schedule: () => {},
  })
  const link = { link: await newLink(), served: { version: 6, sessions: (report: SessionsReport) => (sent.push(report), true), ephemeral: () => false, live: () => true } }
  publisher.report(link)
  assert.equal(whole, 1)
  for (let tick = 1; tick <= 10; tick++) {
    second = tick % 2 ? "working" : "idle"
    publisher.nativeChanged("/n/2")
    now += 1_000
    publisher.report(link)
  }
  assert.equal(whole, 1, "a native session writing all the while doesn't rework the whole list")
  assert.equal(native.length, 10)
  assert.ok(native.every((each) => each.length === 1 && each[0] === "/n/2"), "each report reworks the session that moved")
  assert.ok(sent.slice(1).every((each) => each.listed.length === 1 && each.listed[0]!.session === "s-2"), "and says its row alone")
  assert.equal(publisher.listed()?.length, 3, "the rest of the list stays")
  now += 1_000
  publisher.report(link)
  assert.equal(native.length, 10, "nothing moved, nothing is worked out")
  gone = true
  publisher.nativeChanged("/n/3")
  now += 1_000
  publisher.report(link)
  assert.equal(whole, 2, "a session the window no longer holds can't be told apart: the whole list is worked out")
  gone = false
  publisher.changed()
  now += 1_000
  publisher.report(link)
  assert.equal(whole, 3, "a structural change (a catalog rescan) reworks it whole")
})

test("a watched conversation's batch too large for the gateway goes as the notice to read it again, as a cloud Thread's does", async () => {
  const live: string[] = []
  const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
  const link = { link: await newLink(), served: { version: 6, sessions: () => true, ephemeral: () => false, live: (_conversation: string, event: Payload) => (live.push(event.text), true) } }
  publisher.report(link)
  publisher.watch(link.link, ["c-1"])
  // SAFETY: a batch as a live driver sends one, filled only as far as the gateway's bound reads it.
  const batch = (text: string) => encodeRuntimeEvent({ type: "live-batch", batch: { id: "c-1", revision: 7, epoch: "e-1", updates: [{ kind: "text", text }] } } as never)
  publisher.event("event", batch("a line"))
  publisher.event("event", batch("x".repeat(MAX_EVENT_BYTES)))
  assert.equal(live.length, 2)
  assert.ok(live.every((line) => Buffer.byteLength(line) <= MAX_EVENT_BYTES), "nothing over the gateway's bound")
  const notice = splitRuntimeEventLine(live[1]!)
  assert.deepEqual(JSON.parse(notice?.payload ?? "{}"), { type: "live-batch", batch: { id: "c-1", revision: 7, epoch: "e-1", updates: [], historyChanged: true } }, "its history changed, at its revision: the watcher reads it again")
  assert.ok(live[0]!.includes("a line"), "one that fits goes whole")
})

test("a watched conversation's kept update holds its lines alone, not a page patch only a direct watcher reads", async () => {
  const collect: () => void = (setFlagsFromString("--expose-gc"), runInNewContext("gc"))
  const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
  const link = { link: await newLink(), served: { version: 6, sessions: () => true, ephemeral: () => false, live: () => true } }
  publisher.report(link)
  publisher.watch(link.link, ["c-1"])
  // Published, then let go of by its caller, as the host's conversations do: only what the publisher kept holds it.
  const published = () => {
    const patched = { id: "c-1", revision: 8, epoch: "e-1", updates: [], basePatch: { from: 40, entries: [{ type: "text", id: "answer-41", text: "x".repeat(64 * 1024) }] } }
    // SAFETY: a batch as a live driver sends one, with the page patch a reader of form 4 is sent in its notice's place.
    const event = encodeRuntimeEvent({ type: "live-batch", batch: { id: "c-1", revision: 8, epoch: "e-1", updates: [], historyChanged: true }, patched } as never)
    publisher.event("event", event)
    assert.ok(Object.getOwnPropertyDescriptor(event, "patched")?.get, "its gateway line didn't write the patch, which no gateway watcher reads (`payloadFor`)")
    return new WeakRef(patched)
  }
  const patch = published()
  await new Promise((resolve) => setTimeout(resolve, 0))
  collect()
  assert.equal(patch.deref(), undefined, "kept to be sent again on a new link, it doesn't keep the patch")
})

/** What a watched conversation's line a gateway was sent says of its batch: its revision, and whether to read it again. */
const SentBatchSchema = z.object({ batch: z.object({ revision: z.number(), historyChanged: z.boolean().optional() }).loose() })

test("a watched conversation's updates go out on a link as soon as it's served; what the gateway didn't relay goes again on the next, from what it says it got, once; past what's kept, its watchers read it again", async () => {
  type Sent = { revision: number; n?: number; historyChanged?: boolean }
  const live: Sent[] = []
  const served = { version: 9, sessions: () => true, ephemeral: () => false, live: (_conversation: string, event: Payload, numbered?: { n: number }) => {
    const parts = splitRuntimeEventLine(event.text)
    const { batch } = SentBatchSchema.parse(JSON.parse(parts?.payload ?? "{}"))
    live.push({ revision: batch.revision, ...(numbered && { n: numbered.n }), ...(batch.historyChanged && { historyChanged: true }) })
    return true
  } }
  const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
  // SAFETY: a batch as a live driver sends one, filled only as far as the publisher reads it.
  const batch = (revision: number) => encodeRuntimeEvent({ type: "live-batch", batch: { id: "c-1", revision, epoch: "e-1", updates: [] } } as never)
  const first = { link: await newLink(), served }
  publisher.linked(first)
  publisher.watch(first.link, ["c-1"])
  publisher.event("event", batch(1))
  publisher.event("event", batch(2))
  assert.deepEqual(live.map((each) => each.revision), [1, 2], "sent on the link served, with no report first")
  const [one, two] = live.map((each) => each.n!)
  assert.ok(one! < two!, "numbered, rising")
  // The link drops: 2 went into it and was lost; 3 and 4 come while it's down, kept.
  publisher.report(undefined)
  publisher.event("event", batch(3))
  publisher.event("event", batch(4))
  assert.equal(live.length, 2)
  // The gateway on the new link says it relayed 1: 2, 3 and 4 go, in order, under their numbers. Said before or after
  // the link is served, the same.
  const second = { link: await newLink(), served }
  publisher.watch(second.link, ["c-1"], { "c-1": one! })
  assert.equal(live.length, 2, "not before the link is served")
  publisher.linked(second)
  assert.deepEqual(live.slice(2).map((each) => [each.revision, each.n]), [[2, two], [3, two! + 1], [4, two! + 2]])
  assert.deepEqual(publisher.readings(), { watched: 1, compact: 0, patched: 0, negotiated: false, resent: 3, notices: 0 }, "Diagnostics counts what went again")
  // Said again with the same word, nothing goes twice.
  publisher.watch(second.link, ["c-1"], { "c-1": two! + 2 })
  assert.equal(live.length, 5)
  // Down while more went by than is kept: its watchers are told to read it again, at the newest revision.
  publisher.report(undefined)
  for (let revision = 5; revision < 5 + 1_100; revision++) publisher.event("event", batch(revision))
  const third = { link: await newLink(), served }
  publisher.linked(third)
  publisher.watch(third.link, ["c-1"], { "c-1": two! + 2 })
  assert.deepEqual(live.slice(5).map(({ revision, historyChanged }) => [revision, historyChanged]), [[1_104, true]], "one notice, at the newest revision, nothing else")
  assert.equal(publisher.readings().notices, 1)
  // A conversation no longer watched keeps nothing.
  publisher.watch(third.link, [])
  publisher.event("event", batch(2_000))
  publisher.watch(third.link, ["c-1"], { "c-1": 1 })
  assert.equal(live.length, 6)
})

for (const [kept, floor] of [
  ["kept nowhere", undefined],
  ["kept on a data root it can't write to", "unwritable"],
] as const) test(`a host started again with its clock behind what the gateway relayed of its last run, its numbers ${kept}, numbers above it, so a watcher on an open link hears its next batch`, async () => {
  const runtimeId = `d-${randomUUID()}`
  // Under a file, so the reservation can be neither read nor written: each start counts from its clock.
  const blocked = join(mkdtempSync(join(tmpdir(), "mako-numbers-")), "file")
  writeFileSync(blocked, "")
  // SAFETY: a batch as a live driver sends one, filled only as far as the publisher and the watcher read it.
  const batch = (revision: number) => encodeRuntimeEvent({ type: "live-batch", batch: { id: "c-1", revision, epoch: "e-1", updates: [] } } as never)
  /** A host's publisher on a new runtime link of its own, as a host starting serves one; its numbers begin at `clock`. */
  const host = async (clock: number) => {
    const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => clock, schedule: () => {},
      ...(floor && { numbers: numberFloor(join(blocked, "root"), clock) }) })
    const link = await gateway.connectRuntime()
    const served = await serveRuntime(link, { runtimeId, build: "restart-numbers", handle: async () => { throw new Error("This proof makes no host calls") },
      watch: (ids, after, forms) => publisher.watch(link, ids, after, forms) })
    publisher.linked({ link, served })
    return { publisher, served }
  }
  const watching = async (publisher: SessionPublisher) => {
    for (const end = Date.now() + 5_000; publisher.readings().watched === 0;) {
      assert.ok(Date.now() < end, "the gateway says the conversation is watched")
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
  const watcher = (await gateway.connectClient({ kind: "client", client: "web", deviceId: randomUUID() })).subscribe({ stream: sessionStream(runtimeId, "c-1"), after: 0 })
  await watcher.next(5_000)
  const heard = async () => SentBatchSchema.parse(JSON.parse(splitRuntimeEventLine((await watcher.next(2_000)).event.text)?.payload ?? "{}")).batch.revision
  const first = await host(1_000_000)
  await watching(first.publisher)
  first.publisher.event("event", batch(1))
  first.publisher.event("event", batch(2))
  assert.deepEqual([await heard(), await heard()], [1, 2])
  // The host goes and starts again, its clock now behind the numbers its last run gave: the gateway's watcher stays.
  first.served.close()
  const again = await host(500_000)
  await watching(again.publisher)
  again.publisher.event("event", batch(3))
  assert.equal(await heard().catch(() => "not heard"), 3, "the new run's batch reaches the watcher, not taken for one relayed already")
  watcher.close?.()
  again.served.close()
})

test("past what's kept on a new link, its watchers read the conversation again at its newest batch, whatever went after it", async () => {
  const live: Array<{ revision: number; historyChanged?: boolean } | string> = []
  const served = { version: 11, sessions: () => true, ephemeral: () => false, live: (_conversation: string, event: Payload) => {
    const line = readEventLine(event.text)
    if (line?.type !== "live-batch") return (live.push(line?.type ?? "unread"), true)
    const { batch } = SentBatchSchema.parse(JSON.parse(line.payload))
    live.push({ revision: batch.revision, ...(batch.historyChanged && { historyChanged: true }) })
    return true
  } }
  // SAFETY: a batch as a live driver sends one, filled only as far as the publisher reads it.
  const batch = (revision: number) => encodeRuntimeEvent({ type: "live-batch", batch: { id: "c-1", revision, epoch: "e-1", updates: [] } } as never)
  // SAFETY: a host event as the moves emit it.
  const step = () => ({ type: "thread-move-step", conversationId: "c-1", move: "m-1", step: { kind: "packing" } }) as never
  for (const after of ["one step", "more steps than are kept"]) {
    live.length = 0
    const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
    const first = { link: await newLink(), served }
    publisher.linked(first)
    publisher.watch(first.link, ["c-1"])
    // Down while more went by than is kept, a move's steps last.
    publisher.report(undefined)
    for (let revision = 1; revision <= 1_100; revision++) publisher.event("event", batch(revision))
    for (let each = after === "one step" ? 1 : 1_100; each > 0; each--) publisher.own(step())
    const second = { link: await newLink(), served }
    publisher.linked(second)
    publisher.watch(second.link, ["c-1"], { "c-1": 0 })
    assert.deepEqual(live, [{ revision: 1_100, historyChanged: true }], `${after} after the newest batch: one notice, at its revision`)
    assert.equal(publisher.readings().notices, 1)
  }
})

for (const [what, skipped] of [
  ["an event too large for the gateway", "too-large"],
  ["a batch of a conversation no longer published", "unpublished"],
] as const) test(`${what} while the gateway's link is down isn't sent, and a new link's watchers are told to read the conversation again, not resent what's kept as if nothing were missing`, () => {
  const sent: Array<{ link: string; revision?: number; historyChanged?: boolean }> = []
  let relayed = 0
  const published = new Set(["c"])
  const publication = { review: true, sessions: new Set<string>(), threads: new Set<string>(), conversations: published, natives: new Map<string, string>() }
  const publisher = new SessionPublisher({ rows: () => [], schedule: () => undefined, publication: () => publication })
  const served = (name: string) => ({ version: BASE_PATCH_LIVE_VERSION, sessions: () => true, ephemeral: () => false, live: (_conversation: string, event: Payload, numbered?: { n: number }) => {
    if (name === "first") relayed = numbered!.n
    const line = readEventLine(event.text)
    // SAFETY: a batch as this publisher wrote it, read only for its revision and whether it says to read again.
    const batch = line?.type === "live-batch" ? (JSON.parse(line.payload) as { batch: { revision: number; historyChanged?: true } }).batch : undefined
    sent.push({ link: name, ...(batch && { revision: batch.revision, ...(batch.historyChanged && { historyChanged: true }) }) })
    return true
  } })
  // SAFETY: links the publisher only compares.
  const [first, second] = [{} as never, {} as never]
  // SAFETY: a link the gateway served, holding only what the publisher sends on.
  publisher.linked({ link: first, served: served("first") } as never)
  publisher.watch(first, ["c"], undefined, { c: COMPACT_LIVE_FORM })
  let revision = 0
  // SAFETY: a batch as a live driver sends one, filled only as far as the publisher reads it.
  const batch = () => publisher.event("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: "c", revision: ++revision, epoch: "e-1", updates: [] } } as never))
  batch()
  // The host's link drops and a new one comes up; the gateway hasn't said what it watches on it yet.
  // SAFETY: as the first, a served link holding only what the publisher sends on.
  publisher.linked({ link: second, served: served("second") } as never)
  batch()
  if (skipped === "too-large") {
    // SAFETY: a move's step as the moves emit it, with more bytes than the gateway carries.
    publisher.own({ type: "thread-move-step", conversationId: "c", move: "m-1", step: { kind: "packing", detail: "x".repeat(MAX_EVENT_BYTES + 1) } } as never)
    batch()
  } else {
    published.delete("c")
    batch()
    published.add("c")
    batch()
  }
  assert.deepEqual(sent, [{ link: "first", revision: 1 }])
  publisher.watch(second, ["c"], { c: relayed }, { c: COMPACT_LIVE_FORM })
  assert.deepEqual(sent.filter((one) => one.link === "second"), [{ link: "second", revision, historyChanged: true }], "one notice, at the newest batch")
  publisher.close()
})

test("past what's kept on a new link where only a move's steps went by, its watchers aren't told to read the conversation again, no notice is counted, and the steps still kept go again", async () => {
  const live: string[] = []
  const served = { version: 11, sessions: () => true, ephemeral: () => false, live: (_conversation: string, event: Payload) => (live.push(readEventLine(event.text)?.type ?? "unread"), true) }
  // SAFETY: a batch as a live driver sends one, filled only as far as the publisher reads it.
  const batch = (revision: number) => encodeRuntimeEvent({ type: "live-batch", batch: { id: "c-1", revision, epoch: "e-1", updates: [] } } as never)
  // SAFETY: a host event as the moves emit it.
  const step = () => ({ type: "thread-move-step", conversationId: "c-1", move: "m-1", step: { kind: "packing" } }) as never
  const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
  const first = { link: await newLink(), served }
  publisher.linked(first)
  publisher.watch(first.link, ["c-1"])
  for (let revision = 1; revision <= 5; revision++) publisher.event("event", batch(revision))
  assert.equal(live.length, 5)
  // Down while more of a move's steps went by than is kept; the gateway relayed every batch.
  publisher.report(undefined)
  for (let each = 0; each < 1_100; each++) publisher.own(step())
  live.length = 0
  const second = { link: await newLink(), served }
  publisher.linked(second)
  publisher.watch(second.link, ["c-1"], { "c-1": NOW + 5 })
  assert.equal(publisher.readings().notices, 0, "nothing to read again")
  assert.deepEqual([...new Set(live)], ["thread-move-step"])
  assert.equal(live.length, GATEWAY_KEPT.updates, "every step still kept, the newest last")
})

test("what's kept after a resend counts each line kept, its compact one where its watchers read it, so a conversation keeps no more than its bound", async () => {
  const live: Array<{ revision: number; historyChanged?: boolean }> = []
  const served = { version: 9, sessions: () => true, ephemeral: () => false, live: (_conversation: string, event: Payload) => {
    const { batch } = SentBatchSchema.parse(JSON.parse(readEventLine(event.text)?.payload ?? "{}"))
    live.push({ revision: batch.revision, ...(batch.historyChanged && { historyChanged: true }) })
    return true
  } }
  const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
  // Each kept compact alone, as no watcher reads only the whole form, about 200 KB a line: two fit in what a
  // conversation keeps (512 KB), three don't.
  const text = "x".repeat(200 * 1024)
  // SAFETY: a batch as a live driver sends one, with its compact form, filled only as far as the publisher reads it.
  const batch = (revision: number) => encodeRuntimeEvent({ type: "live-batch", batch: { id: "c-1", revision, epoch: "e-1", updates: [{ kind: "text", text }] },
    compact: { id: "c-1", revision, epoch: "e-1", updates: [{ kind: "text", text }] } } as never)
  const first = { link: await newLink(), served }
  publisher.linked(first)
  publisher.watch(first.link, ["c-1"], undefined, { "c-1": COMPACT_LIVE_FORM })
  publisher.report(undefined)
  publisher.event("event", batch(1))
  publisher.event("event", batch(2))
  // A new link: the gateway relayed neither, and both go again.
  const second = { link: await newLink(), served }
  publisher.linked(second)
  publisher.watch(second.link, ["c-1"], { "c-1": 0 }, { "c-1": COMPACT_LIVE_FORM })
  assert.deepEqual(live.map((each) => each.revision), [1, 2])
  // Down again, a third: over the bound with each line counted, so the first is given up.
  publisher.report(undefined)
  publisher.event("event", batch(3))
  const third = { link: await newLink(), served }
  publisher.linked(third)
  publisher.watch(third.link, ["c-1"], { "c-1": 0 }, { "c-1": COMPACT_LIVE_FORM })
  assert.deepEqual(live.slice(2), [{ revision: 3, historyChanged: true }], "the first was given up: its watchers read it again")
})

/** What a gateway was sent of a watched conversation's batch, in the form it went: a patch, compact, whole, or the notice. */
type SentPage = { revision: number; form: number; page: "patch" | "whole" | "notice" }

function sentPage(event: Payload, form: number | undefined): SentPage {
  const { batch } = SentPageSchema.parse(JSON.parse(readEventLine(event.text)?.payload ?? "{}"))
  return { revision: batch.revision, form: form ?? WHOLE_LIVE_FORM, page: batch.basePatch ? "patch" : batch.historyChanged ? "notice" : "whole" }
}
const SentPageSchema = z.object({ batch: z.object({ revision: z.number(), historyChanged: z.boolean().optional(), basePatch: z.unknown().optional() }).loose() })

/** A batch with every form a turn's end gives it: its page whole, compact, and as what changed, each about `size` long. */
function pagedBatch(revision: number, size = 1_024) {
  const base = { entries: [{ type: "text", id: `answer-${revision}`, text: "x".repeat(size) }], historyRef: "h-1" }
  // SAFETY: a batch as a live driver sends one, filled only as far as the publisher reads it.
  return encodeRuntimeEvent({ type: "live-batch", batch: { id: "c-1", revision, epoch: "e-1", updates: [], base },
    compact: { id: "c-1", revision, epoch: "e-1", updates: [], base },
    patched: { id: "c-1", revision, epoch: "e-1", updates: [], basePatch: { from: revision, entries: base.entries } } } as never)
}

test("an update kept as a page patch goes again as the patch where a new link's watchers read patches, and compact, never the patch, where they read less", async () => {
  const sent: SentPage[] = []
  const served = { version: BASE_PATCH_LIVE_VERSION, sessions: () => true, ephemeral: () => false, live: (_conversation: string, event: Payload, options?: { form?: number }) => (sent.push(sentPage(event, options?.form)), true) }
  const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
  const first = { link: await newLink(), served }
  publisher.linked(first)
  publisher.watch(first.link, ["c-1"], undefined, { "c-1": BASE_PATCH_LIVE_FORM })
  assert.deepEqual(sent.splice(0), [])
  publisher.event("event", pagedBatch(1))
  assert.deepEqual(sent.splice(0), [{ revision: 1, form: BASE_PATCH_LIVE_FORM, page: "patch" }], "its watchers all read patches: it goes as one")
  // The gateway relayed none of it: on a new link where its watchers still read patches, the patch again.
  publisher.report(undefined)
  const second = { link: await newLink(), served }
  publisher.linked(second)
  publisher.watch(second.link, ["c-1"], { "c-1": 0 }, { "c-1": BASE_PATCH_LIVE_FORM })
  assert.deepEqual(sent.splice(0), [{ revision: 1, form: BASE_PATCH_LIVE_FORM, page: "patch" }])
  // Then a watcher that reads compact joins before it was relayed: its compact line, which carries its page whole.
  publisher.report(undefined)
  const third = { link: await newLink(), served }
  publisher.linked(third)
  publisher.watch(third.link, ["c-1"], { "c-1": 0 }, { "c-1": COMPACT_LIVE_FORM })
  assert.deepEqual(sent.splice(0), [{ revision: 1, form: COMPACT_LIVE_FORM, page: "whole" }])
  // And on a link from before page patches went on it, whatever its watchers read, never past what it carries.
  publisher.report(undefined)
  const older = { link: await newLink(), served: { ...served, version: BASE_PATCH_LIVE_VERSION - 1 } }
  publisher.linked(older)
  publisher.watch(older.link, ["c-1"], { "c-1": 0 }, { "c-1": BASE_PATCH_LIVE_FORM })
  assert.deepEqual(sent.splice(0), [{ revision: 1, form: COMPACT_LIVE_FORM, page: "whole" }])
})

test("a page patch over the gateway's size goes to its watchers as the compact line, which says to read the conversation again", async () => {
  const sent: SentPage[] = []
  const served = { version: BASE_PATCH_LIVE_VERSION, sessions: () => true, ephemeral: () => false, live: (_conversation: string, event: Payload, options?: { form?: number }) => (sent.push(sentPage(event, options?.form)), true) }
  const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
  const link = { link: await newLink(), served }
  publisher.linked(link)
  publisher.watch(link.link, ["c-1"], undefined, { "c-1": BASE_PATCH_LIVE_FORM })
  // A page that can't go whole, as a paged one's: its whole and compact forms say to read it again, and its patch, the
  // newest turn's entries in full, is over the size every line keeps to.
  const changed = { id: "c-1", revision: 4, epoch: "e-1", updates: [], historyChanged: true }
  const entries = [{ type: "text", id: "answer-4", text: "Every line of the log. ".repeat(Math.ceil(MAX_EVENT_BYTES / 20)) }]
  // SAFETY: a batch as a live driver sends one, filled only as far as the publisher reads it.
  const event = encodeRuntimeEvent({ type: "live-batch", batch: changed, compact: changed, patched: { ...changed, historyChanged: undefined, basePatch: { from: 3, entries } } } as never)
  assert.ok(Buffer.byteLength(event.patched!) > MAX_EVENT_BYTES)
  publisher.event("event", event)
  assert.deepEqual(sent, [{ revision: 4, form: COMPACT_LIVE_FORM, page: "notice" }])
})

test("once an update kept as a page patch was given up, a new link's watchers read the conversation again and are sent no patch", async () => {
  const sent: SentPage[] = []
  const served = { version: BASE_PATCH_LIVE_VERSION, sessions: () => true, ephemeral: () => false, live: (_conversation: string, event: Payload, options?: { form?: number }) => (sent.push(sentPage(event, options?.form)), true) }
  const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
  const first = { link: await newLink(), served }
  publisher.linked(first)
  publisher.watch(first.link, ["c-1"], undefined, { "c-1": BASE_PATCH_LIVE_FORM })
  publisher.report(undefined)
  // Each kept compact and as a patch, about 150 KB a line: the first is given up to keep the second.
  publisher.event("event", pagedBatch(1, 150 * 1024))
  publisher.event("event", pagedBatch(2, 150 * 1024))
  const second = { link: await newLink(), served }
  publisher.linked(second)
  publisher.watch(second.link, ["c-1"], { "c-1": 0 }, { "c-1": BASE_PATCH_LIVE_FORM })
  assert.deepEqual(sent, [{ revision: 2, form: WHOLE_LIVE_FORM, page: "notice" }], "the second's patch is on a page its watchers may not hold: the notice goes instead")
})

test("a turn's end is kept whole only while a gateway watcher reads only the whole form: compact and as what changed while all read newer", async () => {
  const served = { version: BASE_PATCH_LIVE_VERSION, sessions: () => true, ephemeral: () => false, live: () => true }
  const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
  const link = { link: await newLink(), served }
  publisher.linked(link)
  // As the gateway says before its watchers say what they read: every one reads the whole form, and it's kept so.
  publisher.watch(link.link, ["c-1"])
  const first = pagedBatch(1, 10 * 1024)
  publisher.event("event", first)
  const whole = runtimeEventLine("event", first).length - 1
  assert.equal(publisher.kept().bytes, whole, "kept whole, its one line a reader of the whole form reads")
  // Its watchers all read patches now: the next is kept compact and as the patch, not whole as well.
  publisher.watch(link.link, ["c-1"], undefined, { "c-1": BASE_PATCH_LIVE_FORM })
  const second = pagedBatch(2, 10 * 1024)
  publisher.event("event", second)
  assert.equal(publisher.kept().bytes, whole + second.compact!.length + second.patched!.length, "no whole line no watcher reads")
  // One that reads only the whole form joins: the next is kept whole again, and only so.
  publisher.watch(link.link, ["c-1"], undefined, { "c-1": WHOLE_LIVE_FORM })
  const third = pagedBatch(3, 10 * 1024)
  publisher.event("event", third)
  assert.equal(publisher.kept().bytes, whole + second.compact!.length + second.patched!.length + runtimeEventLine("event", third).length - 1)
  publisher.close()
})

test("a turn's end sent whole to a direct watcher stays whole while it watches, and goes once it leaves where every gateway watcher reads patches", async () => {
  const served = { version: BASE_PATCH_LIVE_VERSION, sessions: () => true, ephemeral: () => false, live: () => true }
  const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
  const link = { link: await newLink(), served }
  publisher.linked(link)
  publisher.watch(link.link, ["c-1"], undefined, { "c-1": BASE_PATCH_LIVE_FORM })
  // A direct watcher of an older build, sent each update whole: its form isn't said to the publisher.
  let watching = true
  let unwatched: ((conversation: string) => void) | undefined
  publisher.direct({ watches: () => watching, from: (given) => void (unwatched = given?.unwatched), live: (_conversation, text) => (watching ? { line: text } : undefined), ephemeral: () => {} })
  const batch = pagedBatch(1, 10 * 1024)
  publisher.event("event", batch)
  const whole = runtimeEventLine("event", batch).length - 1
  const others = batch.compact!.length + batch.patched!.length
  assert.equal(publisher.kept().bytes, whole + others, "kept whole for the direct watcher, and compact and as the patch for the gateway's")
  // The gateway says again what its watchers read: the whole line stays while the direct watcher may read only it.
  publisher.watch(link.link, ["c-1"], undefined, { "c-1": BASE_PATCH_LIVE_FORM })
  assert.equal(publisher.kept().bytes, whole + others, "still whole while the direct watcher watches")
  // It leaves, its linger over: no watcher reads only the whole line, and it goes.
  watching = false
  unwatched!("c-1")
  assert.equal(publisher.kept().bytes, others, "the whole line no watcher reads goes")
  publisher.close()
})

test("a gateway watcher that reads only the whole form, joining mid-turn, is sent each update it missed whole or told to read the conversation again, never a line it can't read", async () => {
  const sent: Array<SentPage & { n: number }> = []
  const served = { version: BASE_PATCH_LIVE_VERSION, sessions: () => true, ephemeral: () => false,
    live: (_conversation: string, event: Payload, options?: { n: number; form?: number }) => (sent.push({ ...sentPage(event, options?.form), n: options!.n }), true) }
  const publisher = new SessionPublisher({ rows: () => [row(1)], now: () => NOW, schedule: () => {} })
  const first = { link: await newLink(), served }
  publisher.linked(first)
  publisher.watch(first.link, ["c-1"], undefined, { "c-1": BASE_PATCH_LIVE_FORM })
  publisher.event("event", pagedBatch(1))
  publisher.event("event", pagedBatch(2))
  // Mid-turn, a watcher that reads only the whole form joins: what follows goes whole.
  publisher.watch(first.link, ["c-1"], undefined, { "c-1": WHOLE_LIVE_FORM })
  publisher.event("event", pagedBatch(3))
  const relayed = sent.map((each) => each.n)
  assert.deepEqual(sent.splice(0).map(({ n: _n, ...page }) => page), [
    { revision: 1, form: BASE_PATCH_LIVE_FORM, page: "patch" }, { revision: 2, form: BASE_PATCH_LIVE_FORM, page: "patch" }, { revision: 3, form: WHOLE_LIVE_FORM, page: "whole" }])
  // A new link the gateway relayed nothing on: the first two were kept for readers of patches, so it reads again.
  publisher.report(undefined)
  const second = { link: await newLink(), served }
  publisher.linked(second)
  publisher.watch(second.link, ["c-1"], { "c-1": 0 }, { "c-1": WHOLE_LIVE_FORM })
  assert.deepEqual(sent.splice(0), [{ revision: 3, form: WHOLE_LIVE_FORM, page: "notice", n: relayed[2]! }], "the notice, at the newest batch")
  // One it relayed the first two on: the third, kept whole, goes whole.
  publisher.report(undefined)
  const third = { link: await newLink(), served }
  publisher.linked(third)
  publisher.watch(third.link, ["c-1"], { "c-1": relayed[1]! }, { "c-1": WHOLE_LIVE_FORM })
  assert.deepEqual(sent.splice(0), [{ revision: 3, form: WHOLE_LIVE_FORM, page: "whole", n: relayed[2]! }])
  publisher.close()
})

test("a report says when it went, and each row whose list-shown fields changed says when they did; an older link hears neither", async () => {
  let now = NOW
  let rows = [row(1)]
  const sent: SessionsReport[] = []
  let shown: ConversationShown = { state: "idle" }
  const publisher = new SessionPublisher({ rows: () => rows, shown: () => shown, now: () => now, reportNow: () => {}, schedule: () => {} })
  const link = { link: await newLink(), served: { version: 9, sessions: (report: SessionsReport) => (sent.push(report), true), ephemeral: () => false, live: () => true } }
  publisher.report(link)
  // SAFETY: a host event as a live driver emits one, filled only as far as the publisher reads it.
  const batch = { type: "live-batch", batch: { id: "c-1", revision: 3, updates: [] } } as never
  now += 5_000
  shown = { state: "working" }
  publisher.own(batch)
  const changedAt = new Date(now).toISOString()
  now += 40
  rows = [row(1, "working")]
  publisher.report(link)
  const report = sent.at(-1)!
  assert.equal(report.reportedAt, new Date(now).toISOString())
  assert.equal(report.listed[0]?.changedAt, changedAt, "when the batch moved it, not when the report went")
  const older: SessionsReport[] = []
  const gateway = createFakeGateway()
  const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-old", build: "test", versions: { min: 1, max: NUMBERED_LIVE_VERSION - 1 }, handle: async (operation) => ({ v: 1, id: operation.id, ok: true }) })
  runtime.sessions(report)
  await new Promise((resolve) => setImmediate(resolve))
  older.push(...gateway.reports("d-old"))
  assert.equal(older[0]?.reportedAt, undefined)
  assert.equal(older[0]?.listed[0]?.changedAt, undefined)
  runtime.close()
  await gateway.close()
})

test("one batch in twenty-five is traced, and each that starts or ends a turn, asks or answers; the readings say each followed stream and the account's list in words, every number with its noun", () => {
  const random = () => "0f3a9c2e-71b4"
  assert.equal(traceOf({ revision: 24 }, random), undefined, "an ordinary batch")
  assert.equal(traceOf({ revision: 25 }, random), "st-0f3a9c2e-71b4", "the sampled one")
  // SAFETY: a batch as a live driver emits one, filled only as far as `traceOf` reads it (its revision and status).
  assert.equal(traceOf({ revision: 3, sessionChanges: { status: "running" } } as never, random), "st-0f3a9c2e-71b4", "a turn starting")
  assert.equal(traceOf({ revision: 4, permissions: [] }, random), "st-0f3a9c2e-71b4", "an approval asked or answered")
  let now = NOW
  const readings = new SyncRecorder(() => now)
  const follow = readings.follow("session:d-1:c-1", "Retry the webhooks")
  for (const lag of [40, 60, 80, 400]) follow.heard(now - lag)
  follow.heard()
  follow.gap()
  follow.followedAgain("gap")
  follow.followedAgain("silent")
  follow.reread()
  readings.listHeard(512)
  readings.listChanged(new Date(now - 38).toISOString())
  readings.listGap({ after: 500, seq: 502, why: "skipped" })
  readings.ownerFrom(() => ({ watched: 2, compact: 1, patched: 0, negotiated: true, resent: 14, notices: 0 }))
  now += 1_000
  const read = readings.readings()
  assert.deepEqual(read.follows[0]?.lagMs, { samples: 4, p50: 80, p95: 400 })
  assert.equal(describeFollow(read.follows[0]!), "updates arrive in 80 ms typically, 400 ms at worst · 1 skipped update asked for again · read again whole once · followed again twice (skipped an update, went silent)")
  assert.equal(describeList(read.list), "at event 512 · changes arrive in 38 ms typically, 38 ms at worst · read whole again after 1 gap")
  readings.listFrom(() => [{ promptedAt: new Date(NOW).toISOString() }, {}, { promptedAt: new Date(NOW).toISOString() }])
  assert.equal(describeList(readings.readings().list), "at event 512 · changes arrive in 38 ms typically, 38 ms at worst · read whole again after 1 gap · 2 of 3 Sessions say when you last wrote to them; the rest rank by their start", "how many rows a rail can rank by your messages, and that the rest go by their start")
  assert.equal(describeOwner(read.owner), "2 conversations watched from another device · 1 sent whole, as a device watching reads only the older form · 14 updates sent again after a reconnect")
  assert.equal(describeOwner({ watched: 0, compact: 0, patched: 0, negotiated: false, resent: 0, notices: 0 }), undefined, "nothing to say")
  for (let index = 0; index < 60; index++) readings.follow(`session:d-1:c-${index + 2}`)
  assert.equal(readings.readings().follows.length, 50, "the latest fifty followed")
})

test("macOS's power reads as pmset says it: the source, the battery, and Low Power Mode in either spelling", () => {
  assert.deepEqual(parsePower("Now drawing from 'AC Power'\n -InternalBattery-0 (id=22806627)\t100%; charged; 0:00 remaining present: true\n", " powermode            2\n"), { onBattery: false, percent: 100, lowPower: false })
  assert.deepEqual(parsePower("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t17%; discharging; 1:02 remaining present: true\n", " powermode            1\n"), { onBattery: true, percent: 17, lowPower: true })
  assert.equal(parsePower("", " lowpowermode         1\n").lowPower, true, "before macOS 14")
  assert.deepEqual(parsePower("", ""), { onBattery: false, percent: undefined, lowPower: false }, "nothing said reads as plugged in")
})

test("a device's Sessions go up at work first, then each Thread whole, the most recently worked in first, by tier; catching up waits on a low battery; the first scope goes before the links", async () => {
  const plugged: PowerReading = { onBattery: false, percent: 100, lowPower: false }
  const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString()
  const at = (base: ReportedSession, activityAt: string, thread: number): ReportedSession => ({ ...base, activityAt, thread: uuid(thread) })
  const rows: ReportedSession[] = [
    // Thread 101: worked in an hour ago, with a Session of 20 days ago that goes with it.
    { ...at(row(1), hoursAgo(1), 101), nativeId: "n-1" },
    { ...at(row(6), hoursAgo(24 * 20), 101), nativeId: "n-6" },
    { ...at(row(2, "working"), hoursAgo(30), 102), nativeId: "n-2" },
    { ...at(row(3), hoursAgo(2), 103), nativeId: "n-3" },
    { ...at(row(4, "waiting"), hoursAgo(24 * 40), 104), nativeId: "n-4" },
    // Thread 105: three days ago; Thread 106: twelve days ago, outside the week.
    { ...at(row(7), hoursAgo(72), 105), nativeId: "n-7" },
    { ...at(row(8), hoursAgo(24 * 12), 106), nativeId: "n-8", title: "Codex's own title", threadTitle: "Retry the webhooks" },
    at(row(5), hoursAgo(1), 107),
  ]
  const pathOf = (_harness: string, nativeId: string) => (nativeId === "n-3" ? undefined : `/rail/${nativeId}.jsonl`)
  assert.deepEqual(uploadScope(rows, plugged, pathOf, NOW).sessions.map((each) => [each.nativeId, each.tier, each.busy]), [
    ["n-2", "now", true],
    ["n-4", "now", true],
    ["n-1", "day", false],
    ["n-6", "day", false],
    ["n-7", "week", false],
  ], "at work first, then each Thread whole by its last activity, each in its Thread's tier; one older than the week isn't kept; one with no native session yet, or the catalog doesn't list, waits")
  assert.equal(uploadScope(rows, { onBattery: true, percent: UPLOAD_BATTERY_FLOOR - 1, lowPower: false }, pathOf, NOW).paused, true)
  assert.equal(uploadScope(rows, { onBattery: true, percent: UPLOAD_BATTERY_FLOOR, lowPower: false }, pathOf, NOW).paused, false)
  assert.equal(uploadScope(rows, { ...plugged, lowPower: true }, pathOf, NOW).paused, true)
  // The whole history goes after the window, plugged in and out of Low Power Mode alone.
  assert.equal(uploadScope(rows, plugged, pathOf, NOW).history, "on")
  assert.equal(uploadScope(rows, { onBattery: true, percent: 90, lowPower: false }, pathOf, NOW).history, "paused")
  assert.equal(uploadScope(rows, { ...plugged, lowPower: true }, pathOf, NOW).history, "paused")
  // With the account's inventory, each Session it doesn't own here is held back and said with why; a Fin of a Thread
  // older than every tier is said too, as the Codex reviewers a Thread with no recorded owner ran were.
  const withheld: Withheld = new Map()
  const owned = uploadScope(rows, plugged, pathOf, NOW, new Map([[uuid(150), [{ harness: "codex", nativeId: "guardian-1" }]]]), undefined,
    { natives: new Map([["codex\nn-1", rows[0].session], ["codex\nn-6", uuid(999)]]), copies: "copies", originals: "originals", unlisted: [] }, withheld)
  assert.deepEqual(owned.sessions.map((each) => each.nativeId), ["n-1"])
  assert.equal(withheld.has("codex\nn-6"), false, "one another Session owns goes with that one")
  assert.equal(withheld.get("codex\nn-2")?.why, WITHHELD.unowned)
  assert.deepEqual(withheld.get("codex\nguardian-1"), { thread: uuid(150), why: WITHHELD.fin })
  assert.equal(withheld.has("codex\nn-1"), false, "an owned Session is never said as held back")

  const said: string[] = []
  let links: UploadLinks = { state: "off", reason: "no-cloud" }
  let listedRows: ReportedSession[] | undefined
  let power = plugged
  let powerReads = 0
  let now = NOW
  const tiers = { now: tierCount(2), day: tierCount(2), week: tierCount(1) }
  const failure = { at: NOW, harness: "codex", nativeId: "n-8", message: "The gateway answered 500 (PUT /chunks answered 500, correlation c-9)", correlationId: "c-9" }
  let catalog: CatalogSyncStatus | null = null
  let statusRead: Error | undefined
  const uploads = new SessionUploads({
    rows: () => listedRows,
    path: pathOf,
    links: async () => links,
    power: async () => (powerReads++, power),
    scope: async (scope: SyncScope) => void said.push(`scope ${scope.sessions.map((each) => each.nativeId).join(",")}${scope.paused ? " waiting" : ""} history ${scope.history}`),
    copies: async (given) => void said.push(given ? `copies ${given.authorization}` : "stop copies"),
    originals: async (given) => void said.push(given ? `originals ${given.authorization}` : "stop originals"),
    status: async () => {
      if (statusRead) throw statusRead
      return catalog
    },
    backfill: async () => undefined,
    now: () => now,
  })
  await uploads.tick()
  assert.deepEqual([said, uploads.status()], [[], { state: "off", reason: "no-cloud" }], "no cloud: nothing leaves the Mac, the whole history neither, and the status says why")
  const link = (index: string, authorization: string): RecordsLink => ({ id: `d-1/${index}`, base: `https://cloud.test/v1/devices/d-1/${index}`, authorization })
  links = { state: "on", copies: link("records", "Bearer a"), originals: link("originals", "Bearer a") }
  await uploads.tick()
  assert.deepEqual(said, [], "no links before the Sessions are known: they would catch up on the whole store")
  listedRows = rows
  await uploads.tick()
  assert.deepEqual(said, ["scope n-2,n-4,n-1,n-6,n-7 history on", "copies Bearer a", "originals Bearer a"], "with the cloud, the window and then the whole history")
  assert.deepEqual(uploads.status(), { state: "starting", sessions: 5 })
  await uploads.tick()
  assert.equal(said.length, 3, "nothing changed: nothing said")
  links = { state: "on", copies: link("records", "Bearer b"), originals: link("originals", "Bearer b") }
  catalog = { paused: false, tiers, stale: 0, copies: activity(), originals: activity([failure]) }
  await uploads.tick()
  assert.deepEqual(said.slice(3), ["copies Bearer b", "originals Bearer b"], "a renewed token, the links again")
  const status = uploads.status()
  assert.equal(status.state, "failing")
  assert.deepEqual("failures" in status ? status.failures : [], [{ ...failure, title: "Retry the webhooks" }], "a failure is said with the gateway's correlation ID, and named by its Thread's title")
  // The catalog's process too busy to answer in time: the status it last answered stands.
  statusRead = new Error("The sync daemon didn't answer sync-status within 3000ms")
  await uploads.tick()
  assert.deepEqual(uploads.status(), status, "a status read that failed shows and hides nothing")
  statusRead = undefined
  // The catalog tries a refused push again, keeping when its failing began: logged once, and again once it fails anew.
  const logged: string[] = []
  const stopHearing = followHostLog((line) => line.scope === "sync" && line.level === "warn" && logged.push(String(line.fields?.["correlationId"])))
  const refused = { ...failure, since: NOW + 1_000, message: `The pack was refused (PUT /chunks answered 400, correlation ${uuid(10)})`, correlationId: uuid(10) }
  for (const [at, correlationId] of [[NOW + 1_000, uuid(10)], [NOW + 3_000, uuid(11)], [NOW + 7_000, uuid(12)]] as const) {
    catalog = { ...catalog, originals: activity([{ ...refused, at, correlationId }]) }
    await uploads.tick()
  }
  catalog = { ...catalog, originals: activity([{ ...refused, at: NOW + 60_000, since: NOW + 60_000, correlationId: uuid(13) }]) }
  await uploads.tick()
  stopHearing()
  assert.deepEqual(logged, [uuid(10), uuid(13)], "a failure tried again is logged once, when it began")
  catalog = { ...catalog, originals: activity() }
  await uploads.tick()
  assert.equal(uploads.status().state, "synced", "every Session readable and whole in the account")
  // The whole history's progress, as the catalog counts it, for Settings to read.
  const history = { sessions: 1_829, whole: 448, bytes: 18_700_000_000, wholeBytes: 2_600_000_000, pushes: 3, sent: 4_000_000, waiting: "load" as const }
  catalog = { ...catalog, originals: { ...activity(), history } }
  await uploads.tick()
  const whole = uploads.status()
  assert.deepEqual("history" in whole ? whole.history : undefined, history)
  assert.equal(whole.state, "synced", "the window's, whatever the rest of the history")
  power = { onBattery: true, percent: 12, lowPower: false }
  now += 30_000
  await uploads.tick()
  assert.equal(said.length, 5, "the power read at most once a minute")
  now += 30_000
  await uploads.tick()
  assert.deepEqual(said.slice(5), ["scope n-2,n-4,n-1,n-6,n-7 waiting history paused"])
  assert.equal(powerReads, 2)
  links = { state: "off", reason: "signed-out" }
  await uploads.tick()
  assert.deepEqual(said.slice(6), ["stop copies", "stop originals"], "signed out: it stops")
  assert.deepEqual(uploads.status(), { state: "off", reason: "signed-out" })
})

test("a renewed token reaches the catalog while it's too busy to take the scope, and at once when it says a link is due", async () => {
  const said: string[] = []
  let scopeAnswers = true
  let listed: ReportedSession[] = [{ ...row(1, "working"), nativeId: "n-1" }]
  const link = (index: string, authorization: string): RecordsLink => ({ id: `d-1/${index}`, base: `https://cloud.test/v1/devices/d-1/${index}`, authorization })
  let links: UploadLinks = { state: "on", copies: link("records", "Bearer a"), originals: link("originals", "Bearer a") }
  const uploads = new SessionUploads({
    rows: () => listed,
    path: (_harness, nativeId) => `/rail/${nativeId}.jsonl`,
    links: async () => links,
    power: async () => ({ onBattery: false, percent: 100, lowPower: false }),
    scope: async (scope) => {
      if (!scopeAnswers) throw new Error("The sync daemon request timed out")
      said.push(`scope ${scope.sessions.map((each) => each.nativeId).join(",")}`)
    },
    copies: async (given) => void said.push(`copies ${given?.authorization}`),
    originals: async (given) => void said.push(`originals ${given?.authorization}`),
    status: async () => null,
    backfill: async () => undefined,
    now: () => NOW,
  })
  await uploads.renew()
  assert.deepEqual(said, [], "no links before the first scope, asked or not")
  await uploads.tick()
  assert.deepEqual(said, ["scope n-1", "copies Bearer a", "originals Bearer a"])
  // Every Fin at work moves the scope at each tick, and the catalog's process, held, answers none of them in time.
  scopeAnswers = false
  listed = [...listed, { ...row(2, "working"), nativeId: "n-2" }]
  links = { state: "on", copies: link("records", "Bearer b"), originals: link("originals", "Bearer b") }
  await assert.rejects(uploads.tick(), /timed out/)
  assert.deepEqual(said.slice(3), ["copies Bearer b", "originals Bearer b"], "the renewed links went before the scope that timed out")
  links = { state: "on", copies: link("records", "Bearer c"), originals: link("originals", "Bearer c") }
  await uploads.renew()
  assert.deepEqual(said.slice(5), ["copies Bearer c", "originals Bearer c"], "a link the catalog says is due goes at once, not at the next tick")
})

/** A tier whose `sessions` are all in the account, as one Thread. */
const tierCount = (sessions: number) => ({ sessions, threads: 1, readable: sessions, held: sessions, whole: sessions, inCloud: sessions, threadsInCloud: 1 })
const activity = (failures: SyncFailure[] = []) => ({ sending: [], paused: false, pushes: 1, bytes: 10, failed: failures.length, lastSuccessAt: NOW, failures })

test("a tick works out the scope only when something it's made from moved, and always hears the catalog", async () => {
  const synced = { ...tierCount(1), inCloud: 1 }
  let catalog: CatalogSyncStatus = { paused: false, tiers: { now: synced, day: synced, week: synced }, stale: 0, copies: activity(), originals: activity() }
  let listed: ReportedSession[] = [{ ...row(1), nativeId: "n-1" }]
  let now = NOW
  let children = 0
  let version = "1"
  let scopes = 0
  let known = new Set(["n-1"])
  const given: string[] = []
  const link = (authorization: string): RecordsLink => ({ id: "d-1/records", base: "https://cloud.test/v1/devices/d-1/records", authorization })
  let links: UploadLinks = { state: "on", copies: link("Bearer a"), originals: link("Bearer a") }
  const uploads = new SessionUploads({
    rows: () => listed,
    path: (_harness, nativeId) => (known.has(nativeId) ? `/rail/${nativeId}.jsonl` : undefined),
    agents: () => (children += 1, new Map()),
    scopeVersion: () => version,
    links: async () => links,
    power: async () => ({ onBattery: false, percent: 100, lowPower: false }),
    scope: async () => void (scopes += 1),
    copies: async (taken) => void given.push(String(taken?.authorization)),
    originals: async () => {},
    status: async () => catalog,
    backfill: async () => undefined,
    now: () => now,
  })
  const tick = async () => {
    now += 5_000
    await uploads.tick()
  }
  await uploads.tick()
  assert.equal(uploads.status().state, "synced")
  const first = children
  for (let at = 0; at < 5; at += 1) await tick()
  assert.equal(children, first, "five quiet ticks don't work out the scope")

  catalog = { ...catalog, copies: activity([{ at: NOW, harness: "codex", nativeId: "n-1", message: "refused" }]) }
  await tick()
  assert.equal(uploads.status().state, "failing", "the catalog's word is heard on the next tick, quiet or not")
  assert.equal(children, first, "without working out the scope")
  catalog = { ...catalog, copies: activity() }
  await tick()

  listed = [...listed, { ...row(2), nativeId: "n-2" }]
  known = new Set([...known, "n-2"])
  await tick()
  assert.equal(children, first + 1, "a new Session is looked at on the next tick")
  version = "2"
  await tick()
  assert.equal(children, first + 2, "and so is anything the version says moved: a new Fin, or a file newly listed")

  now += 60_000
  await uploads.tick()
  assert.equal(children, first + 3, "a minute on it looks again, as the power is read again")

  links = { state: "on", copies: link("Bearer b"), originals: link("Bearer b") }
  await tick()
  assert.deepEqual(given.at(-1), "Bearer b", "a renewed token goes on the next tick")
})

test("signing out and into another account during a quiet stretch reads the new account at once", async () => {
  const synced = { ...tierCount(1), inCloud: 1 }
  const catalog: CatalogSyncStatus = { paused: false, tiers: { now: synced, day: synced, week: synced }, stale: 0, copies: activity(), originals: activity() }
  let now = NOW
  const given: (string | undefined)[] = []
  const link = (authorization: string): RecordsLink => ({ id: "d-1/records", base: "https://cloud.test/v1/devices/d-1/records", authorization })
  let links: UploadLinks = { state: "on", copies: link("Bearer a"), originals: link("Bearer a") }
  const uploads = new SessionUploads({
    rows: () => listed,
    path: (_harness, nativeId) => `/rail/${nativeId}.jsonl`,
    scopeVersion: () => "same",
    links: async () => links,
    power: async () => ({ onBattery: false, percent: 100, lowPower: false }),
    scope: async () => {},
    copies: async (taken) => void given.push(taken?.authorization),
    originals: async () => {},
    status: async () => catalog,
    backfill: async () => undefined,
    now: () => now,
  })
  const listed: ReportedSession[] = [{ ...row(1), nativeId: "n-1" }]
  await uploads.tick()
  assert.equal(uploads.status().state, "synced")
  links = { state: "off", reason: "signed-out" }
  now += 5_000
  await uploads.tick()
  assert.deepEqual(uploads.status(), { state: "off", reason: "signed-out" }, "signing out stops it at once")
  links = { state: "on", copies: link("Bearer b"), originals: link("Bearer b") }
  now += 5_000
  await uploads.tick()
  assert.deepEqual(given, ["Bearer a", undefined, "Bearer b"])
  assert.equal(uploads.status().state, "synced", "and the status says so, not a minute on")
})

test("the Sessions not synced are one line each, its copy's or its records', the longest failing first, with how many in all and how many only retrying", () => {
  const failing = (nativeId: string, since: number, kind: SyncFailure["kind"]): SyncFailure => ({ at: NOW, since, harness: "codex", nativeId, kind, message: `${nativeId} failed`, correlationId: `c-${nativeId}` })
  const scope: SyncScope = { sessions: [], paused: false }
  const tiers = { now: tierCount(2), day: tierCount(2), week: tierCount(1) }
  const copies = { ...activity([failing("a", NOW - 1_000, "unreachable"), failing("b", NOW - 9_000, "refused")]), retrying: 1 }
  const originals = { ...activity([failing("b", NOW - 5_000, "refused"), ...["c", "d", "e", "f", "g"].map((id, n) => failing(id, NOW - 100 * n, "unreachable"))]), retrying: 2 }
  const titles = sessionTitles([{ ...row(1), nativeId: "b", title: "Its own title" }, { ...row(2), nativeId: "a", title: " " }])
  const status = syncStatusOf(scope, { paused: false, tiers, stale: 0, copies, originals }, undefined, titles)
  assert.ok("failures" in status)
  assert.deepEqual(status.failures.map((failure) => failure.title), ["Its own title", undefined, undefined, undefined, undefined], "named by its own title without a Thread's; a blank one names nothing")
  assert.equal(status.state, "failing")
  assert.deepEqual(status.failures.map((failure) => [failure.nativeId, failure.since, failure.kind]), [["b", NOW - 9_000, "refused"], ["a", NOW - 1_000, "unreachable"], ["g", NOW - 400, "unreachable"], ["f", NOW - 300, "unreachable"], ["e", NOW - 200, "unreachable"]], "b once, since its copy began failing; the longest failing first")
  assert.deepEqual([status.notSynced, status.retrying], [7, 3])
  assert.match(describeSending(status), /^7 Sessions not synced; the first: the account turned down part of it \(correlation c-b\)\. 3 Sessions retrying after a failed push/)
  // Retrying only: not failing, and said only in Diagnostics.
  const retrying = syncStatusOf(scope, { paused: false, tiers, stale: 0, copies: { ...activity(), retrying: 1 }, originals: activity() }, undefined)
  assert.ok("failures" in retrying)
  assert.deepEqual([retrying.state, retrying.failures, retrying.retrying], ["synced", [], 1])
})

test("the account not answering is said once, since this episode, and not once either form's request to it is answered after", () => {
  const scope: SyncScope = { sessions: [], paused: false }
  const tiers = { now: tierCount(1), day: tierCount(1), week: tierCount(0) }
  type Uploads = NonNullable<CatalogSyncStatus["copies"]>
  const catalog = (copies: Partial<Uploads>, originals: Partial<Uploads>): CatalogSyncStatus => ({ paused: false, tiers, stale: 0, copies: { ...activity(), ...copies }, originals: { ...activity(), ...originals } })
  const copiesDown = { answeredAt: NOW - 600_000, unreachable: { since: NOW - 300_000, at: NOW }, retrying: 1 }
  // The copies went unanswered for five minutes; the originals were last answered before that: the account isn't answering.
  const down = syncStatusOf(scope, catalog(copiesDown, { answeredAt: NOW - 400_000 }), undefined)
  assert.ok("failures" in down)
  assert.deepEqual([down.state, down.failures, down.unreachableSince, down.retrying], ["failing", [], NOW - 300_000, 1], "failing, for the account, never as the Session's")
  assert.match(describeSending(down), /^The account hasn't answered since .+; Sessions go once it does\. 1 Session retrying/)
  // The originals' request is answered after the copies' last unanswered one: the account answers, and nothing is red.
  const back = syncStatusOf(scope, catalog(copiesDown, { answeredAt: NOW + 1_000 }), undefined)
  assert.ok("failures" in back)
  assert.deepEqual([back.state, back.unreachableSince], ["synced", undefined], "an answer to either form clears it")
  // Answered in between, then unanswered again: the episode begins no earlier than the last answer.
  const again = syncStatusOf(scope, catalog(copiesDown, { answeredAt: NOW - 200_000 }), undefined)
  assert.ok("failures" in again)
  assert.equal(again.unreachableSince, NOW - 200_000)
})

const listed = (n: number, state: ListedSession["state"] = "idle"): ListedSession => ({ ...row(n, state), runsOn: { kind: "device", deviceId: uuid(900) }, listedAt: new Date(NOW).toISOString() })

test("a device's list is the one it read, then each change the stream said after it, in order; one said twice or before the read changes nothing", () => {
  const list = new AccountSessions()
  assert.equal(list.known, false)
  assert.equal(list.heard({ seq: 12, event: { type: "sessions-listed", sessions: [listed(3)] } }), false, "before the read: waits")
  assert.equal(list.heard({ seq: 9, event: { type: "sessions-unlisted", sessions: [uuid(1)] } }), false)
  assert.equal(list.listed({ sessions: [listed(1), listed(2)], seq: 10 }), true)
  assert.deepEqual([...list.sessions().keys()].sort(), [uuid(1), uuid(2), uuid(3)], "the change newer than the read applies; the older doesn't")
  assert.equal(list.heard({ seq: 12, event: { type: "sessions-listed", sessions: [listed(3, "working")] } }), false, "heard twice")
  assert.equal(list.heard({ seq: 13, event: { type: "sessions-listed", sessions: [listed(3, "working")] } }), true)
  assert.equal(list.sessions().get(uuid(3))?.state, "working")
  assert.equal(list.heard({ seq: 14, event: { type: "sessions-unlisted", sessions: [uuid(2)] } }), true)
  assert.equal(list.heard({ seq: 15, event: { type: "sessions-unlisted", sessions: [uuid(2)] } }), false, "already gone")
  assert.equal(list.listed({ sessions: [...list.sessions().values()], seq: 15 }), false, "read again, the same")
  list.clear()
  assert.equal(list.known, false)
})

test("a device's list holds each Session's waiting messages as the list read and the stream said them, in order", () => {
  const list = new AccountSessions()
  const waiting = (id: number, text: string) => ({ id: uuid(500 + id), session: uuid(1), conversation: "c-1", text, from: uuid(900), at: new Date(NOW).toISOString() })
  assert.equal(list.listed({ sessions: [listed(1)], seq: 10, waiting: [waiting(1, "Merge it")] }), true)
  assert.deepEqual(list.waiting(uuid(1)).map((message) => message.text), ["Merge it"])
  assert.equal(list.heard({ seq: 9, event: { type: "messages-waiting", session: uuid(1), messages: [] } }), false, "from before the read: changes nothing")
  assert.equal(list.heard({ seq: 11, event: { type: "messages-waiting", session: uuid(1), messages: [waiting(1, "Merge it"), waiting(2, "Then tag it")] } }), true)
  assert.equal(list.waiting(uuid(1)).length, 2, "said whole, so nothing drifts")
  assert.equal(list.heard({ seq: 12, event: { type: "messages-waiting", session: uuid(1), messages: [] } }), true)
  assert.deepEqual([list.waiting(uuid(1)), list.allWaiting().size], [[], 0], "none once each was taken")
})

test("a device's list holds which devices are quiet, once each, as the list read and the stream said it, in order", () => {
  const list = new AccountSessions()
  const since = new Date(NOW - 3 * 60 * 60_000).toISOString()
  assert.equal(list.heard({ seq: 11, event: { type: "device-quiet", deviceId: uuid(900), since: null } }), false, "before the read: waits")
  assert.equal(list.listed({ sessions: [listed(1, "working")], seq: 10, quiet: [{ deviceId: uuid(900), since }] }), true)
  assert.equal(list.quietSince(uuid(900)), undefined, "back, said after the read")
  assert.equal(list.heard({ seq: 12, event: { type: "device-quiet", deviceId: uuid(900), since } }), true)
  assert.equal(list.quietSince(uuid(900)), since)
  assert.equal(list.sessions().get(uuid(1))?.state, "working", "its rows stand as it left them")
  assert.equal(list.heard({ seq: 13, event: { type: "device-quiet", deviceId: uuid(901), since: null } }), false, "one that wasn't quiet, back: nothing changed")
  assert.equal(list.listed({ sessions: [listed(1, "working")], seq: 13, quiet: [{ deviceId: uuid(900), since }] }), false, "read again, the same")
  assert.equal(list.listed({ sessions: [listed(1, "working")], seq: 14 }), true, "read again from a list that says none")
  assert.equal(list.quietSince(uuid(900)), undefined)
})

test("a device's list holds the account's archived cloud Threads as the list read and the stream said them; it keeps none of its own", () => {
  const list = new AccountSessions()
  const cloudRow = (n: number): ListedSession => ({ ...listed(n), runsOn: { kind: "cloud", threadId: "t-0123456789abcdef" } })
  const archived = { thread: "t-0123456789abcdef", move: uuid(700), archivedAt: new Date(NOW).toISOString(), by: uuid(900), sessions: [cloudRow(1)] }
  assert.equal(list.listed({ sessions: [cloudRow(1), listed(2)], seq: 10 }), true)
  assert.equal(list.archived().size, 0)
  // Archived from another device: its Sessions leave the list first (as an older Mac reads it), then it's kept archived.
  assert.equal(list.heard({ seq: 11, event: { type: "sessions-unlisted", sessions: [uuid(1)] } }), true)
  assert.equal(list.heard({ seq: 12, event: { type: "thread-archived", thread: archived } }), true)
  assert.deepEqual([[...list.sessions().keys()], [...list.archived().keys()]], [[uuid(2)], ["t-0123456789abcdef"]])
  assert.equal(list.heard({ seq: 12, event: { type: "thread-archived", thread: archived } }), false, "heard twice")
  assert.equal(list.listed({ sessions: [listed(2)], seq: 12, archived: [archived] }), false, "read again, the same")
  // Taken back by its Mac: it leaves the archived ones, and that Mac lists its Sessions as its own.
  assert.equal(list.heard({ seq: 13, event: { type: "thread-unarchived", thread: "t-0123456789abcdef" } }), true)
  assert.equal(list.archived().size, 0)
  assert.equal(list.heard({ seq: 14, event: { type: "thread-unarchived", thread: "t-0123456789abcdef" } }), false, "already back")
  assert.equal(list.listed({ sessions: [], seq: 20 }), true)
  assert.equal(list.archived().size, 0, "a gateway that says none archived: none")
})

test("a conversation its owner archived isn't listed: every other device drops it, as it would a closed one", () => {
  const rows = ownedSessions(host([summary("c-1", NOW - 1_000), summary("c-2", NOW - 2_000)], { archived: ["c-1"] }))
  assert.deepEqual(rows.map((row) => row.conversation), ["c-2"])
})

test("a look at this device's Sessions that failed waits out its backoff, and says the failure once a minute", async () => {
  // The catalog's process held its loop 12 s at a time (2026-12-03): every ask timed out, rows changed meanwhile, and each
  // timeout asked again at once and said so, every 6 to 12 s.
  let looks = 0
  let failing = true
  let release: () => void = () => {}
  const said: Array<{ message: string; repeats: number }> = []
  let now = 0
  const { LogFold } = await import("@mako/host/base/log-fold")
  const scheduler = new SessionUploadLooks({
    look: async () => {
      looks += 1
      await new Promise<void>((resolve) => { release = resolve })
      if (failing) throw new Error("The sync daemon request timed out")
    },
    needsRetry: () => failing,
    warn: (message, repeats) => said.push({ message, repeats }),
    retryMs: 40,
    mostMs: 160,
    fold: new LogFold(() => now),
  })
  const first = scheduler.look()
  // Rows changed while it waited: asked for again.
  void scheduler.look()
  void scheduler.look()
  release()
  await first
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(looks, 1, "a failed look isn't asked again at once for what came meanwhile")
  await new Promise((resolve) => setTimeout(resolve, 45))
  assert.equal(looks, 2, "it goes again after its backoff")
  release()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(looks, 2, "the next waits twice as long")
  await new Promise((resolve) => setTimeout(resolve, 75))
  assert.equal(looks, 3)
  assert.deepEqual(said, [{ message: "The sync daemon request timed out", repeats: 0 }], "the same failure within a minute is folded")
  now = 61_000
  release()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(said.at(-1), { message: "The sync daemon request timed out", repeats: 1 }, "a minute on, said again with its repeats")
  // Answered again: what's asked for goes at once, and nothing is retried.
  failing = false
  scheduler.stop()
  const answered = scheduler.look()
  void scheduler.look()
  release()
  await answered
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(looks, 5, "a look that answered goes again at once for what came meanwhile")
  release()
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(looks, 5, "stopped: no retry runs")
})

test("an account switch keeps a previous quiet inventory until the owner can be reviewed, and still adds this owner's rows", async () => {
  // Rows reach the inventory only once they're this owner's (`publication`), so adding them is safe under review.
  // Withdrawing is not: a Session still being reviewed may yet be this owner's.
  const { rows, writes, inventory, cloud } = quietFixture(2)
  let revision = 5
  cloud.historyHeads = async () => ({ revision, held: [] })
  cloud.publishHistory = async (page: HistoryWrite) => {
    writes.push(HistoryWriteSchema.parse(page))
    return { revision: ++revision, held: [] }
  }
  await inventory.update(rows, true)
  await inventory.update([], true)
  assert.deepEqual(writes.map(page => page.withdrawn), [[]], "nothing is withdrawn, even once every row has gone")
  assert.deepEqual(writes[0]?.rows.map(row => row.session).sort(), rows.map(row => row.session).sort())
  cloud.historyHeads = async () => ({ revision, held: [], complete: false })
  await new QuietSessions(() => cloud, async () => "github.com/example/tools", () => NOW).update(rows, true)
  assert.equal(writes.at(-1)?.withdrawn, undefined, "only an inventory left partway is replaced whole")
})

test("an account switch keeps signed-out work local and protects prior inventories through restart and stale renewals", async () => {
  const root = mkdtempSync(join(tmpdir(), "mako-publication-"))
  const open = () => new ThreadStore(join(root, "threads.sqlite"))
  let store = open()
  let now = NOW
  const a = JSON.stringify(["https://example.com", "a"])
  const b = JSON.stringify(["https://example.com", "b"])
  let owner = a
  let enrollment: string | undefined = "a1"
  const summaries: LiveSummary[] = []
  const create = (title: string, creator?: string, quiet = false) => {
    const createdAt = quiet ? NOW - 20 * 86_400_000 : NOW
    const facts = { conversationId: randomUUID(), createdAt, harness: "codex", bindings: [] }
    const placed = store.registerJournal(facts, store.person(), creator)
    const nativeId = randomUUID()
    store.registerJournal({ ...facts, bindings: [{ provider: "codex", nativeId }] }, store.person())
    summaries.push(summary(facts.conversationId, createdAt, { title, nativeId }))
    return { ...placed, facts, nativeId }
  }
  const recent = create("first", a)
  const old = create("older", a, true)
  const unowned = create("offline")
  store.registerJournal(unowned.facts, store.person(), b)
  const publication = () => store.publication(owner)
  const sent: SessionsReport[] = []
  const pages: HistoryWrite[] = []
  const history = new QuietSessions(() => ({
    accountId: () => owner, sessionEnrollment: () => enrollment, deviceId: async () => uuid(owner === a ? 1 : 2),
    historyHeads: async () => ({ revision: pages.length, held: [] }),
    publishHistory: async page => ({ revision: pages.push(HistoryWriteSchema.parse(page)), held: [] }),
  }), async () => "github.com/example/test")
  let written: Promise<void> | undefined
  const publisher = new SessionPublisher({
    publication, enrollment: () => enrollment, now: () => now, schedule: () => {},
    rows: () => ownedSessions({
      ...host(summaries), publication: publication(), placement: id => store.journalPlacement(id),
      executions: ids => store.executionsOf(ids), titles: ids => store.titlesOf(ids),
    }, rows => { written = history.update(rows, publication().review) }),
  })
  const report = async () => {
    now += 120_000
    publisher.report({ link: await newLink(), served: { version: 19, sessions: frame => (sent.push(frame), true), ephemeral: () => false, live: () => true } })
    await written
    assert.equal(sent.at(-1)?.owned, undefined, "a partial inventory cannot withdraw older rows")
    return sent.at(-1)?.listed.map(row => row.session)
  }
  const scopes: SyncScope[] = []
  const links: string[] = []
  const hold = Promise.withResolvers<void>()
  let delay = false
  const uploads = new SessionUploads({
    rows: () => publisher.listed(), enrollment: () => enrollment, natives: () => publication().natives,
    path: (_, nativeId) => join(root, nativeId), agents: () => new Map([[recent.thread, [{ harness: "codex", nativeId: unowned.nativeId }]]]),
    links: async () => {
      const active = enrollment
      if (!active) return { state: "off", reason: "signed-out" }
      if (delay) await hold.promise
      const link = { id: active, base: "https://example.com", authorization: randomUUID() }
      return { state: "on", copies: link, originals: link }
    },
    power: async () => ({ onBattery: false, percent: 100, lowPower: false }), scope: async scope => { scopes.push(scope) },
    copies: async link => { if (link) links.push(link.id) }, originals: async () => {},
    status: async () => null, backfill: async () => undefined, now: () => now,
  })
  try {
    assert.deepEqual(await report(), [recent.session])
    assert.equal(pages[0]?.withdrawn, undefined, "the first inventory has no prior revision")
    assert.deepEqual(pages[0]?.rows.map(row => row.session), [old.session])
    await uploads.tick()
    assert.deepEqual(scopes[0]?.sessions.map(row => row.nativeId), [recent.nativeId])
    assert.equal(scopes[0]?.history, undefined)
    delay = true
    const renewing = uploads.renew()
    enrollment = undefined
    publisher.report(undefined)
    await uploads.tick()
    store.close()
    store = open()
    enrollment = "b1"
    owner = b
    const second = create("second", b)
    delay = false
    await uploads.tick()
    await uploads.renew()
    assert.deepEqual(links, ["a1"])
    assert.deepEqual(await report(), [second.session])
    await uploads.tick()
    hold.resolve()
    await renewing
    assert.deepEqual(links, ["a1", "b1"])
    assert.deepEqual(scopes.at(-1)?.inventory?.keys, [`codex\n${second.nativeId}`])
    assert.ok(pages.filter(page => page.account === b).every(page => !page.rows.length))
    owner = a
    enrollment = "a2"
    assert.equal(publisher.listed(), undefined)
    assert.deepEqual(await report(), [recent.session])
    await uploads.tick()
    assert.deepEqual(links, ["a1", "b1", "a2"])
    assert.equal(publication().sessions.has(unowned.session), false)
    assert.equal(store.publication(JSON.stringify(["https://other.example.com", "a"])).sessions.size, 0)
    assert.deepEqual(store.journalPlacement(unowned.facts.conversationId), { session: unowned.session, thread: unowned.thread })
    store.registerJournal({ ...second.facts, bindings: [{ provider: "codex", nativeId: recent.nativeId, path: join(root, "other") }] }, store.person())
    assert.ok(!publication().natives.has(`codex\n${recent.nativeId}`), "a disputed native identity stays local")
  } finally {
    publisher.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("ending an Apex moves only the matching receipts, including a draft, with warm caches and on undo", () => {
  const root = mkdtempSync(join(tmpdir(), "mako-split-account-"))
  const path = join(root, "threads.sqlite")
  let store = new ThreadStore(path, { oneConversation: true })
  try {
    const actor = store.person()
    const fresh = () => ({ conversationId: randomUUID(), harness: "codex", createdAt: NOW, bindings: [] })
    const first = fresh()
    const source = store.registerJournal(first, actor, "a")
    const ref = { harness: first.harness, path: join(root, "one"), nativeId: randomUUID() }
    store.registerJournal({ ...first, bindings: [{ provider: ref.harness, nativeId: ref.nativeId, path: ref.path }] }, actor)
    store.keepApex({ thread: source.thread, name: "Work", createdAt: NOW, changedAt: NOW,
      from: "thread", by: "person", owner: { kind: "person", id: store.localPrincipal } })
    const tab = () => store.createSession({ thread: source.thread, actor, operationId: randomUUID(), creator: "a" })
    const draft = tab()
    const current = tab()
    const last = { ...fresh(), session: current.session }
    store.registerJournal(last, actor, "a")
    assert.deepEqual(store.place(ref, actor), source)
    assert.deepEqual(store.journalPlacement(first.conversationId), source)
    assert.deepEqual(store.publication("a").threads, new Set([source.thread]))
    assert.ok(store.dropApex(source.thread))
    const earlier = { thread: splitThreadId(source.thread, source.session), session: source.session }
    assert.deepEqual(store.journalPlacement(first.conversationId), earlier)
    assert.deepEqual(store.place(ref, actor), earlier)
    assert.deepEqual(store.journalPlacement(last.conversationId), current)
    assert.deepEqual(store.publication("a").threads, new Set([source.thread, earlier.thread]))
    const filled = store.registerJournal({ ...fresh(), session: draft.session }, actor, "a")
    assert.equal(filled.thread, splitThreadId(source.thread, draft.session))
    assert.equal(store.publication("a").threads.size, 3)
    const db = new DatabaseSync(path)
    try {
      db.prepare("UPDATE journal_accounts SET owner='b' WHERE session=?").run(draft.session)
      assert.deepEqual(store.publication("b").threads, new Set([filled.thread]))
      assert.equal(undoThreadSplits(db).rejoined, 2)
      assert.deepEqual(store.journalPlacement(first.conversationId), source)
      assert.deepEqual(store.place(ref, actor), source)
      assert.equal(store.publication("a").sessions.size, 0)
      assert.equal(store.publication("b").sessions.size, 0)
      assert.equal(db.prepare("SELECT count(*) AS n FROM journal_accounts WHERE thread=?").get(source.thread)?.n, 3)
    } finally { db.close() }
    store.close()
    store = new ThreadStore(path, { oneConversation: true })
    assert.deepEqual(store.publication("a").sessions, new Set([source.session, current.session]))
    assert.deepEqual(store.publication("b").sessions, new Set([draft.session]))
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

for (const mode of ["group", "apex", "beside"]) {
  test(`empty tabs leave proven ${mode} Sessions available across restart and reverse first sends`, () => {
    const root = mkdtempSync(join(tmpdir(), "mako-tabs-"))
    const open = () => new ThreadStore(join(root, "threads.sqlite"), { oneConversation: mode !== "group" })
    let store = open()
    const actor = store.person()
    const fresh = () => ({ conversationId: randomUUID(), harness: "codex", createdAt: NOW, bindings: [] })
    try {
      const source = store.registerJournal(fresh(), actor, "a")
      if (mode === "apex") store.keepApex({ thread: source.thread, name: "Work", createdAt: NOW, changedAt: NOW,
        from: "thread", by: "person", owner: { kind: "person", id: store.localPrincipal } })
      const tab = () => store.createSession({ operationId: randomUUID(), thread: source.thread, actor, creator: "a" })
      const first = tab()
      const second = tab()
      assert.equal(first.thread === source.thread, mode !== "beside")
      store.close()
      store = open()
      const send = (session: typeof source.session) => store.registerJournal({ ...fresh(), session }, actor, "a")
      send(second.session)
      assert.deepEqual(store.publication("a").sessions, new Set([source.session, second.session]))
      const abandoned = tab()
      send(first.session)
      const last = tab()
      send(last.session)
      const proven = new Set([source.session, first.session, second.session, last.session])
      store.close()
      store = open()
      assert.deepEqual(store.publication("a").sessions, proven)
      assert.equal(store.publication("a").conversations.size, proven.size)
      const records = new DatabaseSync(store.path, { readOnly: true })
      try {
        assert.deepEqual(records.prepare("SELECT session FROM session_reservations").all().map(row => row.session), [abandoned.session])
      } finally {
        records.close()
      }
      assert.equal(store.publication("b").sessions.size, 0)
      store.registerJournal({ ...fresh(), session: abandoned.session }, actor, "b")
      assert.equal(store.publication("b").sessions.size, 0)
      assert.deepEqual(store.publication("a").sessions, mode === "beside" ? proven : new Set(), "a mismatched journal withholds its group")
    } finally {
      store.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
}

test("a reserved Session cannot inherit an account from a replay, another login, a resume or an unowned Thread", () => {
  const root = mkdtempSync(join(tmpdir(), "mako-reservation-"))
  const store = new ThreadStore(join(root, "threads.sqlite"), { oneConversation: true })
  const actor = store.person()
  const fresh = () => ({ conversationId: randomUUID(), harness: "codex", createdAt: NOW, bindings: [] })
  try {
    const source = store.registerJournal(fresh(), actor, "a")
    const legacy = store.registerJournal(fresh(), actor)
    for (const [thread, creator, sender] of [
      [source.thread, undefined, "a"], [source.thread, "b", "b"], [source.thread, "a", "b"], [legacy.thread, "a", "a"],
    ] as const) {
      const operationId = randomUUID()
      const tab = store.createSession({ operationId, thread, creator, actor })
      assert.deepEqual(store.createSession({ operationId, thread, actor, creator: sender }), tab)
      store.registerJournal({ ...fresh(), session: tab.session }, actor, sender)
      assert.equal(store.publication(sender).sessions.has(tab.session), false)
    }
    const resume = store.createSession({ operationId: randomUUID(), thread: source.thread, creator: "a", actor })
    store.registerJournal({ ...fresh(), session: resume.session, bindings: [{ provider: "codex", nativeId: randomUUID() }] }, actor, "a")
    assert.deepEqual(store.publication("a").sessions, new Set([source.session]))
    assert.equal(store.publication("b").sessions.size, 0)
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

function reviewDesk(sources: Parameters<typeof declareSessionReview>[1]) {
  let read!: () => Promise<SessionReview | null>
  let confirm!: (choices: string[]) => Promise<boolean>
  declareSessionReview({ handle(channel, listener) {
    if (channel === "mako:review-sessions") {
      // SAFETY: this registered channel takes no arguments and returns the local review.
      read = listener as typeof read
    }
    if (channel === "mako:confirm-sessions") confirm = async choices => {
      // SAFETY: the generated schema for this channel validates the exact argument tuple of its listener.
      const args = hostCallSchema(channel).parse([choices]) as HostArguments<typeof channel>
      return await listener(...args) === true
    }
  } }, sources)
  return { read, confirm }
}

const ReviewChoicesSchema = z.lazy(() => z.object({ sessions: z.array(z.object({ session: z.string(), choice: z.string() })) }))

async function reviewTransport(sources: Parameters<typeof declareSessionReview>[1]) {
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: value => value,
    breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  declareSessionReview(methods, sources)
  using setup = new DisposableStack()
  const listen = fixtureListener(sources.journalRoot, setup)
  const socket = await listen("review", methods.invoke.bind(methods))
  const window = randomUUID()
  let mismatch: unknown
  setup.defer(followHostLog(line => {
    if (line.scope === "sessions") mismatch = line.fields?.["changed"]
  }))
  const cleanup = setup.move()
  const invoke = async (channel: string, args: unknown[], client: string = window) => decodeRuntimeValue(
    await invokeRuntimeEncoded(socket, client, channel, args, 1, { history: true, correlationId: randomUUID() }))
  return {
    read: async () => {
      const result = await invoke("mako:review-sessions", [])
      return ReviewChoicesSchema.parse(result).sessions
    },
    confirm: (choices: string[], client?: string) => invoke("mako:confirm-sessions", [choices], client),
    mismatch: () => mismatch,
    close: () => cleanup.dispose(),
  }
}

function codexIndex(root: string) {
  const db = new DatabaseSync(join(root, ".codex", "state_5.sqlite"))
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
    CREATE TABLE threads(id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, updated_at_ms INTEGER,
      thread_source TEXT, rollout_path TEXT, archived INTEGER DEFAULT 0);
    INSERT INTO threads(id,title,updated_at_ms) VALUES ('other','Another Session',1)`)
  return {
    db,
    add: (id: string, path: string) => db.prepare("INSERT INTO threads(id,title,updated_at_ms,rollout_path) VALUES (?,'Test',1,?)").run(id, path),
    other: () => db.exec("UPDATE threads SET updated_at_ms=updated_at_ms+1 WHERE id='other'"),
  }
}

test("review confirms exactly the selected local launches for one enrollment, once", async t => {
  const root = mkdtempSync(join(tmpdir(), "mako-review-"))
  const directory = join(root, ".codex", "sessions")
  mkdirSync(directory, { recursive: true })
  const open = () => new ThreadStore(join(root, "threads.sqlite"), { oneConversation: true })
  let store = open()
  const state: Extract<CloudAccountState, { status: "signed-in" }> = {
    status: "signed-in", connection: "connected", kept: "memory",
    account: { id: "a", name: "Example", email: "a@example.com", image: null, entitlements: [] },
    device: { id: uuid(1), kind: "desktop", platform: "test", name: "Example", enrolledBy: "browser", appVersion: null, createdAt: "1", lastSeenAt: "1" },
  }
  const owner = () => JSON.stringify(["https://example.com", state.account.id])
  const native: ThreadRef[] = []
  const live: LiveSummary[] = []
  const rollout = (id: string) => JSON.stringify({ type: "session_meta", payload: { id, cwd: directory } }) + "\n"
  const launch = (title: string, creator?: string, folder = directory, session?: ReturnType<ThreadStore["createSession"]>["session"],
    record?: { harness: string; path: string; nativeId: string }) => {
    const facts = { conversationId: randomUUID(), harness: record?.harness ?? "codex", createdAt: NOW, bindings: [], session }
    const placed = store.registerJournal(facts, store.person(), creator)
    const nativeId = record?.nativeId ?? randomUUID()
    const path = record?.path ?? join(folder, nativeId + ".jsonl")
    if (!record) writeFileSync(path, rollout(nativeId))
    store.registerJournal({ ...facts, bindings: [{ provider: facts.harness, nativeId, path }] }, store.person())
    const ref: ThreadRef = { nativeId, path, harness: facts.harness, sessionId: placed.session, threadId: placed.thread, bytes: record ? undefined : statSync(path).size }
    assert.deepEqual(store.place(ref, store.person()), placed)
    const row = summary(facts.conversationId, NOW, { harness: facts.harness, nativeId, title })
    const snapshot = auditSnapshot(0, facts.harness)
    snapshot.createdAt = NOW
    snapshot.session = row.session
    snapshot.requests = [{ id: facts.conversationId, text: "Test", attachments: [], status: "completed", actor: store.person() }]
    snapshot.threadPath = row.threadPath = path
    snapshot.control = { session, activeBindingId: facts.conversationId, transfers: [], merges: [], bindings: [{
      id: facts.conversationId, provider: facts.harness, nativeId, path, includesBase: true, coveredBlocks: 0,
    }] }
    row.nativePaths = [path]
    row.nativeIds = [{ provider: facts.harness, nativeId }]
    const journal = new LiveJournal(root, facts.conversationId)
    try { journal.commit(snapshot) } finally { journal.close() }
    native.push(ref)
    live.push(row)
    return { ...placed, facts, ref, row }
  }
  let enrollment: string | undefined = "first"
  let moved = false
  let changed = 0
  const sources: Parameters<typeof declareSessionReview>[1] = {
    journalRoot: root, place: homePlace(root), store: () => store, owner, enrollment: () => enrollment, account: () => ({ cloud: "example.com", state }),
    waitForReview: () => undefined, reviewRevision: summary => summary.revision,
    summaries: () => live, hidden: () => new Set(), native: () => native, moving: () => moved, changed: () => { changed++ },
  }
  const desk = () => reviewDesk(sources)
  try {
    const a = owner()
    const first = launch("First")
    // The catalog can use a directory alias while the store keeps the physical path.
    const alias = join(directory, "alias")
    const records = join(directory, "records")
    mkdirSync(records)
    symlinkSync(records, alias, "junction")
    const second = launch("Second", undefined, alias)
    const owned = launch("Owned", a)
    const mixed = launch("Multiple journals")
    store.registerJournal({ ...mixed.facts, conversationId: randomUUID(), bindings: [{ provider: mixed.ref.harness, nativeId: mixed.ref.nativeId, path: mixed.ref.path }] }, store.person())
    const disputed = launch("Duplicate native ID")
    native.push({ ...disputed.ref, path: join(root, "other") })
    const { read, confirm } = desk()
    const candidates = (await read())!.sessions
    assert.deepEqual(candidates.map(row => row.title).sort(), ["First", "Second"])
    assert.deepEqual([...store.publication(a).sessions], [owned.session], "closing without confirming is a read")
    const one = candidates.find(row => row.session === first.session)!.choice
    const two = candidates.find(row => row.session === second.session)!.choice
    assert.equal(hostCallReplay("mako:confirm-sessions"), "never")
    assert.equal(await withHostClient("gateway:web:test", read), null)
    assert.equal(await withHostClient("app", () => confirm([one]), false, undefined, { sessionProof: "fixture" }), false)
    assert.equal(await confirm([]), false)
    assert.equal(await confirm([one, one]), false)
    assert.equal(await confirm([one, ""]), false)
    assert.equal(await confirm([one, owned.session]), false)
    unlinkSync(alias)
    const replacement = join(directory, "moved")
    mkdirSync(replacement)
    symlinkSync(replacement, alias, "junction")
    assert.equal(await confirm([two]), false, "a redirected alias no longer matches the stored record")
    unlinkSync(alias)
    symlinkSync(records, alias, "junction")
    state.account.id = "b"
    assert.equal(await confirm([one]), false)
    state.account.id = "a"
    enrollment = undefined
    assert.equal(await confirm([one]), false)
    enrollment = "second"
    assert.equal(await confirm([one]), false)
    enrollment = "first"
    state.connection = "offline"
    assert.equal(await read(), null)
    assert.equal(await confirm([one]), false)
    state.connection = "connected"
    state.account.entitlements.push("cloud")
    assert.equal(await confirm([one]), false)
    state.account.entitlements.pop()
    moved = true
    assert.equal(await confirm([one]), false)
    moved = false
    const inFlight = confirm([one])
    state.account.id = "b"
    assert.equal(await inFlight, false, "an account change while reading the record invalidates the choice")
    state.account.id = "a"
    const original = first.ref.path
    first.ref.path = join(root, "replacement")
    assert.deepEqual((await read())!.sessions.map(row => row.title), ["Second"], "a stale locator cannot transfer a native identity")
    first.ref.path = original
    first.ref.revision = "2"
    assert.equal(await confirm([one, two]), false, "never apply the other half")
    delete first.ref.revision
    first.row.revision++
    assert.equal(await confirm([one, two]), false)
    assert.equal(await desk().confirm([two]), false, "a restart invalidates an outstanding review")
    assert.equal(changed, 0)
    assert.deepEqual([...store.publication(a).sessions], [owned.session])
    const competing = new ThreadStore(store.path)
    try {
      competing.registerJournal({ ...first.facts, bindings: [{ provider: "codex", nativeId: randomUUID() }] }, competing.person())
    } finally {
      competing.close()
    }
    assert.deepEqual((await read())!.sessions.map(row => row.title), ["Second"])
    assert.equal(await confirm([two]), true)
    assert.equal(await confirm([two]), false, "a lost answer cannot reassign the Session")
    assert.equal(changed, 1)
    const race = launch("In two windows")
    const before = (await read())!.sessions[0]!
    state.account.id = "b"
    const b = owner()
    const other = desk()
    const otherChoice = (await other.read())!.sessions.find(row => row.session === race.session)!.choice
    assert.equal(await other.confirm([otherChoice]), true)
    state.account.id = "a"
    assert.equal(await confirm([before.choice]), false)
    assert.equal(changed, 2)
    store.close()
    store = open()
    const listed = (account: string) => ownedSessions({
      ...host(live), publication: store.publication(account), placement: id => store.journalPlacement(id),
      executions: ids => store.executionsOf(ids), titles: ids => store.titlesOf(ids),
    }).map(row => row.session).sort()
    assert.deepEqual(listed(a), [owned.session, second.session].sort())
    assert.deepEqual(listed(b), [race.session])
    assert.deepEqual(store.publication(b).sessions, new Set([race.session]))
    assert.deepEqual(store.publication(a).sessions, new Set([owned.session, second.session]))
    assert.ok(store.publication(a).review, "unresolved work still protects previous inventory")
    state.account.id = "b"
    assert.deepEqual(store.publication(owner()).sessions, new Set([race.session]))
    assert.deepEqual((await read())!.sessions, [])
    assert.equal(await confirm([two]), false)

    // A legacy tab can itself have started Fins. A change to that family invalidates an open review.
    const tab = store.createSession({ operationId: randomUUID(), thread: race.thread, actor: store.person() })
    const parent = launch("Parent", undefined, directory, tab.session)
    assert.ok(parent.row.threadPath, "a new tab records its native path after the first send")
    const beforeFin = (await read())!.sessions[0]!
    const saved = new DatabaseSync(join(root, parent.facts.conversationId + ".sqlite"))
    try {
      saved.exec("UPDATE metadata SET value=json_set(value,'$.control.bindings[0].resumed',json('true'))")
      assert.equal(await confirm([beforeFin.choice]), false)
      assert.deepEqual((await read())!.sessions, [], "a native resume in an allocated tab stays local")
      saved.exec("UPDATE metadata SET value=json_remove(value,'$.control.bindings[0].resumed')")
    } finally {
      saved.close()
    }
    const child = launch("Fin")
    const edge = store.keepEdge({ child: child.thread, parent: parent.thread, parentSession: parent.session, name: "work",
      role: "worker", origin: "started", asked: { brief: { objective: "Test" } }, op: "start:work", startedBy: store.person(), createdAt: NOW })
    child.ref.parent = child.row.parent = { thread: parent.thread, session: parent.session }
    assert.equal(await confirm([beforeFin.choice]), false)
    assert.deepEqual((await read())!.sessions.map(item => item.title), ["Parent"])
    assert.ok(await confirm([(await read())!.sessions[0]!.choice]))
    assert.equal(store.publication(b).sessions.has(child.session), false)
    state.account.id = "a"
    assert.deepEqual((await read())!.sessions, [], "the exact parent must belong to this account")
    state.account.id = "b"
    const childChoice = (await read())!.sessions[0]!.choice
    child.row.session.status = "running"
    assert.equal(await confirm([childChoice]), false)
    child.row.session.status = "ready"
    child.ref.parent = { thread: race.thread, session: race.session }
    assert.equal(await confirm([childChoice]), false, "another proven parent is still the wrong parent")
    child.ref.parent = child.row.parent
    assert.ok(await confirm([childChoice]))
    assert.ok(store.publication(b).sessions.has(child.session))
    const lateTab = store.createSession({ operationId: randomUUID(), thread: race.thread, actor: store.person(), creator: b })
    launch("Account changed on first send", a, directory, lateTab.session)
    assert.deepEqual((await read())!.sessions, [], "a failed account check cannot turn a reservation into a legacy launch")
    const foreign = launch("Other account", a)
    const blocked = store.createSession({ operationId: randomUUID(), thread: foreign.thread, actor: store.person() })
    launch("Another account's tab", undefined, directory, blocked.session)
    const conflict = launch("Mixed family")
    store.keepEdge({ ...edge, op: "other", child: foreign.thread, parent: conflict.thread, parentSession: conflict.session })
    const linked = launch("Linked")
    store.keepEdge({ ...edge, op: "link", name: "link", child: linked.thread, origin: "linked" })
    assert.deepEqual((await read())!.sessions, [], "linked work and conflicting families stay local")

    const offered = async (session: string) => (await read())!.sessions.find(row => row.session === session)?.choice
    await t.test("the reader reopens the literal file even when the catalog and a same-prefix file stay unchanged", async () => {
      const prefix = join(directory, "literal")
      const folder = prefix + "#part"
      mkdirSync(folder)
      const file = launch("With hash", undefined, folder)
      const first = await offered(file.session)
      assert.ok(first, "a literal hash needs no prefix file")
      writeFileSync(prefix, "unrelated")
      const previous = statSync(file.ref.path)
      writeFileSync(file.ref.path, rollout(randomUUID()))
      utimesSync(file.ref.path, previous.atime, previous.mtime)
      assert.equal(await confirm([first]), false)
      assert.equal(await offered(file.session), undefined, "the current native ID disagrees with the unchanged catalog")
      writeFileSync(file.ref.path, rollout(file.ref.nativeId))
      const restored = await offered(file.session)
      assert.ok(restored)
      writeFileSync(file.ref.path, rollout(file.ref.nativeId) + " ")
      assert.equal(await confirm([restored]), false)
      writeFileSync(file.ref.path, rollout(file.ref.nativeId))
      const last = await offered(file.session)
      assert.ok(last)
      unlinkSync(file.ref.path)
      assert.equal(await confirm([last]), false)
      assert.equal(await offered(file.session), undefined)
      assert.ok(!store.publication(b).sessions.has(file.session))
    })

    await t.test("a shared database must still contain this logical record at the reviewed revision", async () => {
      const folder = join(root, ".local", "share", "opencode")
      mkdirSync(folder, { recursive: true })
      const path = join(folder, "opencode.db")
      const db = new DatabaseSync(path)
      try {
        db.exec(`PRAGMA journal_mode=WAL;
          PRAGMA wal_autocheckpoint=0;
          CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, name TEXT);
          CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER,
            time_updated INTEGER, time_archived INTEGER, project_id TEXT, model TEXT, parent_id TEXT);
          CREATE TABLE session_message (session_id TEXT, time_updated INTEGER, id TEXT, time_created INTEGER, data TEXT);
          INSERT INTO session(id,title,time_created,time_updated) VALUES ('ses_local','Original',1,2),('ses_other','Other',1,2);`)
        const entry = launch("In database", undefined, directory, undefined,
          { harness: "opencode", path: path + "#ses_local", nativeId: "ses_local" })
        const original = await offered(entry.session)
        assert.ok(original)
        const before = statSync(path)
        db.exec("UPDATE session SET title='Changed' WHERE id='ses_local'")
        assert.equal(statSync(path).mtimeMs, before.mtimeMs, "the WAL alone changed")
        assert.equal(await confirm([original]), false)
        const changed = await offered(entry.session)
        assert.ok(changed)
        db.exec("UPDATE session SET time_archived=3 WHERE id='ses_local'")
        assert.equal(await confirm([changed]), false)
        assert.equal(await offered(entry.session), undefined)
        db.exec("UPDATE session SET time_archived=NULL WHERE id='ses_local'")
        const current = await offered(entry.session)
        assert.ok(current)
        db.exec("DELETE FROM session WHERE id='ses_local'")
        assert.equal(await confirm([current]), false)
        assert.equal(await offered(entry.session), undefined, "the other row cannot prove the deleted one")
        assert.ok(!store.publication(b).sessions.has(entry.session))
      } finally {
        db.close()
      }
    })
    await t.test("reading the same source back into memory keeps an idle desktop selection valid", async () => {
      const batch = Array.from({ length: 17 }, (_, i) => {
        const entry = launch("Saved " + i)
        const id = entry.facts.conversationId
        if (i < 15) {
          const journal = new LiveJournal(root, id)
          try {
            const saved = journal.read()!
            const { harness, nativeId, path } = entry.ref
            const control = saved.control!
            const bindings = control.bindings.map(binding => ({ ...binding, coveredBlocks: 1 }))
            journal.commit({ ...saved, baseSource: { harness, nativeId, path }, revision: saved.revision + 1,
              blocks: [{ type: "text", text: "Saved answer" }], baseCoveredBlocks: 1, baseLiveStart: 0,
              control: { ...control, bindings } }, saved)
          } finally { journal.close() }
        }
        return { ...entry, id }
      })
      const ids = new Set(batch.map(row => row.id))
      let truncated = false
      let duringReview: string | undefined
      const runtime = new LiveConversations({ root, appPath: root, driver: () => undefined, emit() {},
        history: async path => {
          const ref = batch.find(row => row.ref.path === path)?.ref
          return ref ? { ref, entries: [{ type: "text", text: "Saved answer" }], start: 0, total: truncated ? 2 : 1, hasEarlier: false } : null
        } })
      await using running = new AsyncDisposableStack()
      running.defer(async () => { await runtime.stop() })
      const transport = await reviewTransport({ ...sources, summaries: () => runtime.summaries(ids),
        waitForReview: async id => {
          if (id === duringReview) await runtime.historyReady(id)
          await runtime.waitForReview(id)
        }, reviewRevision: summary => runtime.reviewRevision(summary) })
      try {
        const choices = async () => {
          const rows = await transport.read()
          assert.deepEqual(rows.map(row => row.session).sort(), batch.map(row => row.session).sort())
          return rows.map(row => row.choice)
        }
        const reload = async (count: number) => {
          for (const { id } of batch.slice(0, count)) {
            const unloaded = runtime.snapshot(id)!
            assert.equal(unloaded.base, null)
            await runtime.historyReady(id)
            const loaded = runtime.snapshot(id)!
            assert.ok(loaded.base && loaded.revision > unloaded.revision)
            assert.ok(runtime.letGo(id))
          }
        }
        await reload(15)
        const before = await choices()
        await reload(9)
        assert.ok((await choices()).every(choice => before.includes(choice)))
        truncated = true
        await reload(1)
        truncated = false
        assert.equal(await transport.confirm(before), false, "an incomplete read has no proof of equivalence")
        assert.equal(transport.mismatch(), "revision")
        const reviewed = await choices()
        assert.equal(reviewed.filter(choice => !before.includes(choice)).length, 1)
        const target = batch[0]!
        await runtime.historyReady(target.id)
        assert.ok(runtime.recordNote(target.id, "Event", "A real change"))
        assert.equal(await transport.confirm(reviewed), false, "a real edit still cancels all 17 choices")
        assert.ok(batch.every(row => !store.publication(owner()).sessions.has(row.session)))
        const edited = await choices()
        assert.equal(edited.filter(choice => !reviewed.includes(choice)).length, 1)
        const other = batch[1]!
        const { path, nativeId } = other.ref
        writeFileSync(path, rollout(nativeId) + "\n")
        await runtime.historyReady(other.id)
        assert.equal(await transport.confirm(edited), false, "a restore cannot mask an edit to the native record")
        assert.ok(batch.every(row => !store.publication(owner()).sessions.has(row.session)))
        other.ref.bytes = statSync(path).size
        assert.ok(runtime.letGo(other.id))
        const fresh = await choices()
        duringReview = other.id
        assert.equal(await transport.confirm(fresh), true, "the history can return during proof collection")
        assert.ok(batch.every(row => store.publication(owner()).sessions.has(row.session)))
      } finally {
        transport.close()
      }
    })
    await t.test("a desktop batch signs each rollout, independent of unrelated index writes", async () => {
      using files = new DisposableStack()
      const metadata = codexIndex(root)
      files.defer(() => unlinkSync(join(root, ".codex", "state_5.sqlite")))
      files.defer(() => metadata.db.close())
      const batch = Array.from({ length: 12 }, (_, i) => {
        const entry = launch("Idle " + i)
        metadata.add(entry.ref.nativeId, entry.ref.path)
        return entry
      })
      const ids = new Set(batch.map(entry => entry.facts.conversationId))
      const firstId = batch[0]!.facts.conversationId
      let waiting = false
      const runtime = new LiveConversations({ root, appPath: root, driver: () => undefined, history: async () => null,
        emit() {}, agents: () => ({ roster: () => [], stopChild: async () => false, settled: () => {},
          leadsFins: () => true, frontDoor: () => [], ruleLines: () => ({}),
          turnWaitLine: id => id === firstId && waiting ? { wait: "fixture", description: "Waiting", items: [], returnWhen: "all" } : undefined }) })
      let duringCheck: (() => void) | undefined
      let busy = false
      let moveDuringRead = false
      await using running = new AsyncDisposableStack()
      running.defer(async () => { await runtime.stop() })
      const transport = await reviewTransport({ ...sources,
        summaries: () => runtime.summaries(ids),
        native: () => {
          if (moveDuringRead) queueMicrotask(metadata.other)
          moveDuringRead = false
          return native
        },
        waitForReview: id => {
          if (busy) metadata.other()
          return runtime.waitForReview(id)
        },
        reviewRevision: summary => {
          duringCheck?.()
          if (busy) metadata.other()
          return runtime.reviewRevision(summary)
        },
      })
      try {
        const target = batch[0]!
        const id = target.ref.nativeId
        const choices = async () => {
          const rows = await transport.read()
          assert.deepEqual(rows.map(row => row.session).sort(), batch.map(entry => entry.session).sort())
          return rows.map(row => row.choice)
        }
        const reader = new CodexProvider(new NativeStores(true), root)
        const refresh = async () => {
          const file = await reader.stat(target.ref.path)
          assert.ok(file)
          const ref = await reader.peek(file)
          assert.ok(ref)
          Object.assign(target.ref, ref, { revision: file.revision })
        }
        await refresh()
        const before = await choices()
        metadata.other()
        await refresh()
        assert.ok((await choices()).every(choice => before.includes(choice)), "another Session's WAL commit leaves the batch stable")
        metadata.db.prepare("UPDATE threads SET updated_at_ms=2 WHERE id=?").run(id)
        assert.equal(await transport.confirm(before), false, "even a timestamp change hidden by the newer rollout mtime counts")
        assert.equal(transport.mismatch(), "native")
        assert.ok(batch.every(entry => !store.publication(owner()).sessions.has(entry.session)))
        const changed = await choices()
        assert.equal(before.filter(choice => !changed.includes(choice)).length, 1)
        const unavailable = async () => assert.ok(!(await transport.read()).some(row => row.session === target.session))
        metadata.db.prepare("UPDATE threads SET rollout_path=? WHERE id=?").run(batch[1]!.ref.path, id)
        await unavailable()
        metadata.db.prepare("UPDATE threads SET rollout_path=?, archived=1 WHERE id=?").run(target.ref.path, id)
        await unavailable()
        metadata.db.prepare("UPDATE threads SET archived=0, name='Old' WHERE id=?").run(id)
        await refresh()
        metadata.db.prepare("UPDATE threads SET name='Renamed' WHERE id=?").run(id)
        await unavailable()
        await refresh()
        assert.equal(await transport.confirm(changed), false)
        assert.ok(runtime.snapshot(firstId))
        const current = await choices()
        assert.ok(runtime.offerSuggestion(firstId, { text: "Next step", after: firstId, by: "utility" }))
        assert.ok((await choices()).every(choice => current.includes(choice)), "an unsent composer suggestion changes no journal content")
        const beforeWait = runtime.snapshot(firstId)!.revision
        waiting = true
        runtime.waitChanged(firstId)
        assert.ok(runtime.snapshot(firstId)!.revision > beforeWait)
        assert.ok((await choices()).every(choice => current.includes(choice)), "an idle wait line is not a change to the saved work")
        assert.ok(runtime.letGo(firstId))
        assert.ok((await choices()).every(choice => current.includes(choice)), "unloading preserves the reviewed revision")
        assert.ok(runtime.snapshot(firstId))
        assert.ok((await choices()).every(choice => current.includes(choice)), "reloading restores the same wait line")
        duringCheck = () => {
          duringCheck = undefined
          metadata.db.prepare("UPDATE threads SET updated_at_ms=updated_at_ms+1 WHERE id=?").run(id)
        }
        assert.equal(await transport.confirm(current), false)
        assert.equal(transport.mismatch(), "shared")
        assert.ok(batch.every(entry => !store.publication(owner()).sessions.has(entry.session)))
        busy = true
        const stable = await choices()
        state.device.lastSeenAt = "2"
        native.reverse()
        metadata.other()
        metadata.db.exec("PRAGMA wal_checkpoint(PASSIVE)")
        waiting = false
        runtime.waitChanged(firstId)
        const writes = () => Number(metadata.db.prepare("SELECT updated_at_ms FROM threads WHERE id='other'").get()?.updated_at_ms)
        moveDuringRead = true
        const checkpoint = writes()
        assert.equal(await transport.confirm(stable.reverse()), true, "unrelated commits during reads and final checks preserve all 12 choices")
        assert.equal(writes() - checkpoint, 25, "one during peek, twelve after the reads and twelve inside the write transaction")
        assert.ok(batch.every(entry => store.publication(owner()).sessions.has(entry.session)))
      } finally {
        transport.close()
      }
    })
    await t.test("local starts can prove two spellings of one record but never two competing records", async () => {
      const index = codexIndex(root)
      const db = new DatabaseSync(store.path)
      const encoded = (origin: "catalog" | "journal") => {
        const nativeId = randomUUID()
        const plain = join(directory, `rollout-2026-01-01T00-00-00-${nativeId}.jsonl`)
        const zipped = plain + ".zst"
        const text = rollout(nativeId)
        const [path, other]: [string, string] = origin === "journal" ? [zipped, plain] : [plain, zipped]
        const write = (file: string) => writeFileSync(file, file === plain ? text : zstdCompressSync(Buffer.from(text)))
        write(path)
        const work = launch("Encoded", undefined, directory, undefined, { nativeId, path, harness: "codex" })
        unlinkSync(path)
        write(other)
        if (origin === "catalog") assert.deepEqual(store.place({ ...work.ref, path: other }, store.person()), { session: work.session, thread: work.thread })
        else store.registerJournal({ ...work.facts, bindings: [{ provider: "codex", nativeId, path: other }] }, store.person())
        unlinkSync(other)
        write(path)
        index.add(nativeId, plain)
        return { ...work, zipped }
      }
      try {
        const active = encoded("catalog")
        const earlier = encoded("journal")
        const old = launch("Missing elsewhere")
        const different = launch("Same ID elsewhere")
        const elsewhere = join(directory, "elsewhere")
        mkdirSync(elsewhere)
        store.place({ ...old.ref, path: join(elsewhere, old.ref.nativeId + ".jsonl") }, store.person())
        const other = join(elsewhere, different.ref.nativeId + ".jsonl")
        writeFileSync(other, rollout(different.ref.nativeId))
        store.place({ ...different.ref, path: other }, store.person())
        const original = join(directory, "physical")
        mkdirSync(original)
        const aliased = launch("One file", undefined, original)
        const link = join(directory, "before-link")
        const binding = { provider: "codex", nativeId: aliased.ref.nativeId, path: join(link, aliased.ref.nativeId + ".jsonl") }
        store.registerJournal({ ...aliased.facts, bindings: [binding] }, store.person())
        symlinkSync(original, link, "junction")
        const selected = [active, earlier, aliased].map(work => work.session).sort()
        const ids = new Set<string>([active, earlier, aliased, old, different].map(work => work.facts.conversationId))
        let interrupt: (() => void) | undefined
        const hidden = new Set<string>()
        const local = () => reviewDesk({ ...sources, hidden: () => hidden, summaries: () => live.filter(row => ids.has(row.session.id)),
          waitForReview: () => { const change = interrupt; interrupt = undefined; change?.(); return undefined } })
        const view = local()
        const offered = async () => (await view.read())!.sessions.map(item => item.session).sort()
        assert.deepEqual(await offered(), selected)
        const choices = (await view.read())!.sessions.map(item => item.choice)
        const unshared = () => assert.ok(selected.every(session => !store.publication(owner()).sessions.has(session)))
        unshared()
        const conflict = () => writeFileSync(active.zipped, zstdCompressSync(Buffer.from(rollout(randomUUID()))))
        interrupt = conflict
        assert.equal(await view.confirm(choices), false, "a second encoding appearing after provider checks invalidates the whole batch")
        unshared()
        assert.ok(!(await offered()).includes(active.session))
        unlinkSync(active.zipped)
        interrupt = () => {
          unlinkSync(link)
          symlinkSync(records, link, "junction")
        }
        assert.equal(await view.confirm(choices), false, "redirected folder alias")
        unlinkSync(link)
        symlinkSync(original, link, "junction")
        hidden.add(threadArchiveKey({ kind: "file", path: realpathSync.native(active.ref.path) + ".zst" }))
        assert.ok(!(await offered()).includes(active.session), "archive on the earlier path")
        hidden.clear()
        index.db.prepare("DELETE FROM threads WHERE id=?").run(active.ref.nativeId)
        assert.ok(!(await offered()).includes(active.session), "an absent alternative needs the authoritative index row")
        index.add(active.ref.nativeId, active.ref.path)
        const origin = (value: string) => db.prepare("UPDATE locators SET origin=? WHERE session_id=? AND path=?")
          .run(value, active.session, realpathSync.native(active.ref.path) + ".zst")
        const previous = (await view.read())!.sessions.map(item => item.choice)
        origin("journal")
        assert.equal(await view.confirm(previous), false, "the exact locator origins must still match")
        origin("catalog")
        const foreign = randomUUID()
        const refreshed = (await view.read())!.sessions.map(item => item.choice)
        interrupt = () => { db.prepare("INSERT INTO locators VALUES (?, ?, ?, ?, ?, 'catalog')")
          .run(foreign, active.zipped, active.ref.harness, active.ref.nativeId, active.session) }
        assert.equal(await view.confirm(refreshed), false)
        assert.ok(!(await offered()).includes(active.session))
        db.prepare("DELETE FROM locators WHERE device_id=?").run(foreign)
        unshared()
        const reviewed = (await view.read())!.sessions.map(item => item.choice)
        store.close()
        store = open()
        const restarted = local()
        assert.equal(await restarted.confirm(reviewed), false)
        const fresh = (await restarted.read())!.sessions
        assert.deepEqual(fresh.map(item => item.session).sort(), selected)
        assert.ok(await restarted.confirm(fresh.map(item => item.choice)))
        store.close()
        store = open()
        assert.ok(selected.every(session => store.publication(owner()).sessions.has(session)))
        assert.ok(selected.every(session => !store.publication(a).sessions.has(session)))
        assert.ok([old, different].every(work => !store.publication(owner()).sessions.has(work.session)))
      } finally {
        index.db.close()
        db.close()
      }
    })
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("only the person can assign a split local launch across verified transfers, without its imported sibling or Fins", async () => {
  const root = mkdtempSync(join(tmpdir(), "mako-review-transfer-"))
  const directory = join(root, ".codex", "sessions", "literal#folder")
  const folder = join(root, ".local", "share", "opencode")
  mkdirSync(directory, { recursive: true })
  mkdirSync(folder, { recursive: true })
  const path = join(root, "threads.sqlite")
  const database = join(folder, "opencode.db")
  const db = new DatabaseSync(database)
  const open = (oneConversation: boolean) => new ThreadStore(path, { oneConversation, now: () => NOW })
  let store = open(false)
  const index = new DatabaseSync(path)
  let live: LiveConversations | undefined
  const state: Extract<CloudAccountState, { status: "signed-in" }> = {
    status: "signed-in", connection: "connected", kept: "memory",
    account: { id: "a", name: "Example", email: "a@example.com", image: null, entitlements: [] },
    device: { id: uuid(1), kind: "desktop", platform: "test", name: "Example", enrolledBy: "browser", appVersion: null, createdAt: "1", lastSeenAt: "1" },
  }
  const owner = () => JSON.stringify(["https://example.com", state.account.id])
  try {
    db.exec(`PRAGMA journal_mode=WAL;
      PRAGMA wal_autocheckpoint=0;
      CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, name TEXT);
      CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER,
        time_updated INTEGER, time_archived INTEGER, project_id TEXT, model TEXT, parent_id TEXT);
      CREATE TABLE session_message (session_id TEXT, time_updated INTEGER, id TEXT, time_created INTEGER, data TEXT);
      INSERT INTO session(id,title,time_created,time_updated) VALUES ('ses_tab','Tab',1,2);`)
    const actor = store.person()
    const source = store.place({ harness: "codex", nativeId: randomUUID(), path: join(root, "other.jsonl") }, actor)
    const operationId = randomUUID()
    const tab = store.createSession({ thread: source.thread, actor, operationId })
    const id = randomUUID()
    const rollout = randomUUID()
    const first = { id, nativeId: rollout, provider: "codex", path: join(directory, `rollout-2026-01-01T00-00-00-${rollout}.jsonl`), coveredBlocks: 0, includesBase: true }
    const last = { ...first, id: randomUUID(), provider: "opencode", nativeId: "ses_tab", path: database + "#ses_tab" }
    const file = (nativeId: string) => writeFileSync(first.path, JSON.stringify({ type: "session_meta", payload: { id: nativeId, cwd: root } }) + "\n")
    file(first.nativeId)
    const bindings = [first, last]
    const snapshot = auditSnapshot(0, last.provider)
    snapshot.session = summary(id, NOW, { harness: last.provider, nativeId: last.nativeId }).session
    snapshot.threadPath = last.path
    snapshot.createdAt = NOW
    snapshot.control = {
      session: tab.session, activeBindingId: last.id, bindings, merges: [],
      questions: [{ id: randomUUID(), bindingId: last.id, dismissed: true, retired: true, native: {
        sessionId: last.nativeId, turnId: "turn", itemId: "item",
        questions: [{ id: "one", header: "Choice", question: "Private prompt", isSecret: false, allowOther: true, options: [] }],
      } }],
      transfers: [first, first, last, last, last].map((binding, n) => ({
        createdAt: NOW, input: { id: randomUUID(), provider: binding.provider, text: "", attachments: [] },
        state: { kind: "accepted", bindingId: binding.id,
          manifest: { file: "fixture", digest: "fixture", fromBlock: 0, toBlock: 0, includesBase: true, losses: [], sourceRevision: n } },
      })),
    }
    const journal = new LiveJournal(root, id)
    try { journal.commit(snapshot) } finally { journal.close() }
    const facts = { conversationId: id, createdAt: NOW, session: tab.session, harness: last.provider, bindings }
    store.registerJournal({ ...facts, bindings: [{ provider: first.provider, nativeId: first.nativeId }] }, actor)
    store.registerJournal(facts, actor)
    store.close()
    store = open(true)
    const placed = store.journalPlacement(id)!
    assert.equal(placed.thread, splitThreadId(source.thread, tab.session))
    index.prepare("DELETE FROM thread_places WHERE thread_id=?").run(placed.thread)
    const native: ThreadRef[] = bindings.map(binding => {
      const ref = { harness: binding.provider, nativeId: binding.nativeId, path: binding.path, sessionId: tab.session, threadId: placed.thread }
      assert.deepEqual(store.place(ref, actor), placed)
      return ref
    })
    const line: LiveSummary = { ...summary(id, NOW, snapshot.session), revision: snapshot.revision, threadPath: last.path,
      nativeIds: bindings.map(({ provider, nativeId }) => ({ provider, nativeId })), nativePaths: bindings.map(binding => binding.path),
      hasSessionQuestions: true, threadId: placed.thread, sessionId: tab.session }
    const hidden = new Set<string>()
    let duringRead: (() => void) | undefined
    let duringCheck: (() => void) | undefined
    const sources: Parameters<typeof declareSessionReview>[1] = { journalRoot: root, place: homePlace(root), store: () => store, owner, enrollment: () => "here",
      account: () => ({ cloud: "example.com", state }), summaries: () => live?.summaries() ?? [line],
      waitForReview: id => live?.waitForReview(id), reviewRevision: summary => {
        duringCheck?.()
        return live ? live.reviewRevision(summary) : summary.revision
      },
      native: () => {
        if (duringRead) queueMicrotask(duringRead)
        duringRead = undefined
        return native
      }, hidden: () => hidden,
      moving: () => false, changed: () => {} }
    const desk = () => reviewDesk(sources)
    const { read, confirm } = desk()
    const choice = async () => {
      const choices = (await read())!.sessions
      assert.deepEqual(choices.map(row => row.session), [tab.session])
      return choices[0]!.choice
    }
    assert.equal(store.publication(owner()).sessions.size, 0)
    const siblingChildren = ["started", "started", "attached"] as const
    const family = siblingChildren.map((origin, i) => {
      const member = store.place({ harness: "codex", nativeId: randomUUID(), path: join(root, `other-${i}.jsonl`) }, actor)
      store.keepEdge({ child: member.thread, parent: source.thread, parentSession: source.session, name: `other-${i}`,
        role: "worker", origin, asked: { brief: { objective: "Test" } }, op: `${origin}:${i}`, startedBy: actor, createdAt: NOW })
      return member
    })
    const attached = family[2]!
    const withSibling = await choice()
    index.prepare("INSERT INTO journal_accounts VALUES (?,?,?,?)").run(randomUUID(), attached.session, attached.thread, "other")
    assert.equal(await confirm([withSibling]), false, "a conflicting account on an attached descendant still blocks confirmation")
    assert.deepEqual((await read())!.sessions, [])
    index.prepare("DELETE FROM journal_accounts WHERE session=?").run(attached.session)
    const retarget = index.prepare("UPDATE thread_parents SET record=json_set(record,'$.parentSession',?) WHERE child_thread=?")
    retarget.run(tab.session, attached.thread)
    assert.deepEqual((await read())!.sessions, [], "an attachment naming the split Session is ambiguous")
    retarget.run(source.session, attached.thread)
    const before = await choice()
    const child = ThreadIdSchema.parse(randomUUID())
    store.keepEdge({ child, parent: placed.thread, parentSession: tab.session, name: "placed", role: "worker",
      origin: "started", asked: { brief: { objective: "Test" } }, op: "start:placed", startedBy: actor, createdAt: NOW,
      placed: { target: { kind: "cloud", thread: randomUUID() }, recorded: true, routed: true } })
    assert.equal(await confirm([before]), false)
    const withFin = await choice()
    state.account.id = "b"
    assert.equal(await confirm([withFin]), false)
    state.account.id = "a"
    hidden.add(threadArchiveKey({ kind: "file", path: first.path }))
    assert.equal(await confirm([withFin]), false)
    hidden.clear()
    const stamp = statSync(first.path)
    file(randomUUID())
    utimesSync(first.path, stamp.atime, stamp.mtime)
    assert.equal(await confirm([withFin]), false)
    assert.deepEqual((await read())!.sessions, [])
    file(first.nativeId)
    const withFile = await choice()
    db.exec("UPDATE session SET title='Changed' WHERE id='ses_tab'")
    assert.equal(await confirm([withFile]), false)
    const withWal = await choice()
    const saved = new DatabaseSync(join(root, id + ".sqlite"))
    try {
      const original = String(saved.prepare("SELECT value FROM metadata WHERE id=1").get()?.value)
      for (const change of [
        `json_set(value,'$.permissions',json('[{"id":"ask","sessionId":"${id}","title":"Approve","options":[]}]'))`,
        "json_remove(value,'$.control.questions[0].retired')",
        "json_set(value,'$.control.questions[0].native.questions[0].isSecret',json('true'))",
        "json_set(value,'$.control.transfers[2].state.kind','queued')",
        "json_set(value,'$.control.bindings[1].resumed',json('true'))",
        "json_set(value,'$.control.activeBindingId','" + first.id + "')",
      ]) {
        saved.exec("UPDATE metadata SET value=" + change)
        assert.equal(await confirm([withWal]), false)
        assert.deepEqual((await read())!.sessions, [])
        saved.prepare("UPDATE metadata SET value=? WHERE id=1").run(original)
      }
    } finally { saved.close() }
    const prior = await choice()
    index.prepare("UPDATE thread_splits SET position=2 WHERE thread_id=?").run(placed.thread)
    assert.equal(await confirm([prior]), false, "a changed allocation invalidates the selection")
    index.prepare("UPDATE thread_splits SET position=1 WHERE thread_id=?").run(placed.thread)
    const digest = String(index.prepare("SELECT digest FROM operations WHERE id=?").get(operationId)?.digest)
    index.prepare("UPDATE operations SET digest='unverified' WHERE id=?").run(operationId)
    assert.equal(await confirm([prior]), false)
    index.prepare("UPDATE operations SET digest=? WHERE id=?").run(digest, operationId)
    index.prepare("INSERT INTO journal_accounts VALUES (?,?,?,?)").run(randomUUID(), source.session, source.thread, "other")
    assert.deepEqual((await read())!.sessions, [])
    index.prepare("DELETE FROM journal_accounts WHERE session=?").run(source.session)
    assert.equal(await desk().confirm([prior]), false)
    const working: ChildState = { kind: "working" }
    let moving: NativeAgent = { nativeId: "mako-child:working", title: "Progress", work: "agent", background: true,
      state: entryState(working), bindingId: CHILDREN_BINDING, provider: "codex", observedAt: NOW,
      child: { thread: child, name: "placed", origin: "started", state: working } }
    const parent = new LiveConversations({ root, appPath: root, driver: () => undefined, history: async () => null,
      emit() {}, agents: () => ({ roster: () => [moving], stopChild: async () => false, settled: () => {},
        leadsFins: () => true, frontDoor: () => [], ruleLines: () => ({}) }) })
    live = parent
    const cold = await choice()
    assert.ok(parent.snapshot(id))
    assert.equal(await confirm([cold]), false, "a first load that rewrites the connection and journal requires a new review")
    const progress = () => {
      moving = { ...moving, observedAt: moving.observedAt + 1 }
      parent.childrenChanged(id, true)
      return parent.snapshot(id)!.revision
    }
    progress()
    const journalRows = new DatabaseSync(join(root, id + ".sqlite"))
    try {
      const meta = () => journalRows.prepare("SELECT value FROM metadata WHERE id=1").get()?.value
      const original = meta()
      const beforeNote = await choice()
      assert.ok(parent.recordNote(id, "Parent", "A body-only edit"))
      progress()
      assert.equal(meta(), original)
      assert.equal(await confirm([beforeNote]), false, "a new block breaks the chain even with identical metadata")

      const request = randomUUID()
      const beforeRequest = await choice()
      parent.submit(id, request, "Queued for later", [], undefined, undefined, undefined, actor, { pause: "stop" })
      assert.equal(await confirm([beforeRequest]), false, "queuing a message changes the parent")
      const queued = await choice()
      const messageMetadata = meta()
      const editing = confirm([queued])
      assert.equal(parent.rewordWaiting(id, request, "Queued for later", "Queued edit"), true)
      progress()
      assert.equal(meta(), messageMetadata)
      assert.equal(await editing, false, "editing that message during provider reads invalidates the choice")

      const current = await choice()
      const revision = progress()
      // Let the roster writer finish so it cannot repair the stale revision we inject.
      await parent.waitForReview(id)
      assert.equal(journalRows.prepare("SELECT revision FROM progress WHERE id=1").get()?.revision, revision)
      const write = journalRows.prepare("UPDATE progress SET revision=? WHERE id=1")
      write.run(revision - 1)
      assert.equal(await confirm([current]), false, "the writer still has to reach the exact current revision")
      journalRows.exec("DELETE FROM progress WHERE id=1")
      assert.equal(await confirm([current]), false, "no tolerance for a journal without current writer evidence")
      journalRows.prepare("INSERT INTO progress VALUES (1,?)").run(revision)
      assert.equal(await choice(), current)
      journalRows.exec("UPDATE metadata SET value=json_set(value,'$.revision',1) WHERE id=1")
      assert.equal(await confirm([current]), false, "even with roster normalization the exact journal metadata is signed")
    } finally { journalRows.close() }
    const start = progress()
    const listed = parent.summaries().find(row => row.session.id === id)!
    assert.equal(parent.reviewRevision({ ...listed, epoch: undefined }), undefined)
    assert.equal(parent.reviewRevision({ ...listed, revision: start - 1 }), undefined)
    const idle = await choice()
    assert.ok(progress() > start)
    assert.equal(await choice(), idle, "Fin progress alone keeps the parent's review valid")
    const changedScope = confirm([idle])
    state.device.createdAt = "2"
    progress()
    assert.equal(await changedScope, false)
    state.device.createdAt = "1"
    using files = new DisposableStack()
    const metadata = codexIndex(root)
    files.defer(() => metadata.db.close())
    const transport = await reviewTransport(sources)
    try {
      metadata.add(first.nativeId, first.path)
      const review = async () => {
        const sessions = await transport.read()
        assert.deepEqual(sessions.map(row => row.session), [tab.session])
        return sessions[0]!.choice
      }
      const save = (selected: string, client?: string) => transport.confirm([selected], client)
      const before = await review()
      progress()
      native.reverse()
      assert.ok(await review() === before, "the same desktop window remains stable across calls and catalog order")
      assert.equal(await save(before, randomUUID()), false, "the review belongs to one window")
      assert.equal(transport.mismatch(), "client")
      index.prepare("UPDATE threads SET revision=revision+1 WHERE id=?").run(placed.thread)
      assert.equal(await save(before), false, "a Thread revision alone invalidates a choice")
      assert.equal(transport.mismatch(), "threadRevision")
      const reviewed = await review()
      state.account.email = "another@example.com"
      assert.equal(await save(reviewed), false)
      assert.equal(transport.mismatch(), "account")
      state.account.email = "a@example.com"
      const refusal = async (category: string) => {
        assert.equal(await save(reviewed), false)
        assert.equal(transport.mismatch(), category)
        assert.equal(store.publication(owner()).sessions.has(tab.session), false)
      }
      duringRead = () => { index.prepare("INSERT INTO journal_accounts VALUES (?,?,?,?)").run(randomUUID(), attached.session, attached.thread, "other") }
      await refusal("candidate")
      index.prepare("DELETE FROM journal_accounts WHERE session=?").run(attached.session)
      duringRead = () => { hidden.add(threadArchiveKey({ kind: "file", path: first.path })) }
      await refusal("eligibility")
      hidden.clear()
      duringRead = () => { native[0]!.active = true }
      await refusal("eligibility")
      delete native[0]!.active
      const dirty = new DatabaseSync(join(root, id + ".sqlite"))
      try {
        const original = dirty.prepare("SELECT revision FROM progress WHERE id=1").get()!.revision
        duringCheck = () => { dirty.exec("UPDATE progress SET revision=revision+1 WHERE id=1") }
        await refusal("launch")
        dirty.prepare("UPDATE progress SET revision=? WHERE id=1").run(original)
      } finally { dirty.close() }
      duringCheck = undefined
      metadata.db.prepare("UPDATE threads SET archived=1 WHERE id=?").run(rollout)
      await refusal("provider")
      metadata.db.prepare("UPDATE threads SET archived=0 WHERE id=?").run(rollout)
      duringRead = () => { metadata.db.prepare("UPDATE threads SET updated_at_ms=2 WHERE id=?").run(rollout) }
      await refusal("shared")
      metadata.db.prepare("UPDATE threads SET updated_at_ms=1 WHERE id=?").run(rollout)
      duringCheck = () => { utimesSync(first.path, NOW / 1000, NOW / 1000) }
      await refusal("primary")
      duringCheck = () => { assert.ok(parent.recordNote(id, "Parent", "New content during the final check")) }
      await refusal("revision")
      duringCheck = undefined
      assert.ok(parent.snapshot(id))
      const selected = await review()
      duringRead = metadata.other
      duringCheck = metadata.other
      metadata.other()
      assert.ok(await review() === selected, "unrelated state database writes leave the selected rollout unchanged")
      let advanced = false
      duringRead = () => { metadata.other(); progress(); advanced = true }
      assert.equal(await save(selected), true)
      assert.ok(advanced, "Fin progress during confirmation cannot invalidate the selection")
    } finally {
      transport.close()
    }
    store.close()
    store = open(true)
    const allowed = store.publication(owner())
    assert.deepEqual(allowed.sessions, new Set([tab.session]))
    assert.deepEqual(allowed.threads, new Set([placed.thread]))
    assert.deepEqual(allowed.conversations, new Set([id]))
    assert.equal(allowed.natives.size, 2)
    const done: ChildState = { kind: "ended", outcome: "done" }
    const agent: NativeAgent = { nativeId: "mako-child:private", title: "Private Fin", work: "agent", background: true,
      state: entryState(done), bindingId: CHILDREN_BINDING, provider: "codex", observedAt: NOW,
      child: { thread: child, name: "private", origin: "started", state: done } }
    const view = publishedWork({ ...snapshot, nativeAgents: { agents: [agent], limited: false } }, allowed)
    assert.deepEqual(view.nativeAgents.agents, [])
    assert.deepEqual(view.control?.questions, [])
    assert.equal(snapshot.control.questions?.length, 1)
    const updates: string[] = []
    const publisher = new SessionPublisher({ rows: () => [], publication: () => store.publication(owner()), schedule: () => {} })
    publisher.direct({ watches: () => true, from: () => {}, live: (_id, text) => void updates.push(text), ephemeral: () => {} })
    try {
      const batch = { id, revision: 2, updates: [], control: snapshot.control, nativeAgents: { agents: [agent], limited: false } }
      publisher.own({ type: "live-batch", batch })
      assert.equal(updates.length, 1)
      assert.ok(!updates[0]!.includes("Private prompt") && !updates[0]!.includes("Private Fin"))
      state.account.id = "b"
      publisher.own({ type: "live-batch", batch: { ...batch, revision: 3 } })
      publisher.event("event", encodeRuntimeEvent({ type: "live-batch", batch }))
      assert.equal(updates.length, 1, "a direct watch cannot outlive the publication grant")
    } finally { publisher.close() }
    assert.equal(store.publication(owner()).sessions.size, 0)
    assert.deepEqual((await desk().read())!.sessions, [])
  } finally {
    await live?.stop()
    index.close()
    db.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("the last work in a legacy journal survives a later checkpoint or import", () => {
  const db = new DatabaseSync(":memory:")
  try {
    db.exec("CREATE TABLE log (seq INTEGER PRIMARY KEY, at INTEGER, origin TEXT, kind TEXT)")
    const append = db.prepare("INSERT INTO log (at,origin,kind) VALUES (?,?,?)")
    const old = NOW - SYNC_WINDOW_MS - 1
    append.run(old, "host", "request.completed")
    append.run(NOW, "host", "binding.changed")
    assert.deepEqual(journalActivity(db), { at: old, ready: false })
    append.run(NOW, "journal", "request.completed")
    assert.equal(journalActivity(db).at, old)
    db.exec("CREATE TABLE activity (id INTEGER PRIMARY KEY, at INTEGER, through INTEGER)")
    db.prepare("INSERT INTO activity VALUES (1,?,3)").run(old)
    append.run(NOW, "host", "action.sent")
    append.run(NOW + 1, "host", "control.changed")
    assert.equal(journalActivity(db).at, NOW)
  } finally {
    db.close()
  }
})

test("the upload inventory ranks the full roster by work and keeps the older copies behind the window", () => {
  const hour = 3_600_000
  const ago = (hours: number) => NOW - hours * hour
  const old = ago(400)
  const agents = Array.from({ length: 105 }, (_, index): NativeAgent => {
    const state: ChildState = index === 0 ? { kind: "working" } : { kind: "ended", outcome: "done" }
    return {
      nativeId: `mako-child:${index}`, title: `fin-${index}`, work: "agent", background: true, state: entryState(state),
      bindingId: CHILDREN_BINDING, provider: "claude", observedAt: old, startedAt: old,
      child: { thread: ThreadIdSchema.parse(uuid(201 + index)), name: `fin-${index}`, origin: "started", state, conversation: `fin-${index}` },
    }
  })
  const refs = agents.map((_, index) => nativeRow(index + 1, old))
  const paths = new ReportWindow(refs)
  const summaries = [96, 2, 3, 360, 192, 200].map((hours, i) => summary(`c-${i + 1}`, ago(hours), { nativeId: `session-${i + 1}` }))
  const sources = host(summaries, { threads: Object.fromEntries(summaries.map((s, i) => [s.session.id, 100 + i])), work: [work("c-3", "running")], archived: ["c-6"] })
  const moved = new Map([["fin-0", ago(1)], ["fin-1", ago(12)], ["fin-2", ago(200)], ["fin-104", ago(0.5)]])
  let unlisted: ReportedSession[] = []
  const rows = ownedSessions({ ...sources, roster: id => id === "c-1" ? agents : [], lastMoved: id => moved.get(id), unlisted: rest => { unlisted = rest } })
  const parent = rows.find(row => row.conversation === "c-1")!
  assert.equal(parent.fins?.length, LISTED_FINS)
  const natives = new Map(refs.map(ref => [`claude\n${ref.nativeId}`, ref.sessionId!]))
  for (const row of [...rows, ...unlisted]) natives.set(`codex\n${row.nativeId}`, row.session)
  natives.delete("claude\nnative-100")
  natives.set("codex\npathless", uuid(2000))
  const scope = uploadScope(rows, { onBattery: false, lowPower: false, percent: 100 }, (_, id) => "/" + id, NOW,
    new Map([[parent.thread, [...refs, ...refs]]]), paths.fins(new Set(), () => parent.thread),
    { natives, copies: "copies", originals: "originals", unlisted })
  assert.deepEqual(scope.sessions.map(({ nativeId, tier }) => [nativeId, tier]), [
    ["native-1", "now"], ["session-3", "now"], ["native-105", "day"], ["session-2", "day"], ["native-2", "day"], ["session-1", "week"],
  ])
  const inventory = scope.inventory!
  assert.deepEqual(inventory.keys.slice(6, 9), ["codex\nsession-5", "claude\nnative-3", "codex\nsession-4"])
  assert.equal(inventory.keys.at(-1), "codex\npathless")
  assert.equal(inventory.keys.length, natives.size)
  assert.equal(inventory.readings?.length, natives.size - 7)
  assert.ok(inventory.readings?.some(item => item.key === "claude\nnative-104"), "a quiet Fin outside the compact roster gets a reading path")
  assert.ok(!inventory.keys.includes("claude\nnative-100") && !inventory.keys.includes("codex\nsession-6"))
})

test("a recent result beyond the compact Fin roster keeps only its own copies eligible", () => {
  const old = NOW - SYNC_WINDOW_MS - 10_000
  const state: ChildState = { kind: "ended", outcome: "done" }
  const agents = Array.from({ length: 128 }, (_, index): NativeAgent => ({
    nativeId: `mako-child:${index}`, title: `fin-${index}`, work: "agent", background: true, state: entryState(state),
    bindingId: CHILDREN_BINDING, provider: "claude", observedAt: old, startedAt: old + index, settledAt: index === 127 ? NOW : old + index,
    child: { thread: ThreadIdSchema.parse(uuid(201 + index)), name: `fin-${index}`, origin: "started", state },
  }))
  const sources = { ...host([summary("c-1", old)]), roster: () => agents, fins: () => listedFins(agents) }
  const rows = ownedSessions(sources)
  assert.equal(rows.length, 1)
  const parent = ReportedSessionSchema.parse(rows[0])
  assert.equal(parent.fins?.length, LISTED_FINS)
  assert.equal(parent.activityAt, new Date(old).toISOString())
  assert.equal(parent.fins?.find(fin => fin.thread === uuid(328))?.startedAt, new Date(old + 127).toISOString())
  const refs = agents.map((_, index) => nativeRow(index + 1, old))
  const window = new ReportWindow(refs)
  const scope = (now: number) => uploadScope(rows, { onBattery: false, lowPower: false, percent: undefined }, () => undefined, now,
    new Map([[parent.thread, refs]]), window.fins(new Set(), () => parent.thread))
  assert.deepEqual(scope(NOW + SYNC_WINDOW_MS).sessions.map(item => item.nativeId), ["native-128"])
  assert.equal(scope(NOW + SYNC_WINDOW_MS + 1).sessions.length, 0)
  assert.deepEqual(ownedSessions({ ...sources, now: () => NOW + SYNC_WINDOW_MS + 1 }), [])
})

test("a hidden or differently attributed Fin cannot supply its parent's eligibility or a path", () => {
  const old = NOW - SYNC_WINDOW_MS - 100
  const state: ChildState = { kind: "idle" }
  const agents = Array.from({ length: 130 }, (_, index): NativeAgent => ({
    nativeId: `mako-child:${index}`, title: `fin-${index}`, work: "agent", background: true, state: entryState(state),
    bindingId: CHILDREN_BINDING, provider: "claude", observedAt: old, startedAt: old,
    child: { thread: ThreadIdSchema.parse(uuid(201 + index)), name: `fin-${index}`, origin: "started", state, conversation: `fin-${index}` },
  }))
  const sources = {
    ...host([summary("c-1", old)]), roster: () => agents,
    lastMoved: (id: string) => id.startsWith("fin-") ? NOW : old,
  }
  const rows = ownedSessions(sources)
  const refs = agents.map((_, index) => nativeRow(index + 1, old))
  const window = new ReportWindow(refs)
  const scope = uploadScope(rows, { onBattery: false, percent: 100, lowPower: false }, () => undefined, NOW,
    new Map([[uuid(100), refs]]), window.fins(new Set(), child => child === uuid(202) ? uuid(101) : uuid(100)))
  assert.equal(rows[0]?.fins?.length, LISTED_FINS)
  assert.equal(scope.sessions.length, 129, "eligibility includes the complete roster, except the child that moved")
  const allowed = { conversations: new Set(["c-1"]), sessions: new Set([uuid(1)]), threads: new Set([uuid(100), uuid(330)]), review: true, natives: new Map<string, string>() }
  assert.deepEqual(ownedSessions({ ...sources, publication: allowed })[0]?.fins?.map(fin => fin.thread), [uuid(330)])
  assert.deepEqual(ownedSessions({ ...sources, publication: allowed, hidden: () => new Set(["live:fin-129"]) }), [])
  const asked = ownedSessions({ ...host([summary("c-1", old), summary("c-2", old)]), asked: id => id === "c-1" ? { for: "question", line: "Ready?" } : undefined })
  assert.deepEqual(asked.map(row => [row.conversation, row.state]), [["c-1", "waiting"]])
})

test("a partial inventory withdraws known expired rows after reconnect, without claiming the rest", async () => {
  const sent: SessionsReport[] = []
  let now = NOW
  const served = { version: 28, live: () => true, ephemeral: () => true, sessions: (report: SessionsReport) => { sent.push(report); return true } }
  const publication = { review: true, sessions: new Set([uuid(1), uuid(2)]), threads: new Set([uuid(100)]), conversations: new Set(["c-1", "c-2"]), natives: new Map<string, string>() }
  const summaries = [summary("c-1", NOW), summary("c-2", NOW - SYNC_WINDOW_MS - 1)]
  const publisher = new SessionPublisher({
    now: () => now, publication: () => publication,
    rows: () => ownedSessions({ ...host(summaries), publication, now: () => now }),
  })
  publisher.report({ link: await newLink(), served })
  assert.equal(sent[0]?.listed.length, 2)
  publisher.report(undefined)
  now += SYNC_WINDOW_MS + 1
  const current = { link: await newLink(), served }
  publisher.report(current)
  assert.deepEqual(sent.at(-1)?.gone.map(row => row.session), [uuid(1), uuid(2)])
  assert.equal(sent.at(-1)?.owned, undefined)
  now = NOW
  publisher.report(current)
  assert.equal(sent.at(-1)?.listed.length, 2, "a backward clock step cannot stall the publisher")
  publisher.close()
})

test("under review, a row the account holds at work that this host no longer reports is withdrawn, once a link", async () => {
  // A Session left the publication (its ownership awaits review) while the account listed it working: no `owned` goes
  // and its `gone` was filtered, so every other device showed it working, with a Stop, for days.
  const sent: SessionsReport[] = []
  let now = NOW
  const served = { version: 28, live: () => true, ephemeral: () => true, sessions: (report: SessionsReport) => { sent.push(report); return true } }
  const publication = { review: true, sessions: new Set([uuid(1)]), threads: new Set([uuid(100)]), conversations: new Set(["c-1"]), natives: new Map<string, string>() }
  const device = randomUUID()
  const listed = (n: number, state: ReportedSession["state"], more: Partial<ListedSession> = {}): ListedSession =>
    ({ ...row(n, state), runsOn: { kind: "device", deviceId: device }, listedAt: new Date(NOW).toISOString(), ...more })
  const account = [
    listed(1, "working"),
    listed(2, "working", { generation: 3 }),
    listed(3, "waiting"),
    listed(4, "idle"),
    listed(5, "working", { move: { to: "cloud", step: "packing", since: new Date(NOW).toISOString() } }),
  ]
  let held: ListedSession[] | undefined
  const publisher = new SessionPublisher({
    now: () => now, publication: () => publication, held: () => held,
    rows: () => ownedSessions({ ...host([summary("c-1", NOW)], { work: [work("c-1", "running")] }), publication, now: () => now }),
  })
  const current = { link: await newLink(), served }
  publisher.report(current)
  assert.deepEqual(sent.at(-1)?.gone, [], "nothing is withdrawn before the account's list is known")
  held = account
  now += SWEEP_MS
  publisher.report(current)
  assert.deepEqual(sent.at(-1)?.listed, [], "the reported rows are unchanged")
  assert.deepEqual(sent.at(-1)?.gone, [{ session: uuid(2), generation: 3 }, { session: uuid(3), generation: 1 }],
    "the account's rows at work go, at the generation it holds; one reported, one at rest or one moving stays")
  assert.equal(sent.at(-1)?.owned, undefined, "review still sends no owned list")
  const count = sent.length
  now += SWEEP_MS
  publisher.report(current)
  assert.equal(sent.length, count, "withdrawn once on a link, not on every report until the account says so")
  publisher.report({ link: await newLink(), served })
  assert.deepEqual(sent.at(-1)?.gone.map(row => row.session), [uuid(2), uuid(3)], "a new link withdraws what the account still holds")
  publisher.close()
})

test("under review, a full list still goes, naming the account's rows for Sessions this host can't vouch for so they stand", async () => {
  // One journal without an owner, or any harness Session Mako only found, put the device under review, and under review
  // no full list went: the account kept every row this device had ever listed, whatever became of its Session.
  const sent: SessionsReport[] = []
  let now = NOW
  const served = { version: 28, live: () => true, ephemeral: () => true, sessions: (report: SessionsReport) => { sent.push(report); return true } }
  const publication = { review: true, sessions: new Set([uuid(1)]), threads: new Set([uuid(100)]), conversations: new Set(["c-1"]),
    natives: new Map<string, string>(), unvouched: new Set([uuid(3), uuid(4)]) }
  const device = randomUUID()
  const listed = (n: number, state: ReportedSession["state"], more: Partial<ListedSession> = {}): ListedSession =>
    ({ ...row(n, state), runsOn: { kind: "device", deviceId: device }, listedAt: new Date(NOW).toISOString(), ...more })
  let held: ListedSession[] | undefined
  const publisher = new SessionPublisher({
    now: () => now, publication: () => publication, held: () => held,
    rows: () => ownedSessions({ ...host([summary("c-1", NOW)], { work: [work("c-1", "running")] }), publication, now: () => now }),
  })
  const current = { link: await newLink(), served }
  publisher.report(current)
  assert.equal(sent.at(-1)?.owned, undefined, "no full list goes before the account's list is known")
  assert.deepEqual(sent.at(-1)?.listed.map(each => each.session), [uuid(1)])
  held = [listed(1, "working"), listed(3, "waiting"), listed(4, "idle", { generation: 2 }), listed(6, "idle")]
  now += SWEEP_MS
  publisher.report(current)
  assert.deepEqual(sent.at(-1)?.owned, [{ session: uuid(1), generation: 1 }, { session: uuid(4), generation: 2 }],
    "the full list goes once it can, naming the reported row and the unvouched row at rest; the row no Session here has isn't named")
  assert.deepEqual(sent.at(-1)?.listed, [], "without the rows again")
  assert.deepEqual(sent.at(-1)?.gone, [{ session: uuid(3), generation: 1 }], "an unvouched row at work that nothing reports is withdrawn")
  const count = sent.length
  now += SWEEP_MS
  publisher.report(current)
  assert.equal(sent.length, count, "the full list goes once a link")
  now += SWEEP_MS
  publisher.report({ link: await newLink(), served })
  assert.equal(sent.length, count + 1)
  assert.deepEqual(sent.at(-1)?.owned, [{ session: uuid(1), generation: 1 }, { session: uuid(4), generation: 2 }], "a new link sends it whole")
  assert.deepEqual(sent.at(-1)?.listed.map(each => each.session), [uuid(1)])
  publisher.close()
})

test("a new enrollment replaces the archive scope even with unchanged folders and upload destinations", async () => {
  const rows: ReportedSession[] = []
  const natives = new Map([["codex\nnative", "thread"]])
  const scopes: SyncScope[] = []
  let enrollment = "first"
  const link = { id: "fixture", base: "https://example.com", authorization: randomUUID() }
  const uploads = new SessionUploads({
    rows: () => rows, path: () => undefined, scopeVersion: () => "same", enrollment: () => enrollment, natives: () => natives,
    links: async () => ({ state: "on", copies: link, originals: link }),
    power: async () => ({ onBattery: false, lowPower: false, percent: 100 }),
    scope: async scope => { scopes.push(scope) }, copies: async () => {}, originals: async () => {},
    status: async () => null, backfill: async () => undefined, now: () => NOW,
  })
  await uploads.tick()
  await uploads.tick()
  enrollment = "second"
  await uploads.tick()
  assert.deepEqual(scopes.map(scope => scope.inventory?.enrollment), ["first", "second"])
})

test("an unchanged power object cannot keep a cached upload scope past a tier change", async () => {
  const power = { onBattery: false, percent: 100, lowPower: false }
  const rows = [{ ...row(1), nativeId: "native" }]
  const scopes: SyncScope[] = []
  let now = NOW
  const link = { id: "fixture", base: "https://example.com", authorization: randomUUID() }
  const uploads = new SessionUploads({
    rows: () => rows, path: () => "/fixture", scopeVersion: () => "1",
    links: async () => ({ state: "on", copies: link, originals: link }), power: async () => power,
    scope: async scope => { scopes.push(scope) }, copies: async () => {}, originals: async () => {},
    status: async () => null, backfill: async () => undefined, now: () => now,
  })
  for (const at of [0, 86_400_000, 86_400_001, SYNC_WINDOW_MS, SYNC_WINDOW_MS + 1, 0]) {
    now = NOW + at
    await uploads.tick()
  }
  assert.deepEqual(scopes.map(scope => scope.sessions.map(session => session.tier)), [["day"], ["week"], [], ["day"]])
  assert.ok(scopes.every(scope => scope.history === "on"))
})

test("a busy row losing its priority at the cap makes room for the newest previously excluded Session", async () => {
  let busy = true
  const sessions = Array.from({ length: LISTED_PER_OWNER + 1 }, (_, i) => summary(`c-${i + 1}`, NOW - i))
  const last = sessions.at(-1)!
  const threads = Object.fromEntries(sessions.map((item, i) => [item.session.id, i + 1]))
  const sources = (items: LiveSummary[]) => host(items, { threads, work: busy ? [work(last.session.id, "running")] : [] })
  const publisher = new SessionPublisher({
    rows: () => ownedSessions(sources(sessions)), now: () => NOW,
    rowsOf: () => ({ rows: ownedSessions(sources([last])), threads: new Set([uuid(sessions.length)]) }),
  })
  const sent: SessionsReport[] = []
  const current = { link: await newLink(), served: { version: 28, sessions: (report: SessionsReport) => { sent.push(report); return true }, live: () => true, ephemeral: () => false } }
  publisher.report(current)
  assert.equal(publisher.listed()?.[0]?.conversation, last.session.id)
  busy = false
  publisher.conversationMoved(last.session.id)
  publisher.report(current)
  assert.deepEqual(sent.at(-1)?.gone.map(row => row.session), [uuid(sessions.length)])
  assert.deepEqual(sent.at(-1)?.listed.map(row => row.session), [uuid(LISTED_PER_OWNER)])
  publisher.close()
})

test("an edit to one Thread does not strand another Thread's expiry or its quiet sibling", async () => {
  const edge = NOW - SYNC_WINDOW_MS
  let now = NOW
  const sessions = [summary("c-1", edge), summary("c-2", edge - 1), summary("c-3", NOW)]
  const options = { threads: { "c-3": 103 } }
  const sources = (items: LiveSummary[]) => ({ ...host(items, options), now: () => now })
  const publisher = new SessionPublisher({
    now: () => now, rows: () => ownedSessions(sources(sessions)),
    rowsOf: () => ({ rows: ownedSessions(sources(sessions.slice(2))), threads: new Set([uuid(103)]) }),
  })
  const sent: SessionsReport[] = []
  const current = { link: await newLink(), served: { version: 28, sessions: (report: SessionsReport) => { sent.push(report); return true }, live: () => true, ephemeral: () => false } }
  publisher.report(current)
  assert.equal(publisher.listed()?.length, 3)
  now++
  publisher.conversationMoved("c-3")
  publisher.report(current)
  assert.deepEqual(sent.at(-1)?.gone.map(row => row.session), [uuid(1), uuid(2)])
  publisher.close()
})

test("the next sweep publishes the last sub-minute activity and an older correction goes at once", async () => {
  const sent: SessionsReport[] = []
  let now = NOW
  let activity = NOW
  const publisher = new SessionPublisher({
    now: () => now,
    rows: () => [{ ...row(1), activityAt: new Date(activity).toISOString() }],
  })
  const current = { link: await newLink(), served: { version: 28, sessions: (report: SessionsReport) => { sent.push(report); return true }, live: () => true, ephemeral: () => false } }
  publisher.report(current)
  now += 1_000
  activity = now
  publisher.conversationMoved("c-1")
  publisher.report(current)
  assert.equal(sent.length, 1)
  now += SWEEP_MS
  publisher.report(current)
  assert.equal(sent.at(-1)?.listed[0]?.activityAt, new Date(activity).toISOString())
  activity = NOW - 1
  publisher.conversationMoved("c-1")
  publisher.report(current)
  assert.equal(sent.at(-1)?.listed[0]?.activityAt, new Date(activity).toISOString())
  publisher.close()
})

test("local queue evidence cannot invalidate the parent on the strict listing wire", () => {
  const old = NOW - SYNC_WINDOW_MS - 1
  const state: ChildState = { kind: "queued", reason: "place-full", ahead: 2, evidence: "local detail" }
  const agent: NativeAgent = {
    nativeId: "queued", title: "queued", work: "agent", background: true, state: entryState(state), bindingId: CHILDREN_BINDING,
    provider: "fixture", observedAt: old, startedAt: old,
    child: { thread: ThreadIdSchema.parse(uuid(201)), name: "queued", origin: "started", state },
  }
  const rows = ownedSessions({ ...host([summary("c-1", old)]), roster: () => [agent] })
  assert.equal(rows.length, 1)
  assert.deepEqual(ReportedSessionSchema.parse(rows[0]).fins?.[0]?.state, { kind: "queued", reason: "place-full", ahead: 2 })
  assert.equal(state.evidence, "local detail")
})

test("a native clock change only revives a listable standalone record, never a capture of an old journal", () => {
  const old = NOW - SYNC_WINDOW_MS - 1
  const journal = summary("c-1", old, { harness: "claude", nativeId: "native-1" })
  const ref = nativeRow(1, NOW, { threadId: uuid(100) })
  const secondary = nativeRow(2, NOW)
  const read = (at: number) => ownedSessions({
    ...host([journal], { native: [ref, secondary, nativeRow(3, NOW, { copyOnly: true }), nativeRow(4, at)] }),
    hidden: () => new Set([threadArchiveKey({ kind: "file", path: secondary.path })]),
  })
  assert.deepEqual(read(old), [])
  assert.deepEqual(read(NOW).map(row => row.nativeId), ["native-4"])
  const window = ReportWindow.read({ recent: (_, paths) => {
    paths?.set("claude\nnative-1", ref.path)
    return [nativeRow(3, old, { copyOnly: true })]
  } }, new Date(NOW - SYNC_WINDOW_MS).toISOString())
  assert.equal(window.path("claude", "native-1"), ref.path)
  assert.equal(window.path("claude", "native-3"), undefined)
  assert.equal(window.hasPath(ref.path), false)
})

test("a split move-fork proves the exact answer only after its original local launch is linked", async () => {
  const root = mkdtempSync(join(tmpdir(), "review-fork-"))
  const path = join(root, "threads.sqlite")
  const directory = join(root, ".codex", "sessions")
  mkdirSync(directory, { recursive: true })
  const open = (oneConversation: boolean) => new ThreadStore(path, { oneConversation, now: () => NOW })
  let store = open(false)
  const index = new DatabaseSync(path)
  const actor = store.person()
  const state: Extract<CloudAccountState, { status: "signed-in" }> = {
    status: "signed-in", connection: "connected", kept: "memory",
    account: { id: "a", name: "Example", email: "a@example.com", image: null, entitlements: [] },
    device: { id: uuid(1), kind: "desktop", platform: "test", name: "Example", enrolledBy: "browser", appVersion: null, createdAt: "1", lastSeenAt: "1" },
  }
  const owner = () => JSON.stringify(["https://example.com", state.account.id])
  const sourceId = randomUUID()
  const id = randomUUID()
  const record = (binding: string) => {
    const nativeId = randomUUID()
    const path = join(directory, nativeId + ".jsonl")
    writeFileSync(path, JSON.stringify({ type: "session_meta", payload: { id: nativeId, cwd: directory } }) + "\n")
    return { id: binding, provider: "codex", nativeId, path, includesBase: true, coveredBlocks: 0 }
  }
  const original = record(sourceId)
  const first = record(randomUUID())
  const last = record(randomUUID())
  const source = store.registerJournal({ conversationId: sourceId, createdAt: NOW, bindings: [original], harness: original.provider }, actor)
  const facts = { conversationId: id, createdAt: NOW, bindings: [first, last], harness: first.provider,
    ancestry: { parentId: sourceId, placement: "parent-thread" as const, move: true as const } }
  store.registerJournal(facts, actor)
  store.close()
  store = open(true)
  const fork = store.journalPlacement(id)!
  assert.equal(fork.thread, splitThreadId(source.thread, fork.session))
  const fin = store.registerJournal({ conversationId: randomUUID(), createdAt: NOW, bindings: [], harness: first.provider }, actor)
  store.keepEdge({ child: fin.thread, parent: fork.thread, parentSession: fork.session, name: "child", origin: "started",
    role: "worker", asked: { brief: { objective: "Test" } }, op: "start:child", startedBy: { kind: "agent", session: fork.session }, createdAt: NOW })
  const native = [original, first, last].map(({ provider: harness, nativeId, path }, i) => {
    const placed = i ? fork : source
    const ref = { harness, path, nativeId, threadId: placed.thread, sessionId: placed.session }
    assert.deepEqual(store.place(ref, actor), placed)
    return ref
  })
  const start = auditSnapshot(1, original.provider)
  start.session = summary(sourceId, NOW, { nativeId: original.nativeId }).session
  start.createdAt = NOW
  start.threadPath = original.path
  start.requests[0]!.status = "completed"
  start.control = { activeBindingId: sourceId, bindings: [original], transfers: [], merges: [] }
  const point = { kind: "run" as const, requestId: start.requests[0]!.id }
  const inherited = forkHistory(start, point)
  const before = auditSnapshot(0, first.provider)
  before.createdAt = NOW
  before.session = summary(id, NOW).session
  before.base = { ref: { harness: first.provider, nativeId: sourceId, path: sourceId }, entries: inherited, start: 0, total: inherited.length, hasEarlier: false }
  before.control = { activeBindingId: id, bindings: [], transfers: [], merges: [],
    ancestry: { ...facts.ancestry, kind: "fork", provider: first.provider, sourceRevision: start.revision, point: JSON.stringify(point) } }
  const after = auditSnapshot(1, first.provider)
  after.session = summary(id, NOW, { nativeId: last.nativeId }).session
  after.createdAt = NOW
  after.revision = 10
  after.threadPath = last.path
  after.requests[0]!.status = "completed"
  after.baseSource = { path: first.path, harness: first.provider, nativeId: first.nativeId }
  const entries = [...inherited, ...after.blocks]
  after.base = { ...before.base, ref: after.baseSource, entries, total: entries.length }
  after.baseCoveredBlocks = after.blocks.length
  after.control = { ...before.control, activeBindingId: last.id, bindings: [first, last],
    questions: [{ id: randomUUID(), bindingId: last.id, retired: true, native: { sessionId: last.nativeId, turnId: "turn", itemId: "item",
      questions: [{ id: "one", header: "Choice", question: "Fixture", isSecret: false, allowOther: true, options: [] }] } }],
    transfers: [first, first, last, first, last, last, last].map((target, i) => ({
      createdAt: NOW, input: { id: randomUUID(), provider: target.provider, text: "", attachments: [] },
      state: { kind: "accepted", carried: "transcript", bindingId: target.id,
        manifest: { file: "fixture", digest: "fixture", fromBlock: 0, toBlock: 0, includesBase: true, losses: [], sourceRevision: i } },
    })),
  }
  const parentJournal = new LiveJournal(root, sourceId)
  const forkJournal = new LiveJournal(root, id)
  parentJournal.commit(start)
  forkJournal.commit(before)
  forkJournal.commit(after, before)
  const lines = [parentJournal.summary()!, forkJournal.summary()!]
  parentJournal.close()
  forkJournal.close()
  const parentDB = new DatabaseSync(join(root, sourceId + ".sqlite"))
  const forkDB = new DatabaseSync(join(root, id + ".sqlite"))
  const hidden = new Set<string>()
  let duringCheck: (() => void) | undefined
  using cleanup = new DisposableStack()
  cleanup.defer(() => rmSync(root, { recursive: true, force: true }))
  cleanup.defer(() => store.close())
  cleanup.defer(() => index.close())
  cleanup.defer(() => parentDB.close())
  cleanup.defer(() => forkDB.close())
  const desk = await reviewTransport({
    store: () => store, owner, enrollment: () => "here", journalRoot: root, place: homePlace(root),
    account: () => ({ cloud: "example.com", state }), waitForReview: () => undefined, summaries: () => lines, native: () => native,
    moving: () => false, hidden: () => hidden, changed: () => {}, reviewRevision: line => {
      duringCheck?.()
      duringCheck = undefined
      return line.revision
    },
  })
  cleanup.defer(() => desk.close())
  const only = async (session: string) => {
    const rows = await desk.read()
    assert.deepEqual(rows.map(row => row.session), [session])
    return rows[0]!.choice
  }
  hidden.add("live:" + sourceId)
  assert.deepEqual(await desk.read(), [])
  hidden.clear()
  const stale = await only(source.session)
  index.prepare("UPDATE executions SET generation=2 WHERE session_id=?").run(source.session)
  assert.equal(await desk.confirm([stale]), false, "a moved original cannot be assigned")
  index.prepare("UPDATE executions SET generation=1 WHERE session_id=?").run(source.session)
  index.prepare("UPDATE thread_splits SET from_thread=? WHERE thread_id=?").run(fin.thread, fork.thread)
  assert.deepEqual(await desk.read(), [], "a forged split cannot unlock the source")
  index.prepare("UPDATE thread_splits SET from_thread=? WHERE thread_id=?").run(source.thread, fork.thread)
  const initial = await only(source.session)
  assert.equal(await desk.confirm([initial]), true)
  assert.deepEqual(store.publication(owner()).sessions, new Set([source.session]))
  store.close()
  store = open(true)
  const selected = await only(fork.session)
  index.prepare("UPDATE journals SET created_at=created_at-1 WHERE session_id=?").run(source.session)
  assert.deepEqual(await desk.read(), [], "the exact original launch must still agree with its journal")
  index.prepare("UPDATE journals SET created_at=created_at+1 WHERE session_id=?").run(source.session)
  state.account.id = "b"
  assert.deepEqual(await desk.read(), [])
  state.account.id = "a"
  const ref = native.shift()!
  assert.deepEqual(await desk.read(), [])
  native.unshift(ref)
  hidden.add("live:" + sourceId)
  assert.deepEqual(await desk.read(), [], "a now archived original still blocks the fork")
  hidden.clear()
  index.prepare("UPDATE journal_accounts SET owner='other' WHERE session=?").run(source.session)
  assert.deepEqual(await desk.read(), [], "a foreign receipt cannot authorize this fork")
  index.prepare("UPDATE journal_accounts SET owner=? WHERE session=?").run(owner(), source.session)
  forkDB.exec("UPDATE log SET origin='journal' WHERE seq=2")
  assert.deepEqual(await desk.read(), [], "the original host must attest to the exact fork")
  forkDB.exec("UPDATE log SET origin='host' WHERE seq=2")
  const change = async (db: DatabaseSync, sql: string) => {
    db.exec(sql)
    assert.deepEqual(await desk.read(), [], sql)
  }
  const metadata = String(forkDB.prepare("SELECT value FROM metadata").get()?.value)
  for (const expression of [
    "json_set(value,'$.control.ancestry.sourceRevision',99)",
    "json_set(value,'$.control.ancestry.parentId','" + randomUUID() + "')",
    "json_set(value,'$.control.ancestry.point','{}')",
    "json_set(value,'$.control.questions[0].retired',json('false'))",
    "json_set(value,'$.control.questions[0].native.questions[0].isSecret',json('true'))",
    "json_set(value,'$.control.transfers[0].state.manifest.includesBase',json('false'))",
    "json_set(value,'$.control.transfers[2].state.carried','native')",
    "json_set(value,'$.control.transfers[0].state.bindingId','" + randomUUID() + "')",
  ]) {
    await change(forkDB, "UPDATE metadata SET value=" + expression)
    forkDB.prepare("UPDATE metadata SET value=?").run(metadata)
  }
  await change(forkDB, "UPDATE metadata SET value=json_set(value,'$.baseLiveStart',999)")
  forkDB.prepare("UPDATE metadata SET value=?").run(metadata)
  const firstEntry = String(forkDB.prepare("SELECT value FROM base_entries WHERE id=0").get()?.value)
  await change(forkDB, "UPDATE base_entries SET value=json_set(value,'$.text','changed') WHERE id=0")
  forkDB.prepare("UPDATE base_entries SET value=? WHERE id=0").run(firstEntry)
  assert.equal(await desk.confirm([selected]), false, "replacing the base invalidates a previous review")
  const changed = await only(fork.session)
  const foreign = randomUUID()
  index.prepare("INSERT INTO native_claims VALUES (?,?,?,?)").run(foreign, original.provider, original.nativeId, source.session)
  assert.equal(await desk.confirm([changed]), false)
  index.prepare("DELETE FROM native_claims WHERE device_id=?").run(foreign)
  const altered = await only(fork.session)
  const block = String(parentDB.prepare("SELECT value FROM blocks WHERE id=0").get()?.value)
  duringCheck = () => parentDB.exec("UPDATE blocks SET value=json_set(value,'$.text','other') WHERE id=0")
  assert.equal(await desk.confirm([altered]), false, "a source edit after the history check is still refused")
  assert.deepEqual(await desk.read(), [])
  parentDB.prepare("UPDATE blocks SET value=? WHERE id=0").run(block)
  const final = await only(fork.session)
  store.registerJournal({ conversationId: randomUUID(), createdAt: NOW, bindings: [], harness: "codex" }, actor)
  assert.equal(await desk.confirm([final]), true)
  store.close()
  store = open(true)
  assert.deepEqual(store.publication(owner()).sessions, new Set([source.session, fork.session]))
  assert.equal(store.publication(owner()).threads.has(fin.thread), false)
})
