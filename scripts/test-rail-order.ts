import assert from "node:assert/strict"
import { test } from "node:test"
import type { ListedSession, ReportedSession } from "@mako/protocol/thread-listing"
import { listedSummary } from "@mako/host/contracts/listed-conversations"
import { copySnapshot } from "@mako/host/contracts/copy-history"
import { DONE_FOLDS_AFTER_MS } from "@mako/host/contracts/thread-marks"
import { threadArchiveKey } from "@mako/host/contracts/thread-lifecycle"
import type { LiveSnapshot, LiveSummary } from "@mako/host/contracts/live-conversations"
import { nativeConversation, ownedSessions, withThreadNames, type NativeRow, type ReportSources } from "@mako/host/conversations/session-report"
import { titleFrom } from "@mako/sessions"
import { titleFromPrompt } from "../src/state/acp-start"
import { listedSummaries } from "../src/web-client/desk-listing"
import { canonicalThreadRefs, readsThreadRefs, selectAcpPresence, selectSessionOwners } from "../src/state/acp-presence"
import { acpStore, agentAccess, liveAcpConversations, railAcpStore } from "../src/state/acp-state"
import { applyLiveBatch, applyLiveSnapshot, hydrateLiveSummaries, listLive, unlistLive } from "../src/state/live-recovery"
import { personNow } from "../src/state/screen-origin"
import { drawnFolderRanks, folderClosed, folderPress, groupThreadFolders, heldFolderRanks, keptFolderRanks, orderThreadFolders, savedFolderRanks, settledFolderRanks, threadFolderKey, unsentFolder, workedFolderRanks } from "../src/lib/thread-folders"
import { railRanksStore, releaseRevealedFolder, revealFolder } from "../src/state/rail-ranks"
import type { ThreadRef } from "../src/lib/types"

/**
 * The project order is the same on every device: a Mac's window and the web, given the same account list, put the
 * projects in the same order, by when the person last sent a message there from whichever device, never by what the
 * agents did since or what loaded first.
 */

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const STUDIO = uuid(900)
const LAPTOP = uuid(901)
const T = Date.parse("2026-10-30T09:00:00.000Z")
const minute = (n: number) => T + n * 60_000
const NOW = minute(100)

const summary = (id: string, cwd: string, createdAt: number, fields: Partial<LiveSummary> = {}): LiveSummary => ({
  session: { id, harness: "codex", cwd, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] },
  revision: 1,
  createdAt,
  ...fields,
})

/** A host's report of what it owns: its conversations, each in Session `sessions[id]` of Thread `threads[id]`, and its harnesses' sessions. */
function report(summaries: LiveSummary[], native: NativeRow[], placed: Record<string, { session: number; thread: number }>, moved: Record<string, number> = {}, marks?: ReportSources["marks"]): ReportedSession[] {
  const sources: ReportSources = {
    marks,
    summaries: () => summaries,
    native: () => native,
    activity: () => undefined,
    work: () => [],
    waitingOn: () => undefined,
    hidden: () => new Set(),
    lastMoved: (id) => moved[id],
    // SAFETY: test IDs in the Thread store's shapes, which brand plain UUIDs.
    placement: (id) => ({ thread: uuid(placed[id]!.thread), session: uuid(placed[id]!.session) }) as never,
    executions: () => new Map(),
    titles: (threads) => new Map(threads.map((thread) => [thread, { title: "", titleSource: "auto" }] as const)),
    now: () => NOW,
  }
  return ownedSessions(sources)
}

// This Mac (Studio): a Codex conversation in api, whose last message came from the phone a while ago; a conversation
// in web started later, which its agent has kept busy since without a word from the person; and a Claude session a
// terminal runs in docs, started early and writing ever since.
const apiFile = "/Users/ana/.codex/sessions/2026/10/30/rollout-api.jsonl"
const docsFile = "/Users/ana/.claude/projects/-Users-ana-docs/terminal-docs.jsonl"
const catalog: ThreadRef[] = [
  { harness: "codex", nativeId: "codex-api", path: apiFile, cwd: "/Users/ana/api", workspace: "/Users/ana/api", title: "Retry the webhooks", startedAt: new Date(minute(0)).toISOString(), updatedAt: new Date(minute(55)).toISOString(), threadId: uuid(101), sessionId: uuid(1) },
  { harness: "claude", nativeId: "terminal-docs", path: docsFile, cwd: "/Users/ana/docs", workspace: "/Users/ana/docs", title: "Rewrite the guide", startedAt: new Date(minute(20)).toISOString(), updatedAt: new Date(minute(95)).toISOString(), threadId: uuid(103), sessionId: uuid(3) },
]
const studioOwn = [
  summary("c-1", "/Users/ana/api", minute(0), { promptedAt: minute(50), threadPath: apiFile, nativeIds: [{ provider: "codex", nativeId: "codex-api" }] }),
  summary("c-2", "/Users/ana/web", minute(40)),
]
studioOwn[0]!.session.nativeId = "codex-api"
const studioRows = report(studioOwn, catalog, { "c-1": { session: 1, thread: 101 }, "c-2": { session: 2, thread: 102 } }, { "c-1": minute(55), "c-2": minute(90) })

