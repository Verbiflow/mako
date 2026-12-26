import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import type { ThreadGroup } from "@mako/host/contracts/thread-groups"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import type { ThreadRef } from "../src/lib/types"
import type { AcpPresence } from "../src/state/acp-presence"
import type { FoldRow } from "../src/lib/thread-fold"
import { fixtureHarnesses } from "../src/dev/harness-fixtures"

/**
 * A Thread with several Sessions: one rail row, tabs in the workbench, and
 * a new tab that exists only while it holds something. Production modules
 * and components, no host.
 */

const saved = new Map<string, string>()
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  },
})

const { renderToStaticMarkup } = await import("react-dom/server")
const { EMPTY_FOLD, foldThreads, foldedThreadState, presenceThreadStatus, sameFoldedThreadState, sessionStateText } = await import("../src/lib/thread-fold")
const { apexHistory, draftWords, sessionTabTitle, stripTabTitle, threadSessionTabs } = await import("../src/state/thread-sessions")
const { apexesStore } = await import("../src/state/apexes")
const { carrySplitDrafts, discardSessionDraft, leaveSessionDraft, putSessionDraft, rowThread, sessionDraftKey, threadGroupsStore } = await import("../src/state/thread-groups")
const { threadArchiveKey } = await import("@mako/host/contracts/thread-lifecycle")
const { rememberDraft } = await import("../src/state/drafts")
const { SessionTabList } = await import("../src/components/stage/session-tabs")
const { TooltipProvider } = await import("../src/components/ui/tooltip")
const { threadsStore } = await import("../src/state/thread-store")
threadsStore.set({ descriptors: fixtureHarnesses })

const thread = randomUUID()
const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()]

function ref(path: string, harness: string, sessionId: string, title?: string): ThreadRef {
  return { harness, nativeId: path, path, title, threadId: thread, sessionId }
}

function presence(key: string, harness: string, sessionId: string, status: AcpPresence["status"] = "ready"): AcpPresence {
  return { key, harness, cwd: "/repo", createdAt: 1, status, threadId: thread, sessionId }
}

const group: ThreadGroup = {
  id: ThreadIdSchema.parse(thread),
  sessions: [
    { id: SessionIdSchema.parse(first), origin: "imported", started: true },
    { id: SessionIdSchema.parse(second), origin: "fork", started: true },
    { id: SessionIdSchema.parse(third), origin: "new", started: false },
  ],
}
const groups = { [thread]: group }
const threadOf = { [first]: thread, [second]: thread, [third]: thread }

/* Rail fold ----------------------------------------------------------------- */

const parent = ref("/claude/p.jsonl", "claude", first, "Fix rail flicker")
const alias = ref("/claude/alias.jsonl", "claude", first)
const fork = presence("fork", "codex", second, "running")
const rows: FoldRow[] = [
  { kind: "native", key: parent.path, ref: parent },
  { kind: "native", key: alias.path, ref: alias },
  { kind: "live", key: fork.key, presence: fork },
]
const fold = foldThreads(rows, groups, threadOf)
assert.deepEqual([...fold.byLead.keys()], [parent.path], "the first Session's row stands for the Thread")
assert.deepEqual(fold.byLead.get(parent.path)?.members.map((row) => row.key), [parent.path, fork.key], "members in tab order")
assert.deepEqual([...fold.hidden].sort(), [alias.path, fork.key].sort(), "the fork and the alias leave the list")
assert.equal(foldThreads(rows.slice(0, 1), groups, threadOf).byLead.size, 0, "a Thread with one row visible stays an ordinary row")
assert.equal(foldThreads([{ kind: "native", key: "/solo", ref: { harness: "claude", nativeId: "solo", path: "/solo" } }], {}, {}), EMPTY_FOLD, "a row in no Thread folds nothing")

// A Thread another device runs, or a cloud machine: this Mac's store has no group for it, and the account's list names
// its Thread on each Session. One row all the same, its Sessions oldest first, whatever order the rows came in.
const theirs = randomUUID()
const away = (key: string, harness: string, createdAt: number, elsewhere: string): AcpPresence =>
  ({ key, harness, cwd: "/Users/ana/api", createdAt, status: "ready", threadId: theirs, sessionId: randomUUID(), elsewhere })