// Another Mac (Laptop): a Session in web the person sent a message to most recently of all.
const laptopRows = report([summary("c-5", "/Users/ana/web", minute(10), { promptedAt: minute(70) })], [], { "c-5": { session: 5, thread: 105 } }, { "c-5": minute(72) })

// A cloud Thread's machine: a Session in infra, its machine's own report, by the same rule.
const cloudRows = report([summary("c-4", "/Users/ana/infra", minute(5), { promptedAt: minute(60) })], [], { "c-4": { session: 4, thread: 104 } }, { "c-4": minute(61) })

const listedAt = new Date(NOW).toISOString()
const account: ListedSession[] = [
  ...studioRows.map((row): ListedSession => ({ ...row, runsOn: { kind: "device", deviceId: STUDIO }, listedAt })),
  ...laptopRows.map((row): ListedSession => ({ ...row, runsOn: { kind: "device", deviceId: LAPTOP }, listedAt })),
  ...cloudRows.map((row): ListedSession => ({ ...row, runsOn: { kind: "cloud", threadId: "t-0123456789abcdef" }, listedAt })),
]
const devices = new Map([
  [STUDIO, { id: STUDIO, kind: "desktop", name: "Studio", platform: "macOS" }],
  [LAPTOP, { id: LAPTOP, kind: "desktop", name: "Laptop", platform: "macOS" }],
])

/** The rail's projects, in its order, from this window's catalog and conversations, as `AgentThreads` puts them. */
function railProjects(refs: ThreadRef[]): string[] {
  const state = acpStore.get()
  const owners = selectSessionOwners(state)
  const all = canonicalThreadRefs(refs, owners, [])
  const bound = readsThreadRefs(all)
  const live = selectAcpPresence(state).filter((presence) => !bound(presence))
  const folders = groupThreadFolders({ refs: all, live, pinnedThreads: [], pinnedFolders: [], sortBy: "recent" })
  return orderThreadFolders(folders, workedFolderRanks({ refs: all, live, owners }), "recent").flatMap((folder) => (folder.cwd ? [folder.cwd] : []))
}

function macWindow(otherRowsFirst = false): string[] {
  acpStore.set({ activeKey: null, conversations: {} })
  // The host lists other devices' Sessions by the same mapping the web uses (`CloudConversations`).
  const others = account.filter((row) => row.runsOn.kind !== "device" || row.runsOn.deviceId !== STUDIO)
    .map((row) => listedSummary(row, row.runsOn.kind === "cloud" ? "Cloud" : "Laptop", undefined))
  hydrateLiveSummaries(otherRowsFirst ? [...others, ...studioOwn] : [...studioOwn, ...others], { restore: personNow() })
  return railProjects(catalog)
}

function web(): string[] {
  acpStore.set({ activeKey: null, conversations: {} })
  listLive(listedSummaries({ rows: account, devices, quiet: new Map(), waiting: new Map() }))
  return railProjects([])
}

test("a Mac's window and the web put the account's projects in the same order, by the person's last message from any device", () => {
  const studio = new Map(studioRows.map((row) => [row.conversation, row]))
  assert.equal(studioRows.length, 3, "one row per Session: the api conversation's, not its catalog row's too")
  assert.equal(studio.get("c-1")?.promptedAt, new Date(minute(50)).toISOString(), "the owner says when the person last wrote, the phone's message included")
  assert.equal(studio.get("c-2")?.promptedAt, undefined)
  assert.equal(studio.get(nativeConversation(uuid(3)))?.createdAt, new Date(minute(20)).toISOString(), "a terminal session starts when its catalog row says")
  const expected = ["/Users/ana/web", "/Users/ana/infra", "/Users/ana/api", "/Users/ana/docs"]
  const desk = web()
  assert.deepEqual(desk, expected, "web: the Laptop's message, the cloud's, the phone's, then the terminal's start; the agents' work since moves none")
  assert.deepEqual(macWindow(), desk, "the Mac's window, from its catalog and its own conversations, says the same")
  assert.deepEqual(macWindow(true), desk, "whatever the window heard first")
  const byActivity = [...account].sort((left, right) => right.activityAt.localeCompare(left.activityAt)).map((row) => row.folder)
  assert.notDeepEqual([...new Set(byActivity)], expected, "and that isn't the order the agents' activity would give")
})

test("a folder never ranks below where it last settled, whatever lands first", () => {
  const settled = { "/a": "2026-11-10T00:00:00.000Z", "/b": "2026-11-12T00:00:00.000Z", "/c": "2026-11-11T00:00:00.000Z" }
  // A boot that has only this Mac's conversations knows older times for /b and /c than the account did.
  const early = { "/a": "2026-11-10T00:00:00.000Z", "/b": "2026-11-01T00:00:00.000Z" }
  assert.deepEqual(settledFolderRanks(early, settled), settled, "what landed so far ranks at the kept times")
  // New work moves a folder; nothing moves one back.
  const fresh = { ...early, "/a": "2026-11-17T00:00:00.000Z" }
  assert.equal(settledFolderRanks(fresh, settled)["/a"], "2026-11-17T00:00:00.000Z")
  assert.equal(settledFolderRanks(early, {}), early, "nothing kept: what landed, the same object")
})

test("the kept ranks only grow, and keep the newest folders", () => {
  const held = { "/a": "2026-11-10T00:00:00.000Z", "/b": "2026-11-12T00:00:00.000Z" }
  assert.equal(keptFolderRanks(held, { "/a": "2026-11-01T00:00:00.000Z" }, 10), held, "an older time changes nothing")
  const next = keptFolderRanks(held, { "/a": "2026-11-13T00:00:00.000Z", "/c": "2026-11-11T00:00:00.000Z" }, 2)
  assert.deepEqual(next, { "/a": "2026-11-13T00:00:00.000Z", "/b": "2026-11-12T00:00:00.000Z" }, "past the limit the oldest goes")
})

test("what a window saves follows the work down as well as up, and keeps what hasn't landed", () => {
  const saved = { "/a": "2026-11-10T00:00:00.000Z", "/b": "2026-11-12T00:00:00.000Z", "/laptop": "2026-11-16T00:00:00.000Z" }
  assert.equal(savedFolderRanks(saved, { "/a": "2026-11-10T00:00:00.000Z" }, 10), saved, "nothing changed: the same object")
  // /b's newest Thread was archived: its folder is saved at its next newest. /laptop's rows haven't been listed yet.
  const next = savedFolderRanks(saved, { "/a": "2026-11-17T00:00:00.000Z", "/b": "2026-11-02T00:00:00.000Z" }, 10)
  assert.deepEqual(next, { "/a": "2026-11-17T00:00:00.000Z", "/b": "2026-11-02T00:00:00.000Z", "/laptop": "2026-11-16T00:00:00.000Z" })
  // So the next window starts /b lower, while this one's kept ranks never lowered it.
  const order = (ranks: Record<string, string>) => Object.keys(ranks).sort((left, right) => ranks[right]!.localeCompare(ranks[left]!))
  assert.deepEqual(order(settledFolderRanks({ "/a": "2026-11-17T00:00:00.000Z", "/b": "2026-11-02T00:00:00.000Z" }, next)), ["/a", "/laptop", "/b"])
  assert.deepEqual(Object.keys(savedFolderRanks(saved, { "/c": "2026-11-18T00:00:00.000Z" }, 2)), ["/c", "/laptop"], "past the limit the oldest goes")
})

test("a folder added while the pointer holds the rail takes its own place", () => {
  const held = { "/a": "2026-11-10T00:00:00.000Z" }
  const ranks = { "/a": "2026-11-17T00:00:00.000Z", "/new": "2026-11-17T00:00:00.000Z" }
  assert.deepEqual(heldFolderRanks(held, ranks), { "/a": "2026-11-10T00:00:00.000Z", "/new": "2026-11-17T00:00:00.000Z" })
})