const studio = [away("s-3", "cursor", 3_000, "Studio"), away("s-1", "claude", 1_000, "Studio"), away("s-2", "codex", 2_000, "Studio")]
const remote = foldThreads([...rows, ...studio.map((row): FoldRow => ({ kind: "live", key: row.key, presence: row }))], groups, threadOf)
assert.deepEqual([...remote.byLead.keys()].sort(), [parent.path, "s-1"].sort(), "this Mac's Thread and the Studio's are one row each")
assert.deepEqual(remote.byLead.get("s-1")?.members.map((row) => row.key), ["s-1", "s-2", "s-3"], "the Studio's Sessions oldest first, its first standing for it")
assert.ok(remote.hidden.has("s-2") && remote.hidden.has("s-3") && !remote.hidden.has("s-1"))
// The tab strip files the same Sessions in the same order: one rule for which Sessions make a Thread.
const studioTabs = threadSessionTabs({ thread: theirs, refs: [], presences: studio, draft: undefined })
assert.deepEqual(studioTabs.map((tab) => tab.kind === "session" && tab.presence?.key), ["s-1", "s-2", "s-3"], "its tabs, in the fold's order")
// A Session the account lists from another device that this Mac's store files in its own Thread follows the store.
const placedHere = { ...away("here", "grok", 500, "a cloud machine"), sessionId: third }
const filed = foldThreads([...rows, { kind: "live", key: placedHere.key, presence: placedHere }], groups, threadOf)
assert.deepEqual(filed.byLead.get(parent.path)?.members.map((row) => row.key), [parent.path, fork.key, "here"], "in the group's place")

const members = fold.byLead.get(parent.path)?.members ?? []
const read = foldedThreadState(members, () => ({ kind: "review", at: 1, unread: false }))
assert.equal(read.status.kind, "working", "the row wears the most demanding status among its Sessions")
assert.equal(read.readyBeside, false)
// One Session finished while you were away, the other still running: the
// Thread isn't done, so the mark says working and the answer sits beside it.
const mixed = foldedThreadState(members, () => ({ kind: "review", at: 1, unread: true }))
assert.equal(mixed.status.kind, "working", "work under way outranks an unread answer on the mark")
assert.equal(mixed.readyBeside, true, "the unread answer is still shown")
assert.equal(mixed.priority, 3, "the rail still ranks the Thread by its unread answer")
assert.deepEqual(mixed.sessions.map((session) => [session.harness, sessionStateText(session.status)]), [["claude", "answer ready"], ["codex", "working"]])
assert.deepEqual(mixed.sessions.map((session) => session.status.kind === "working" || session.status.kind === "external-active"), [false, true], "only the running Session's mark moves")
const asking = foldedThreadState([members[0]!, { kind: "live", key: "ask", presence: presence("ask", "grok", third, "needs-permission") }], () => ({ kind: "review", at: 1, unread: true }))
assert.equal(asking.status.kind, "needs-permission", "an approval outranks everything")
assert.equal(asking.readyBeside, true)
const done = foldedThreadState([members[0]!], () => ({ kind: "review", at: 1, unread: true }))
assert.equal(done.readyBeside, false, "an unread answer that is the mark isn't drawn twice")
assert.ok(sameFoldedThreadState(mixed, foldedThreadState(members, () => ({ kind: "review", at: 1, unread: true }))))
assert.ok(!sameFoldedThreadState(mixed, read))
assert.equal(presenceThreadStatus(presence("x", "grok", first, "needs-permission")).kind, "needs-permission")