test("a Thread just started lands where the person looks, and moves nothing for good until it's sent", () => {
  // `revealFolder`: the folder is ranked as worked on when the Thread was started, and open for this view.
  const folder = "/Users/you/code/ledger"
  revealFolder(folder, "tab-1", Date.parse("2026-11-20T00:00:00.000Z"))
  const reveal = railRanksStore.get().reveal
  assert.deepEqual(reveal, { key: threadFolderKey({ cwd: folder }), tab: "tab-1", at: Date.parse("2026-11-20T00:00:00.000Z"), open: true })
  const screen = { tab: "tab-1", viewingThread: false, liveOpen: false, unsent: true }
  assert.equal(unsentFolder(reveal, screen), reveal!.key, "its unsent Thread is on screen")
  assert.equal(unsentFolder(reveal, { ...screen, unsent: false }), null, "sent: the folder ranks by its work from here")
  assert.equal(unsentFolder(reveal, { ...screen, tab: "tab-2" }), null, "another tab looks elsewhere")
  assert.equal(unsentFolder(reveal, { ...screen, viewingThread: true }), null, "and so does another Thread opened over it")
  assert.equal(unsentFolder(reveal, { ...screen, liveOpen: true }), null)
  // Far down the list, it's drawn ranked first while unsent; the ranks a window saves are only what landed.
  const worked = { "/a": "2026-11-17T00:00:00.000Z", [reveal!.key]: "2026-10-01T00:00:00.000Z" }
  const kept = { "/b": "2026-11-16T00:00:00.000Z" }
  const drawn = drawnFolderRanks(worked, kept, { key: reveal!.key, at: reveal!.at })
  const order = (ranks: Record<string, string>) => Object.keys(ranks).sort((left, right) => ranks[right]!.localeCompare(ranks[left]!))
  assert.deepEqual(order(drawn), [reveal!.key, "/a", "/b"], "the unsent Thread's folder is drawn first")
  assert.equal(worked[reveal!.key], "2026-10-01T00:00:00.000Z", "and what's saved for the next window is untouched")
  assert.deepEqual(drawnFolderRanks(worked, kept, null), settledFolderRanks(worked, kept), "left unsent, the order is as it was")
  // Open for the reveal, whatever the person's stored choice; folding it hands the reveal back and leaves that choice closed.
  assert.equal(folderClosed(true, false, true), false, "a cold folder opens for the reveal")
  assert.equal(folderClosed(false, true, true), false, "so does one the person folded")
  assert.equal(folderClosed(true, false, false), true, "a cold folder starts closed")
  assert.equal(folderClosed(false, false, false), false, "a warm one open")
  assert.equal(folderClosed(false, true, false), true, "the stored flag flips the default")
  assert.deepEqual(folderPress(false, true, true), { release: true, toggle: false }, "folded by the person before: the reveal goes, their choice stands")
  assert.deepEqual(folderPress(false, false, true), { release: true, toggle: true }, "open by their choice: folding it is theirs to keep")
  assert.deepEqual(folderPress(false, false, false), { release: false, toggle: true })
  releaseRevealedFolder(reveal!.key)
  assert.equal(railRanksStore.get().reveal?.open, false, "folded, the reveal no longer holds it open")
  releaseRevealedFolder("/elsewhere")
  assert.equal(railRanksStore.get().reveal?.key, reveal!.key, "another folder's fold leaves the reveal alone")
})

test("position never carries status: work starting, a finished turn, a failure or a reply in a file moves no folder", () => {
  const at = (n: number) => new Date(minute(n)).toISOString()
  const ref = (name: string, cwd: string, updated: number): ThreadRef => ({ harness: "codex", nativeId: name, path: `/Users/ana/.codex/sessions/${name}.jsonl`, cwd, workspace: cwd, title: name, startedAt: at(updated), updatedAt: at(updated) })
  const refs = [ref("api-1", "/Users/ana/api", 30), ref("api-2", "/Users/ana/api", 20), ref("web-1", "/Users/ana/web", 10), ref("web-2", "/Users/ana/web", 5)]
  const folderMap = (path: string) => path
  const order = (list: ThreadRef[], activity: Record<string, { running?: boolean; needsInput?: boolean; failed?: boolean; unread?: boolean }> = {}, priorities: Record<string, number> = {}) => {
    const folders = groupThreadFolders({ refs: list, pinnedThreads: [], pinnedFolders: [], sortBy: "recent", activity, priorities, folderMap })
    const ranks = workedFolderRanks({ refs: list, live: [], owners: [], folderMap })
    return orderThreadFolders(folders, ranks, "recent").map((folder) => ({ folder: folder.key, rows: folder.rows.map((each) => each.nativeId) }))
  }
  const before = order(refs)
  assert.deepEqual(before.map((each) => each.folder), ["/Users/ana/api", "/Users/ana/web"])
  const last = refs[3]!.path
  assert.deepEqual(order(refs, { [last]: { running: true } }, { [last]: 2 }), before, "a Thread starting work in the last folder lifts nothing")
  assert.deepEqual(order(refs, { [last]: { unread: true } }, { [last]: 3 }), before, "nor a finished turn")
  assert.deepEqual(order(refs, { [last]: { failed: true } }, { [last]: 4 }), before, "nor a failure")
  assert.deepEqual(order(refs, { [last]: { needsInput: true } }, { [last]: 5 }), before, "nor an ask")
  // An agent's reply lands in the last folder's file: its row rises within its folder, the folders stay.
  const replied = refs.map((each) => (each.path === last ? { ...each, updatedAt: at(90) } : each))
  const after = order(replied)
  assert.deepEqual(after.map((each) => each.folder), before.map((each) => each.folder), "a reply in a file must not reorder folders")
  assert.deepEqual(after[1]?.rows, ["web-2", "web-1"], "an idle Thread follows its file within its folder")
})