// The rail folds on every catalog event, so a fold stays proportional to its rows: ten times the rows costs about ten
// times as much. A shared runner's speed varies by several times, so the yardstick is the same fold of a tenth of the
// rows, timed turn about in the same run, and a median keeps a stalled run out.
const railOf = (rows: number) => {
  const groups: Record<string, ThreadGroup> = {}
  const threadOf: Record<string, string> = {}
  const list: FoldRow[] = []
  const owners = Array.from({ length: Math.ceil(rows / 20) }, () => randomUUID())
  for (let index = 0; index < rows; index++) {
    const session = randomUUID()
    const owner = owners[Math.floor(index / 3)] ?? randomUUID()
    if (index < rows * 0.15) {
      const current = groups[owner] ?? { id: ThreadIdSchema.parse(owner), sessions: [] }
      current.sessions.push({ id: SessionIdSchema.parse(session), origin: "imported", started: true })
      groups[owner] = current
      threadOf[session] = owner
    }
    const row: ThreadRef = { harness: "codex", nativeId: String(index), path: `/codex/${index}`, threadId: owner, sessionId: session }
    list.push({ kind: "native", key: row.path, ref: row })
  }
  return { list, groups, threadOf }
}
const small = railOf(200)
const large = railOf(2_000)
const timeFold = ({ list, groups, threadOf }: ReturnType<typeof railOf>, folded: number) => {
  const started = performance.now()
  const result = foldThreads(list, groups, threadOf)
  const taken = performance.now() - started
  assert.equal(result.byLead.size, folded)
  return taken
}
for (let warm = 0; warm < 20; warm++) {
  timeFold(small, 10)
  timeFold(large, 100)
}
const smallTimes: number[] = []
const largeTimes: number[] = []
for (let run = 0; run < 50; run++) {
  smallTimes.push(timeFold(small, 10))
  largeTimes.push(timeFold(large, 100))
}
const medianOf = (times: number[]) => [...times].sort((left, right) => left - right)[Math.floor(times.length / 2)] ?? Infinity
const foldGrowth = medianOf(largeTimes) / medianOf(smallTimes)
console.log(`Thread fold: 200 rows ${medianOf(smallTimes).toFixed(3)} ms, 2,000 rows ${medianOf(largeTimes).toFixed(3)} ms at the median, ${foldGrowth.toFixed(1)} times`)
assert.ok(foldGrowth < 30, `ten times the rows took ${foldGrowth.toFixed(1)} times as long to fold`)

/* Tabs ---------------------------------------------------------------------- */

const draft = { id: randomUUID(), thread, cwd: "/repo", title: "Fix rail flicker" }
const tabs = threadSessionTabs({ thread, group, refs: [parent, alias], presences: [fork], draft })
assert.deepEqual(tabs.map((tab) => [tab.kind, tab.id]), [["session", first], ["session", second], ["draft", draft.id]], "Sessions in order, the empty one left out, the new tab last")
assert.equal(tabs[0]?.kind === "session" && tabs[0].ref?.path, parent.path, "the first catalog row names a Session")

const starting = { ...draft, session: third }
const whileStarting = threadSessionTabs({ thread, group, refs: [parent], presences: [fork, presence("tab", "opencode", third, "starting")], draft: starting })
assert.deepEqual(whileStarting.map((tab) => tab.kind), ["session", "session", "session"], "once its Session starts, the new tab is that Session's tab")

const beforeEvent = threadSessionTabs({ thread, refs: [parent], presences: [presence("late", "devin", randomUUID())], draft: undefined })
assert.equal(beforeEvent.length, 2, "a row naming the Thread shows before the group's event arrives")

const archivedFork = new Set([threadArchiveKey({ kind: "live", id: fork.key })])
assert.deepEqual(threadSessionTabs({ thread, group, refs: [parent], presences: [fork], archived: archivedFork }).map((tab) => tab.id), [first], "an archived Session leaves the strip")
assert.deepEqual(threadSessionTabs({ thread, group, refs: [parent], presences: [fork], archived: archivedFork, shown: second }).map((tab) => tab.id), [first, second], "unless it is on screen")

const elsewhere = randomUUID()
const moved = { [first]: thread, [second]: elsewhere }
assert.deepEqual(threadSessionTabs({ thread, refs: [parent], presences: [fork], threadOf: moved }).map((tab) => tab.id), [first], "a Session another Thread's group names leaves before its row is listed again")
assert.deepEqual(threadSessionTabs({ thread: elsewhere, refs: [parent], presences: [fork], threadOf: moved }).map((tab) => tab.id), [second], "and shows in that Thread")
assert.equal(rowThread(fork, moved), elsewhere)
assert.equal(rowThread(fork, {}), thread, "a Session no group names keeps the Thread it was listed with")

assert.deepEqual(
  whileStarting.map((tab) => sessionTabTitle(tab)),
  ["Fix rail flicker", "Codex", "OpenCode"],
  "an untitled Session's tab names its agent, so two new ones never share a name"
)
// A Thread's only Session is the Thread: renamed, or made an Apex with a name, its tab says the new name at once. One
// of several keeps its Session's own title.
const lone = whileStarting[0]!
assert.equal(stripTabTitle(lone, true, "Greeter"), "Greeter", "a lone tab reads its Thread's name")
assert.equal(stripTabTitle(lone, false, "Greeter"), sessionTabTitle(lone), "one of several keeps its Session's title")
assert.equal(stripTabTitle(lone, true, undefined), sessionTabTitle(lone), "a Thread with no name of its own: its Session's title")

/* A second computer only has the owner's listing. Its Session title can be quite different. */
{
  const { catalogItems } = await import("../src/components/palette/palette-sources")
  const { copySnapshot } = await import("@mako/host/contracts/copy-history")
  const { applyThreadTitles, threadTitle } = await import("../src/state/thread-titles")
  const { prefsStore, setPref } = await import("../src/state/prefs")
  const { notificationName } = await import("../src/state/notification-title")
  const { listLive, unlistLive, hydrateLiveSummaries, applyLiveSnapshot } = await import("../src/state/live-recovery")
  const { acpStore, listedThreadTitles } = await import("../src/state/acp-state")
  const { selectAcpPresence } = await import("../src/state/acp-presence")
  const remote = randomUUID()
  const id = randomUUID()
  const summary = {
    threadId: remote, sessionId: first, elsewhere: "Other computer", revision: 0, createdAt: 1,
    session: { id, harness: "codex", cwd: "/repo", status: "ready" as const, connection: "hibernated" as const, modes: [], currentMode: null, configOptions: [], title: "Native label" },
    threadTitle: "First prompt prefix",
  }
  const strip = () => {
    const tabs = threadSessionTabs({ thread: remote, refs: [], presences: selectAcpPresence(acpStore.get()), threadOf: {} })
    return renderToStaticMarkup(<TooltipProvider><SessionTabList tabs={tabs} here={{ thread: remote, session: first }} paneId="main" agentActive /></TooltipProvider>)
  }
  const palette = () => catalogItems([], new Set(), threadTitle, selectAcpPresence(acpStore.get()))
  listLive([summary])
  assert.equal(palette()[0]?.title, summary.threadTitle)
  const names = listedThreadTitles(acpStore.get())
  applyLiveSnapshot({ ...summary, threadTitle: undefined, revision: 1, base: null, blocks: [], permissions: [], requests: [] })
  assert.equal(listedThreadTitles(acpStore.get()), names, "opening the Session keeps the index and the published title")
  assert.match(strip(), />First prompt prefix</, "a lone tab uses the owner's generated Thread name")
  listLive([{ ...summary, threadTitle: "Explicit rename" }])
  assert.match(strip(), />Explicit rename</, "a rename needs no Session revision")
  assert.equal(palette()[0]?.title, "Explicit rename")
  assert.equal(notificationName({ harness: "codex", liveKey: id, threadId: remote, title: summary.session.title }).title, "Explicit rename")
  const offline = { ...summary, quietSince: 2, threadTitle: "Offline label" }
  hydrateLiveSummaries([offline], "reconnect")
  const copy = copySnapshot({ listed: offline, conversationId: id, harness: "codex", createdAt: 1, waiting: [], waitingChanges: 0 }, {
    ref: { path: "/copy", harness: "codex", nativeId: id, title: "Older copy" }, entries: [], start: 0, total: 0, hasEarlier: false,
  })
  applyLiveSnapshot(copy, undefined, undefined, true)
  assert.ok(acpStore.get().conversations[id]?.copy)
  assert.match(strip(), />Offline label</)
  unlistLive([id])
  assert.equal(threadTitle(remote), undefined, "a remote name is never imported into this computer's store")
  hydrateLiveSummaries([summary], "reconnect")
  assert.match(strip(), />First prompt prefix</)
  // The first row of a partial update can leave every name unchanged. A later one
  // in the same batch can rename, replace or remove a Thread without a new revision.
  const neighbor = { ...summary, session: { ...summary.session, id: randomUUID() }, threadId: randomUUID(), sessionId: randomUUID(), threadTitle: "Other project" }
  listLive([neighbor])
  assert.equal(threadTitle(neighbor.threadId), neighbor.threadTitle)
  const renamed = { ...summary, threadTitle: "Review upload retries" }
  listLive([neighbor, renamed])
  assert.equal(threadTitle(remote), renamed.threadTitle, "a later rename in one listing reaches the rail")
  assert.match(strip(), />Review upload retries</)
  const replacement = { ...renamed, threadId: randomUUID(), sessionId: randomUUID() }
  listLive([neighbor, replacement])
  assert.equal(threadTitle(remote), undefined, "a change of identity retires the old index entry even if the words match")
  assert.equal(threadTitle(replacement.threadId), renamed.threadTitle)
  listLive([neighbor, { ...replacement, threadTitle: undefined }])
  assert.equal(threadTitle(replacement.threadId), undefined)
  unlistLive([id, neighbor.session.id])
  listLive([summary])
  assert.equal(threadTitle(remote), summary.threadTitle)
  const other = { ...summary, sessionId: second, session: { ...summary.session, id: randomUUID(), title: "Separate session" } }
  listLive([other])
  assert.equal(palette().length, 1)
  assert.match(strip(), />Native label</)
  assert.match(strip(), />Separate session</)
  const fin = { ...summary, threadId: randomUUID(), sessionId: randomUUID(), session: { ...summary.session, id: randomUUID() }, threadTitle: "Independent Fin", parent: { thread: remote, session: first } }
  listLive([fin])
  assert.equal(palette().find((item) => item.group === "fins")?.title, "Independent Fin")
  unlistLive([other.session.id, fin.session.id])
  listLive([{ ...summary, session: { ...summary.session, harness: "cursor", title: "Continued session" } }])
  assert.match(strip(), />First prompt prefix</, "a continuation keeps the published Thread name")
  listLive([{ ...summary, threadTitle: undefined }])
  assert.match(strip(), />Native label</)
  const retitled = { ...summary, revision: 2, threadTitle: undefined, session: { ...summary.session, title: "Updated session name" } }
  listLive([retitled])
  assert.equal(acpStore.get().conversations[id]?.title, retitled.session.title, "a new Session label replaces the old preview")
  assert.equal(palette()[0]?.title, retitled.session.title)
  assert.match(strip(), />Updated session name</)
  unlistLive([id])

  const overrides = prefsStore.get().titleOverrides
  setPref("titleOverrides", { [parent.path]: "Earlier window name" })
  applyThreadTitles([{ thread, title: "Generated", source: "auto" }])
  assert.equal(threadTitle(thread, parent.path), "Earlier window name")
  const refs = [parent, ...Array.from({ length: 4_999 }, (_, i) => ({ ...parent, path: "/test/" + i, threadId: randomUUID() }))]
  const before = catalogItems(refs, new Set())
  applyThreadTitles([{ thread, title: "Chosen name", source: "user" }])
  const start = performance.now()
  const after = catalogItems(refs, new Set())
  console.log("Thread name change across 5,000 palette entries took", (performance.now() - start).toFixed(2), "ms")
  assert.equal(after[0]?.title, "Chosen name")
  assert.equal(after.filter((item, i) => item !== before[i]).length, 1, "one rename rebuilds one palette item")
  assert.equal(threadTitle(thread, parent.path), "Chosen name")
  setPref("titleOverrides", overrides)
  applyThreadTitles([{ thread, title: null }])
}