test("a project sorts the rows it shows before paging, whether a device lists them or owns them", async () => {
  const { folderPage } = await import("../src/lib/folder-page")
  const { railRowTimes } = await import("../src/state/thread-sessions")
  const cwd = "/Users/ana/shop"
  const at = (n: number) => new Date(minute(n)).toISOString()
  // An old parent whose journal changed most recently, a newer message, and a parent
  // whose Fin started after both prompts. Their journal order is the reverse of their ages.
  const rows = [
    { title: "Charlie", created: 1, moved: 99, sent: 10, fin: 12 },
    { title: "Bravo", created: 5, moved: 70, sent: 60 },
    { title: "Alpha", created: 2, moved: 98, sent: 30, fin: 90 },
    { title: "Echo", created: 3, moved: 40 },
    { title: "Delta", created: 4, moved: 40 },
    { title: "Foxtrot", created: 0, moved: 100, sent: 5 },
  ]
  const summaries = rows.map((row, i) => {
    const value = summary(uuid(300 + i), cwd, minute(row.created), {
      threadId: uuid(400 + i), sessionId: uuid(500 + i), movedAt: minute(row.moved), elsewhere: "Studio",
      promptedAt: row.sent ? minute(row.sent) : undefined,
      fins: row.fin ? [{ thread: uuid(600 + i), name: "Review", harness: "codex", state: { kind: "idle" }, startedAt: at(row.fin) }] : undefined,
    })
    value.session.title = row.title
    return value
  })
  const previous = acpStore.get()
  try {
    acpStore.set({ activeKey: null, conversations: {} })
    hydrateLiveSummaries(summaries, { restore: personNow() })
    const state = acpStore.get()
    const listed = selectAcpPresence(state)
    const titles = (local: number, sortBy: "created" | "name" | "recent") => {
      const refs = rows.slice(0, local).map((row, i): ThreadRef => ({
        path: "/catalog/" + i, nativeId: uuid(300 + i), harness: "codex", title: row.title, cwd,
        updatedAt: at(row.moved), startedAt: at(row.created), threadId: uuid(400 + i), sessionId: uuid(500 + i),
      }))
      const live = listed.filter((row) => !refs.some((ref) => ref.sessionId === row.sessionId)).reverse()
      const times = railRowTimes(state, refs, live, {}, new Set())
      const [folder] = groupThreadFolders({ refs, live, times, pinnedThreads: [], pinnedFolders: [], sortBy })
      const page = folderPage(folder!.rows, 0)
      assert.equal(page.more, 2)
      return page.visible.map((row) => row.title)
    }
    for (const local of [0, 2, rows.length]) {
      assert.deepEqual(titles(local, "recent"), ["Alpha", "Bravo", "Echo", "Delta"])
      assert.deepEqual(titles(local, "created"), ["Bravo", "Delta", "Echo", "Alpha"])
      assert.deepEqual(titles(local, "name"), ["Alpha", "Bravo", "Charlie", "Delta"])
    }
  } finally {
    acpStore.set(previous)
  }
})

test("the owner's catalog and a paired desk use the same Session title before and after a harness switch", () => {
  const previous = acpStore.get()
  const prompt = "Check the invoice address when a customer changes their default payment method and requests a copy of the receipt by email."
  const first = titleFromPrompt(prompt)
  const native = { ...catalog[0]!, title: titleFrom(prompt) }
  const moved = { ...native, path: "/shop/moved", harness: "claude", nativeId: "moved", title: first }
  assert.equal(first?.length, 60)
  assert.equal(native.title?.length, 120)
  const id = uuid(711)
  const rail = (ref: ThreadRef) => canonicalThreadRefs([ref], selectSessionOwners(railAcpStore.get()), [ref.path])[0]?.title
  try {
    for (const ref of [native, moved]) {
      const owner = summary(id, ref.cwd!, T, { threadId: ref.threadId, sessionId: ref.sessionId, threadPath: ref.path,
        nativePaths: ref === moved ? [native.path, moved.path] : [native.path] })
      owner.session = { ...owner.session, status: "closed", harness: ref.harness, nativeId: ref.nativeId,
        title: ref === moved ? "Separate billing addresses" : first }
      const [row] = withThreadNames(report([owner], [ref], { [id]: { thread: 101, session: 1 } }), harness => harness)
      assert.ok(row)
      const listed = listedSummary({ ...row, runsOn: { kind: "device", deviceId: STUDIO }, listedAt }, "Studio", undefined)
      assert.deepEqual([listed.threadId, listed.sessionId, listed.session.id], [ref.threadId, ref.sessionId, id])
      assert.equal(listed.threadTitle, owner.session.title)
      acpStore.set({ activeKey: null, conversations: {} })
      assert.equal(rail(ref), ref.title, "the catalog can load before the journal")
      hydrateLiveSummaries([owner], { restore: personNow() })
      assert.equal(rail(ref), listed.threadTitle, "one visible path after restart")
      assert.equal(rail({ ...ref, title: "Late native preview" }), listed.threadTitle)
      assert.equal(rail({ ...ref, sessionId: uuid(712) }), ref.title, "a reused path cannot borrow the name")
      assert.equal(rail({ ...ref, threadId: uuid(713) }), ref.title)
      const page = { ...owner, base: null, requests: [], permissions: [], blocks: [], revision: 3 }
      applyLiveSnapshot(page)
      applyLiveSnapshot({ ...page, revision: 2, session: { ...owner.session, title: "Earlier title" } })
      assert.equal(rail(ref), listed.threadTitle, "a stale page cannot change the fallback")
      acpStore.set({ activeKey: null, conversations: {} })
      listLive([listed])
      applyLiveSnapshot(page)
      assert.equal(selectAcpPresence(railAcpStore.get())[0]?.threadTitle, listed.threadTitle)
    }
  } finally {
    acpStore.set(previous)
  }
})