/* New tab lifecycle ------------------------------------------------------- */

putSessionDraft(draft, true)
leaveSessionDraft()
assert.equal(threadGroupsStore.get().drafts[thread], undefined, "an empty new tab goes when you leave it")

putSessionDraft(draft, true)
rememberDraft(sessionDraftKey(draft) ?? "", "compare the two rail fixes")
leaveSessionDraft()
assert.deepEqual(threadGroupsStore.get().drafts[thread], draft, "one holding text stays")
assert.equal(threadGroupsStore.get().open, null)
assert.ok(saved.get("mako.thread-session-drafts.v1")?.includes(draft.id), "and survives a restart")
assert.equal(sessionDraftKey(draft), sessionDraftKey({ ...draft, id: randomUUID() }), "its text is kept per Thread, not per tab")

/* A tab opened beside a Thread keeps its access --------------------------------- */

{
  const { NextSessionModePicker } = await import("../src/components/composer/live-controls")
  const { accessChoicesStore } = await import("../src/state/access-choices")
  const ask = { id: "default", name: "Default", access: "ask" as const }
  const full = { id: "bypassPermissions", name: "Bypass permissions", access: "full" as const }
  const ladder = fixtureHarnesses.map((each) => (each.provider === "claude" || each.provider === "codex" ? { ...each, modes: [ask, full] } : each))
  threadsStore.set({ descriptors: ladder, composerHarness: "claude", viewing: null, opening: null })
  accessChoicesStore.set({ modes: { claude: ask.id } })
  const picker = () => renderToStaticMarkup(<TooltipProvider><NextSessionModePicker /></TooltipProvider>)
  const beside = { ...draft, id: randomUUID(), access: { harness: "claude", mode: full.id } }
  putSessionDraft(beside, true)
  assert.ok(picker().includes("Access: Full access"), "the tab shows the access the Thread it was opened beside ran under, not the default for new conversations")
  rememberDraft(sessionDraftKey(beside) ?? "", "carry on beside it")
  leaveSessionDraft()
  assert.ok(saved.get("mako.thread-session-drafts.v1")?.includes(`"mode":"${full.id}"`), "and keeps it across a restart")
  threadsStore.set({ composerHarness: "claude" })
  putSessionDraft({ ...beside, access: { harness: "codex", mode: full.id } }, true)
  assert.ok(picker().includes("Access: Ask before acting"), "another harness's mode isn't carried: the person's choice stands")
  discardSessionDraft(thread)
  threadsStore.set({ descriptors: fixtureHarnesses })
}