test("a remote closed Session stays in By project through reading, copies and relists until withdrawal", async () => {
  const { folderPage } = await import("../src/lib/folder-page")
  const { railRowTimes } = await import("../src/state/thread-sessions")
  const { archivedLive } = await import("../src/state/thread-lifecycle")
  const { foldedAsDone } = await import("../src/state/thread-marks")
  const { presenceThreadStatus } = await import("../src/lib/thread-fold")
  const cwd = "/Users/someone/shop"
  const id = uuid(710)
  const done = NOW - 144 * 60_000
  const mark = { thread: uuid(720), status: "done" as const, statusAt: done, by: "person" as const, unreadAt: null }
  const owner = summary(id, cwd, minute(-500), { promptedAt: done, threadId: mark.thread, sessionId: uuid(730) })
  owner.session = { ...owner.session, status: "closed", title: "Check receipts", nativeId: "receipts" }
  const [row] = report([owner], [], { [id]: { thread: 720, session: 730 } }, { [id]: minute(99) },
    threads => new Map(threads.map(thread => [thread, mark])))
  assert.ok(row && row.state === "idle" && row.workStatus === "done" && row.workStatusAt === done)
  const listed = listedSummary({ ...row, runsOn: { kind: "device", deviceId: STUDIO }, listedAt }, "Studio", undefined)
  const page: LiveSnapshot = { ...owner, epoch: "owner", requests: [], permissions: [], base: null,
    blocks: [{ type: "text", text: "Reconciled", id: "answer" }] }
  const others = Array.from({ length: 8 }, (_, i) => summary(uuid(740 + i), cwd, minute(-400 - i), {
    accountListed: true, elsewhere: "Studio", threadId: uuid(750 + i), sessionId: uuid(760 + i), rail: listed.rail,
  }))
  const project = (now = NOW, archived = new Set<string>()) => {
    const state = railAcpStore.get()
    const live = selectAcpPresence(state).filter(item => !archivedLive(item, archived) && !(item.threadId === mark.thread && foldedAsDone(mark, now)))
    const times = railRowTimes(state, [], live, {}, new Set())
    const [folder] = groupThreadFolders({ refs: [], live, times, pinnedThreads: [], pinnedFolders: [], sortBy: "recent" })
    return { ...folderPage(folder!.rows, 0), presence: live.find(item => item.key === id), time: times.get(id) }
  }
  const previous = acpStore.get()
  try {
    acpStore.set({ activeKey: null, conversations: {} })
    listLive([...others, listed])
    assert.equal(project().more, 5)
    applyLiveSnapshot(page)
    const opened = project()
    assert.equal(opened.more, 5, "the ninth row survives the owner's closed snapshot")
    assert.equal(opened.visible[0], opened.presence)
    assert.deepEqual(opened.time, { at: done, source: "Last message" })
    assert.equal(opened.presence?.status, "closed")
    assert.equal(presenceThreadStatus(opened.presence!).kind, "idle")
    assert.equal(readsThreadRefs([{ path: "/catalog/receipts", harness: "codex", nativeId: "receipts" }])(opened.presence!), false)
    const held = acpStore.get().conversations[id]
    assert.equal(held?.kind === "live" && held.session.status, "closed")
    assert.equal(agentAccess(held), "read-only")
    assert.ok(!liveAcpConversations(acpStore.get()).some(item => item.key === id))
    assert.equal(project(done + DONE_FOLDS_AFTER_MS - 1).more, 5)
    assert.equal(project(done + DONE_FOLDS_AFTER_MS).more, 4)
    assert.equal(project(NOW, new Set([threadArchiveKey({ kind: "live", id })])).more, 4)
    listLive([{ ...listed, readRefusal: "sharing" }])
    assert.equal(acpStore.get().conversations[id]?.blocks.length, 0)
    assert.equal(project().more, 5)
    listLive([listed], true)
    applyLiveSnapshot(copySnapshot({ conversationId: id, harness: row.harness, createdAt: owner.createdAt, listed, waiting: [], waitingChanges: 0 }, null))
    assert.equal(project().more, 5)
    applyLiveSnapshot(page)
    assert.equal(project().presence?.status, "closed")
    assert.deepEqual(project().time, opened.time)
    listLive([{ ...listed, session: owner.session, accountListed: undefined }])
    assert.equal(project().more, 4, "the closed page alone cannot stand for a withdrawn listing")
    listLive([listed])
    assert.equal(project().more, 5)
    unlistLive([id])
    assert.equal(project().more, 4)
    applyLiveSnapshot(page)
    assert.equal(project().presence, undefined, "a closed local journal still needs its own catalog row")
  } finally {
    acpStore.set(previous)
  }
})