/* A draft kept from before the split goes with its Session ------------------------- */

{
  const madeBySplit = randomUUID()
  const kept = { ...draft, id: randomUUID(), session: third }
  putSessionDraft(kept, true)
  carrySplitDrafts([{ thread: madeBySplit, from: thread, session: third }])
  const after = threadGroupsStore.get()
  assert.equal(after.drafts[thread], undefined, "it leaves the Thread that kept its id")
  assert.equal(after.drafts[madeBySplit]?.id, kept.id, "for the Thread the split made of its Session")
  assert.equal(sessionDraftKey(after.drafts[madeBySplit]), `thread-session:${thread}`, "keeping its text's key")
  assert.equal(after.open, madeBySplit, "and the tab on screen follows it")
  carrySplitDrafts([{ thread: madeBySplit, from: thread, session: third }])
  assert.equal(threadGroupsStore.get().drafts[madeBySplit]?.id, kept.id, "a second carry moves nothing")
  discardSessionDraft(madeBySplit)
  threadGroupsStore.set({ open: null })
}

/* Strip ----------------------------------------------------------------------- */

// Initial tabs are still an initial cohort when rendering takes longer
// than one frame. CI exposed the old wall-clock arrival heuristic here.
const clockDescriptor = Object.getOwnPropertyDescriptor(performance, "now")
let renderClock = 1_000
Object.defineProperty(performance, "now", { configurable: true, value: () => (renderClock += 40) })
let strip: string
try { strip = renderToStaticMarkup(
  <TooltipProvider>
    <div role="tablist">
      <SessionTabList tabs={tabs} here={{ thread, session: second }} paneId="main" agentActive />
    </div>
  </TooltipProvider>
) } finally {
  if (clockDescriptor) Object.defineProperty(performance, "now", clockDescriptor)
  else Reflect.deleteProperty(performance, "now")
}
assert.match(strip, /aria-selected="true"[^>]*data-tab-id="agent"[^>]*data-session-tab="[^"]+"/, "the Session on screen is the selected tab")
assert.equal((strip.match(/role="tab"/g) ?? []).length, 3)
assert.match(strip, />Fix rail flicker</)
assert.match(strip, />Draft</, "a new tab off screen reads as a draft")
assert.match(strip, /aria-label="New Thread here"[^>]*data-add-session="new"/, "a plain Thread's + makes a new Thread in its place, and says so")
assert.doesNotMatch(strip, /aria-haspopup="menu"/, "and opens a new tab directly: Sessions from elsewhere never join a Thread")
assert.doesNotMatch(strip, /data-new/, "tabs painted with their strip do not animate")
assert.match(strip, /aria-label="Archive Codex"/, "a Session tab archives that Session alone")
assert.match(strip, /aria-label="Close New Thread here"/)
assert.doesNotMatch(strip, /data-history/, "a plain Thread has no history tabs")