test("a listed fork keeps its message time even when a reconnect retains an old owner's misleading activity", async () => {
  const { railRowTimes } = await import("../src/state/thread-sessions")
  const at = (n: number) => new Date(minute(n)).toISOString()
  const cwd = "/Users/someone/shop"
  const fork = listedSummary({
    ...account[0]!, folder: cwd, project: { folder: cwd }, conversation: uuid(701), session: uuid(702), thread: uuid(703), forkOf: uuid(704),
    title: "Check receipts", createdAt: at(1), promptedAt: at(10), activityAt: at(99),
  }, "Studio", undefined)
  const recent = summary(uuid(705), cwd, minute(20), { promptedAt: minute(70) })
  const created = summary(uuid(706), cwd, minute(30))
  const previous = acpStore.get()
  try {
    acpStore.set({ activeKey: null, conversations: {} })
    listLive([fork, recent, created])
    for (const reconnect of [false, true]) {
      if (reconnect) listLive([{ ...fork, revision: 1, movedAt: undefined }])
      const state = acpStore.get()
      const live = selectAcpPresence(state)
      const listed = live.find((row) => row.key === fork.session.id)!
      assert.equal(listed.forkOf, uuid(704))
      assert.equal(listed.movedAt, minute(99), "the owner stamp survives the refresh")
      const times = railRowTimes(state, [], live, {}, new Set())
      const [folder] = groupThreadFolders({ refs: [], live, times, pinnedThreads: [], pinnedFolders: [], sortBy: "recent" })
      assert.deepEqual(folder!.rows.map((row) => "key" in row && [row.key, times.get(row.key)?.at]), [
        [recent.session.id, minute(70)], [created.session.id, minute(30)], [fork.session.id, minute(10)],
      ])
    }
  } finally {
    acpStore.set(previous)
  }
})

test("a folded catalog row follows a steer in another Session, with the parent's Fin clock intact", async () => {
  const { railRowTimes } = await import("../src/state/thread-sessions")
  const { foldThreads } = await import("../src/lib/thread-fold")
  const cwd = "/Users/someone/shop"
  const threadId = uuid(800)
  const ref: ThreadRef = {
    harness: "codex", nativeId: "ledger", path: "/catalog/ledger", cwd, threadId, sessionId: uuid(801),
    startedAt: new Date(minute(1)).toISOString(), updatedAt: new Date(minute(99)).toISOString(),
  }
  const first = summary(uuid(802), cwd, minute(1), { threadId, sessionId: ref.sessionId, threadPath: ref.path, promptedAt: minute(10) })
  first.session.status = "closed"
  const second = summary(uuid(803), cwd, minute(2), {
    threadId, sessionId: uuid(804), promptedAt: minute(20), movedAt: minute(98),
  })
  const previous = acpStore.get()
  try {
    acpStore.set({ activeKey: null, conversations: {} })
    listLive([first, second])
    const read = () => {
      const state = acpStore.get()
      const presence = selectAcpPresence(state).find((row) => row.sessionId === second.sessionId)!
      const fold = foldThreads([{ kind: "native", key: ref.path, ref }, { kind: "live", key: presence.key, presence }], {}, {})
      assert.ok(fold.hidden.has(presence.key))
      const single = railRowTimes(state, [ref], [], {}, new Set())
      const folded = railRowTimes(state, [ref], [], {}, new Set(), fold)
      return [single.get(ref.path)?.at, folded.get(ref.path)?.at]
    }
    assert.deepEqual(read(), [minute(10), minute(20)])
    const bindingId = uuid(805)
    const steer = (at: number, sender: "person" | "native") => ({
      input: { kind: "steer" as const, id: uuid(900 + at), requestId: uuid(806), text: "Review", attachments: [] },
      digest: "receipt", bindingId, sender, createdAt: minute(at), state: { kind: "completed" as const },
    })
    applyLiveBatch({
      id: second.session.id, revision: 2, updates: [],
      control: { activeBindingId: bindingId, bindings: [], transfers: [], merges: [], actions: [steer(60, "person"), steer(97, "native")] },
    })
    assert.deepEqual(read(), [minute(10), minute(60)])
    listLive([{ ...second, revision: 3, fins: [{ thread: uuid(807), name: "Review", harness: "codex", state: { kind: "idle" }, startedAt: new Date(minute(45)).toISOString() }] }])
    assert.deepEqual(read(), [minute(45), minute(60)])
  } finally {
    acpStore.set(previous)
  }
})