const alone = renderToStaticMarkup(
  <TooltipProvider>
    <div role="tablist">
      <SessionTabList tabs={tabs.filter((tab) => tab.id !== second)} here={{ thread, session: first }} paneId="main" agentActive />
    </div>
  </TooltipProvider>
)
assert.doesNotMatch(alone, /aria-label="Archive /, "a Thread's only Session is archived from its row, as the Thread")
// Renamed, or made an Apex with a name: the lone tab reads it at once, as the Thread's row does.
const { applyThreadTitles } = await import("../src/state/thread-titles")
applyThreadTitles([{ thread, title: "Greeter", source: "user" }])
const renamed = renderToStaticMarkup(
  <TooltipProvider>
    <div role="tablist">
      <SessionTabList tabs={tabs.filter((tab) => tab.id !== second)} here={{ thread, session: first }} paneId="main" agentActive />
    </div>
  </TooltipProvider>
)
assert.match(renamed, />Greeter</, "the lone tab takes the Thread's new name")
assert.doesNotMatch(renamed, />Fix rail flicker</)

/* An Apex: one identity, its newest conversation live, the rest history ---- */

// A plain Thread is one conversation: `+` makes a Thread beside it. An Apex keeps its conversations, and `+` starts a
// new one that leads its Fins from then on (`docs/one-conversation.md`).
assert.equal(draftWords(false).tab, "New Thread here")
assert.equal(draftWords(true).tab, "New conversation")
const live = { ...group, live: SessionIdSchema.parse(second) }
assert.equal(apexHistory(live, first, true), true, "an Apex's earlier conversation is history")
assert.equal(apexHistory(live, second, true), false, "its newest is live")
assert.equal(apexHistory(live, first, false), false, "a Thread that isn't an Apex has no history")
assert.equal(apexHistory(group, first, true), false, "nor does an Apex whose host names no live conversation")
assert.equal(apexHistory(live, undefined, true), false, "nor a draft")
// SAFETY: `threadIsApex` reads only whether the Thread has an entry; the rest of an Apex's profile is never read here.
apexesStore.set((state) => ({ ...state, byThread: { [thread]: { thread, name: "Greeter", createdAt: 1, from: "new", by: "person" } as never } }))
threadGroupsStore.set({ groups: { [thread]: live } })
assert.equal(sessionTabTitle({ kind: "draft", id: draft.id, draft }), "New conversation", "an Apex's draft is a new conversation of it")
const apexStrip = renderToStaticMarkup(
  <TooltipProvider>
    <div role="tablist">
      <SessionTabList tabs={tabs} here={{ thread, session: second }} paneId="main" agentActive />
    </div>
  </TooltipProvider>
)
assert.match(apexStrip, /aria-label="New conversation"[^>]*data-add-session="new"/, "an Apex's + starts a new conversation of it")
assert.match(apexStrip, new RegExp(`data-session-tab="${first}"[^>]*data-history="true"`), "its earlier conversation's tab is history")
assert.doesNotMatch(apexStrip, new RegExp(`data-session-tab="${second}"[^>]*data-history`), "its live one isn't")
threadGroupsStore.set({ groups: {} })
apexesStore.set((state) => ({ ...state, byThread: {} }))

discardSessionDraft(thread)
assert.equal(threadGroupsStore.get().drafts[thread], undefined)
console.log("thread tabs: ok")