test("a busy catalog alias keeps its prompt through file writes and leaves native activity, pins and unread marks alone", async () => {
  const { railRowTimes } = await import("../src/state/thread-sessions")
  const { stableThreadRanks } = await import("../src/lib/thread-folders")
  const cwd = "/Users/someone/shop"
  const at = (n: number) => new Date(minute(n)).toISOString()
  const busy = summary(uuid(820), cwd, minute(1), { threadPath: "/catalog/busy", promptedAt: minute(40) })
  busy.session.status = "running"
  busy.session.nativeId = "owned"
  const previous = acpStore.get()
  try {
    acpStore.set({ activeKey: null, conversations: {} })
    listLive([busy])
    const state = acpStore.get()
    const ref = (id: string, updated: number): ThreadRef => ({ harness: "codex", nativeId: id, path: "/catalog/" + id, cwd, updatedAt: at(updated) })
    const owned = ref("busy", 50)
    const native = ref("other", 65)
    const pinned = ref("pinned", 90)
    const alias = ref("owned", 98)
    assert.equal(railRowTimes(state, [alias], [], {}, new Set()).get(alias.path)?.at, minute(40))
    const activity = { [owned.path]: { running: true }, [native.path]: { unread: true } }
    const held = stableThreadRanks([owned], activity, {})
    for (const updatedAt of [at(50), at(99)]) {
      const refs = [{ ...owned, updatedAt }, native, pinned]
      const times = railRowTimes(state, refs, [], {}, new Set())
      const ranks = stableThreadRanks(refs, activity, held)
      const [folder] = groupThreadFolders({ refs, activity, ranks, times, pinnedThreads: [pinned.path], pinnedFolders: [], sortBy: "recent" })
      assert.equal(times.get(owned.path)?.at, minute(40))
      assert.deepEqual(folder!.rows.map((row) => row.nativeId), ["other", "busy"])
      assert.equal(folder!.unread, 1)
      assert.equal(folder!.running, 1)
    }
  } finally {
    acpStore.set(previous)
  }
})

test("a quiet device never sets the ages of its listed Threads, even with a large roster and no project", async () => {
  const { railRowTimes } = await import("../src/state/thread-sessions")
  const { formatRelative } = await import("../src/lib/format")
  const now = Date.now()
  const hour = 3_600_000
  const ago = (hours: number) => now - hours * hour
  const previous = acpStore.get()
  const rows = [97, 26, 13.2].map((hours, i) => summary(uuid(1200 + i), "", ago(150), {
    threadId: uuid(1210 + i), sessionId: uuid(1220 + i), elsewhere: "Studio", accountListed: true,
    promptedAt: i === 2 ? undefined : ago(hours), movedAt: ago(i === 2 ? hours : 1),
    fins: i ? undefined : Array.from({ length: 127 }, (_, n) => ({
      thread: uuid(1300 + n), name: "Review " + n, harness: "codex", state: { kind: "idle" as const },
      startedAt: new Date(ago(n === 126 ? 96.5 : 120)).toISOString(),
    })),
  }))
  try {
    acpStore.set({ activeKey: null, conversations: {} })
    for (const quietSince of [undefined, now, ago(0.5), undefined]) {
      hydrateLiveSummaries(rows.map((row) => ({ ...row, quietSince })), "reconnect")
      const state = acpStore.get()
      const live = selectAcpPresence(state)
      const times = railRowTimes(state, [], live, {}, new Set())
      const [folder] = groupThreadFolders({ refs: [], live, times, pinnedThreads: [], pinnedFolders: [], sortBy: "recent" })
      assert.equal(folder!.cwd, null)
      const pinned = groupThreadFolders({
        refs: [], live: [{ ...live[0]!, cwd: "/Users/someone/orchard" }], times,
        pinnedThreads: [live[0]!.key], pinnedFolders: [], sortBy: "recent",
      })
      assert.equal(pinned[0]?.remote, "Studio", "pinning the only row does not make its folder local")
      assert.deepEqual(folder!.rows.map((row) => {
        assert.ok("key" in row)
        const clock = times.get(row.key)!
        return [formatRelative(clock.at), clock.source]
      }), [["13h", "Listed activity"], ["1d", "Last message"], ["4d", "Fin started"]])
    }
  } finally {
    acpStore.set(previous)
  }
})
