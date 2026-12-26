// A window asked to open a conversation it doesn't list yet (another device's, on a slow link, listed here seconds
// after its owner reported it) opens it once the listing names it: the one it last showed at its first start, a
// reload's, one a notification or a link names, and one the menu bar names, past the 8 s it used to give up after.
// Unless the person did anything meanwhile: opened anything, a pane included, even if they came back; changed what's on
// screen without an open (started a Thread, closed a tab, opened a shared link, a fork, a Fin in its Apex); or typed or
// sent. Then the screen stays theirs.
import assert from "node:assert/strict"
import { mock } from "node:test"
import { setImmediate as tick, setTimeout as sleep } from "node:timers/promises"
import { toast } from "sonner"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { LiveHistoryRead } from "@mako/host/contracts/live-history"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import type { ThreadRef } from "../src/lib/types"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { auditId, auditSnapshot } from "./performance-audit-fixtures"

/** A browser's storage, kept in memory. */
function storage(): Storage {
  const kept = new Map<string, string>()
  return {
    get length() { return kept.size },
    key: (index) => [...kept.keys()][index] ?? null,
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
    clear: () => kept.clear(),
  }
}
const local = storage()
const perWindow = storage()
const page = { addEventListener: () => {}, removeEventListener: () => {}, visibilityState: "visible", hasFocus: () => true }
Object.defineProperty(globalThis, "window", { value: { addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true }, configurable: true })
Object.assign(globalThis, { document: page, localStorage: local, sessionStorage: perWindow, requestAnimationFrame: (run: () => void) => setTimeout(run, 16), cancelAnimationFrame: clearTimeout })
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { getMako } = await import("../src/lib/bridge")
const { acpStore } = await import("../src/state/acp-state")
const { acp } = await import("../src/state/acp")
const { hydrateLiveSummaries, listLive } = await import("../src/state/live-recovery")
const { installNotificationEnvironment, notificationsStore, openSubjectId } = await import("../src/state/notifications")
const { openWhenListed, heldOpen } = await import("../src/state/open-when-listed")
const { automationsPane, inboxView, inboxViewStore } = await import("../src/state/inbox-view")
const { openNotificationSubject } = await import("../src/state/notification-open")
const { actions, store } = await import("../src/state/session")
const { tabsStore } = await import("../src/state/tabs")
const { viewer, viewerStore } = await import("../src/state/viewer")
const { closeWorkbenchPane, focusWorkbenchPane, openInPane, tabFor, watchSessionPanes } = await import("../src/state/session-panes")
const { threadsStore } = await import("../src/state/thread-store")
const { asWindow, windowChanging, personNow, WINDOW } = await import("../src/state/screen-origin")
const { threads, applyThreads, applyThreadRef } = await import("../src/state/threads")
const { threadGroupsStore } = await import("../src/state/thread-groups")
installMockBridge()
mock.method(toast, "error", () => "fixture")
mock.method(toast, "info", () => "fixture")
mock.method(console, "warn", () => {})

/** Another device's conversation, which this window lists only once `listed` names it. */
const owners = new Map<string, LiveSnapshot>()
const listed = new Set<string>()
function elsewhere(n: number): LiveSnapshot {
  const snapshot = auditSnapshot(1, "claude", 256, 512)
  snapshot.session = { ...snapshot.session, id: auditId(7000 + n), status: "ready" }
  snapshot.requests.forEach((request) => { request.status = "completed" })
  const owned = { ...snapshot, elsewhere: "Studio", threadId: auditId(7100 + n), sessionId: auditId(7200 + n) }
  owners.set(owned.session.id, owned)
  return owned
}
const reads: string[] = []
const reader = new LiveHistoryReader()
// The host reads a conversation through the cloud once it lists it; before then it has none.
mock.method(getMako(), "liveRead", (asked: string, input: LiveHistoryRead) => {
  reads.push(asked)
  return reader.read(asked, input, async () => (listed.has(asked) ? owners.get(asked) ?? null : null))
})
function list(owned: LiveSnapshot): void {
  listed.add(owned.session.id)
  listLive([owned])
}
async function settled(): Promise<void> {
  for (let n = 0; n < 20; n++) await tick()
}
function shown(id: string): boolean {
  const held = acpStore.get().conversations[id]
  return acpStore.get().activeKey === id && held?.kind === "live" && held.hydrated === true
}

/**
 * Each check by its name, PASS or FAIL with why; the suite fails if any does. Each starts on a window showing nothing,
 * with nothing covering it and no storage: clearing what's shown writes the window's reload key, so that's cleared after.
 */
const failed: string[] = []
async function test(name: string, check: () => Promise<void>): Promise<void> {
  for (const pane of viewerStore.get().panes.slice(1)) viewer.closePane(personNow(), pane.id)
  threadsStore.set({ viewing: null, opening: null })
  acpStore.set({ activeKey: null })
  inboxViewStore.set({ open: false, automations: false, pulls: false })
  Object.defineProperty(globalThis, "localStorage", { configurable: true, enumerable: true, writable: true, value: local })
  local.clear()
  perWindow.clear()
  try {
    await check()
    console.log(`PASS: ${name}`)
  } catch (error) {
    failed.push(name)
    console.log(`FAIL: ${name}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

await test("a first start opens the conversation it last showed once it's listed", async () => {
  // First start: the conversation the app last showed, not yet listed, opens once it is.
  const own = elsewhere(1)
  local.setItem("mako:last-conversation", own.session.id)
  hydrateLiveSummaries([], { restore: personNow() })
  await settled()
  assert.equal(acpStore.get().activeKey, null, "nothing listed, nothing shown")
  list(own)
  await settled()
  assert.ok(shown(own.session.id), "the conversation the app last showed opens once it's listed")
  assert.ok(reads.includes(own.session.id))
  local.removeItem("mako:last-conversation")
})

await test("a reload opens its conversation once it's listed, though its first read found nothing", async () => {
  // A reload: the conversation the window showed, read before it's listed and not found, opens once it's listed.
  acpStore.set({ activeKey: null })
  const own = elsewhere(2)
  perWindow.setItem("mako:reload-conversation", own.session.id)
  const before = reads.length
  hydrateLiveSummaries([], { restore: personNow() })
  await settled()
  assert.ok(reads.slice(before).includes(own.session.id), "the reload reads it at once")
  assert.equal(acpStore.get().activeKey, null, "unread, it isn't shown")
  list(own)
  await settled()
  assert.ok(shown(own.session.id), "the reload's conversation opens once it's listed")
  perWindow.removeItem("mako:reload-conversation")
})

await test("a reload whose read is slow gives way to the Inbox the person opened while it was read", async () => {
  const own = elsewhere(1251)
  perWindow.setItem("mako:reload-conversation", own.session.id)
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const read = getMako().liveRead.bind(getMako())
  let asked = false
  const slow = mock.method(getMako(), "liveRead", async (...args: Parameters<typeof read>) => (asked = true, await gate, read(...args)))
  try {
    hydrateLiveSummaries([], { restore: personNow() })
    for (let n = 0; !asked && n < 200; n++) await tick()
    assert.ok(asked, "the reload reads its conversation")
    inboxView.open()
    release()
    await settled()
    list(own)
    await settled()
    assert.notEqual(acpStore.get().activeKey, own.session.id, "the reload's conversation doesn't open under the Inbox the person opened")
    assert.equal(inboxViewStore.get().open, true)
  } finally {
    slow.mock.restore()
    perWindow.removeItem("mako:reload-conversation")
  }
})

await test("a conversation listed after the person opened another doesn't take the screen", async () => {
  // A reload whose person opens another conversation before the listing lands keeps what they opened.
  acpStore.set({ activeKey: null })
  const own = elsewhere(3)
  const other = elsewhere(4)
  list(other)
  perWindow.setItem("mako:reload-conversation", own.session.id)
  hydrateLiveSummaries([], { restore: personNow() })
  await settled()
  acp.open(personNow(), other.session.id)
  list(own)
  await settled()
  assert.equal(acpStore.get().activeKey, other.session.id, "the person's own pick stays on screen")
  perWindow.removeItem("mako:reload-conversation")
})

await test("a notification and a link open their conversation once it's listed", async () => {
  // A notification, and a link, naming a conversation the window doesn't list yet open it once it's listed.
  // The desk's environment (`bindNotifications`), but for what opens a notice's subject, which is the window's own.
  const stop = installNotificationEnvironment({
    visibleSubjects: () => new Set(), focused: () => true, now: () => Date.now(), cue: () => {}, toast: () => {}, dismissToast: () => {},
    desktop: async () => true, dismissDesktop: () => {}, badge: () => {}, schedule: () => () => {}, announces: () => true,
    open: (subject) => void openNotificationSubject(subject),
  })
  acpStore.set({ activeKey: null })
  const own = elsewhere(5)
  const subject = { id: `live:${own.session.id}`, target: { kind: "live" as const, key: own.session.id }, title: "Scorecard", agent: "Claude" }
  notificationsStore.set({ items: [{ id: "notice", kind: "finished" as const, subject, body: "", at: Date.now(), seen: false }] })
  openSubjectId(subject.id)
  await settled()
  assert.equal(acpStore.get().activeKey, null)
  list(own)
  await settled()
  assert.ok(shown(own.session.id), "a notification's conversation opens once it's listed")

  acpStore.set({ activeKey: null })
  const linked = elsewhere(6)
  openSubjectId(`live:${linked.session.id}`)
  await settled()
  list(linked)
  await settled()
  assert.ok(shown(linked.session.id), "a link's conversation opens once it's listed")
  stop()
})

await test("a reconnect's listing opens the ask it names", async () => {
  acpStore.set({ activeKey: null })
  const own = elsewhere(8)
  openWhenListed(inboxView.pendingOpen(), own.session.id, "menu-bar", (key, by) => acp.open(by, key))
  listed.add(own.session.id)
  hydrateLiveSummaries([own], "reconnect")
  await settled()
  assert.ok(shown(own.session.id), "the host coming back lists it, and that opens it")
})

await test("a listing of another conversation leaves the ask held", async () => {
  acpStore.set({ activeKey: null })
  const own = elsewhere(9)
  const other = elsewhere(10)
  openWhenListed(inboxView.pendingOpen(), own.session.id, "menu-bar", (key, by) => acp.open(by, key))
  list(other)
  await settled()
  assert.deepEqual(heldOpen(), { id: own.session.id, cause: "menu-bar" }, "still held for its own listing")
  list(own)
  await settled()
  assert.ok(shown(own.session.id))
})

await test("a pane the person opened meanwhile stays open, and the conversation doesn't take the screen", async () => {
  // A notice for a conversation not listed yet; the person turns to Automations before it's listed.
  const stop = installNotificationEnvironment({
    visibleSubjects: () => new Set(), focused: () => true, now: () => Date.now(), cue: () => {}, toast: () => {}, dismissToast: () => {},
    desktop: async () => true, dismissDesktop: () => {}, badge: () => {}, schedule: () => () => {}, announces: () => true,
    open: (subject) => void openNotificationSubject(subject),
  })
  acpStore.set({ activeKey: null })
  const own = elsewhere(11)
  inboxView.open()
  openSubjectId(`live:${own.session.id}`)
  await settled()
  assert.equal(inboxViewStore.get().open, true, "the Inbox stays open until the conversation opens")
  automationsPane.open()
  list(own)
  await settled()
  assert.equal(acpStore.get().activeKey, null, "the listing doesn't swap the conversation in")
  assert.equal(inboxViewStore.get().automations, true, "nor close the pane the person opened")
  automationsPane.close()
  stop()
})

await test("the person going to another conversation and back keeps the screen theirs", async () => {
  // A-B-A: what's on screen when the listing lands is what it was at the ask, but the person moved meanwhile.
  const first = elsewhere(12)
  const second = elsewhere(13)
  const own = elsewhere(14)
  list(first)
  list(second)
  acp.open(personNow(), first.session.id)
  openWhenListed(personNow(), own.session.id, "reload", (key, by) => acp.open(by, key))
  acp.open(personNow(), second.session.id)
  acp.open(personNow(), first.session.id)
  list(own)
  await settled()
  assert.equal(acpStore.get().activeKey, first.session.id, "the person's own pick stays")
})

await test("a notice for a listed conversation doesn't open once the person moved while it was on its way", async () => {
  const stop = installNotificationEnvironment({
    visibleSubjects: () => new Set(), focused: () => true, now: () => Date.now(), cue: () => {}, toast: () => {}, dismissToast: () => {},
    desktop: async () => true, dismissDesktop: () => {}, badge: () => {}, schedule: () => () => {}, announces: () => true,
    open: (subject) => void openNotificationSubject(subject),
  })
  const own = elsewhere(20)
  list(own)
  await settled()
  // The click claims the person's intent before the opener loads; they open Automations before it has.
  openSubjectId(`live:${own.session.id}`)
  automationsPane.open()
  await settled()
  assert.equal(acpStore.get().activeKey, null, "what the person opened since stays")
  automationsPane.close()
  stop()
})

await test("closing the tab on screen counts as the person's move", async () => {
  const first = elsewhere(21)
  const own = elsewhere(22)
  list(first)
  acp.open(personNow(), first.session.id)
  openWhenListed(inboxView.pendingOpen(), own.session.id, "menu-bar", (key, by) => acp.open(by, key))
  const tab = (id: string) => ({ id, title: id, cwd: "/tmp", working: false, streaming: false, unread: false })
  tabsStore.set({ tabs: [tab("tab-1"), tab("tab-2")], activeId: "tab-2" })
  await actions.closeTab("tab-2")
  await settled()
  list(own)
  await settled()
  assert.notEqual(acpStore.get().activeKey, own.session.id, "the held open didn't take the screen after the person closed the tab")
})

await test("a conversation the person activates without an open, as a shared link does, stays theirs", async () => {
  const first = elsewhere(23)
  const second = elsewhere(24)
  const own = elsewhere(25)
  list(first)
  list(second)
  acp.open(personNow(), first.session.id)
  openWhenListed(inboxView.pendingOpen(), own.session.id, "notification", (key, by) => acp.open(by, key))
  // Settings › Account › Shared links activates directly (account-section.tsx).
  acp.activate(personNow(), second.session.id)
  list(own)
  await settled()
  assert.equal(acpStore.get().activeKey, second.session.id)
})

await test("a Thread the person starts from New isn't replaced by the launch's restore", async () => {
  const { beginStart } = await import("../src/state/acp-start")
  // First start: the conversation the app last showed isn't listed yet, and nothing else is: the window shows New.
  const own = elsewhere(26)
  local.setItem("mako:last-conversation", own.session.id)
  hydrateLiveSummaries([], { restore: personNow() })
  await settled()
  assert.deepEqual(heldOpen(), { id: own.session.id, cause: "launch" }, "the launch holds the last-shown conversation")
  // The person types into New and sends: a Thread starts and is on screen.
  const started = beginStart(personNow(), { harness: "claude", cwd: "/tmp/open-when-listed", blocks: [], hiddenUserPrompt: null })
  list(own)
  await settled()
  assert.equal(acpStore.get().activeKey, started.key, "the Thread the person started stays on screen")
})

await test("the person going to another conversation and back without an open still counts", async () => {
  const first = elsewhere(27)
  const second = elsewhere(28)
  const own = elsewhere(29)
  list(first)
  list(second)
  acp.activate(personNow(), first.session.id)
  openWhenListed(inboxView.pendingOpen(), own.session.id, "menu-bar", (key, by) => acp.open(by, key))
  acp.activate(personNow(), second.session.id)
  acp.activate(personNow(), first.session.id)
  list(own)
  await settled()
  assert.equal(acpStore.get().activeKey, first.session.id)
})

await test("typing in the composer, or sending, lets the held ask go", async () => {
  const { noteComposing } = await import("../src/state/prewarm")
  const first = elsewhere(30)
  const own = elsewhere(31)
  const later = elsewhere(32)
  list(first)
  acp.open(personNow(), first.session.id)
  openWhenListed(inboxView.pendingOpen(), own.session.id, "menu-bar", (key, by) => acp.open(by, key))
  noteComposing("hello")
  assert.equal(heldOpen(), undefined, "typing lets it go")
  openWhenListed(inboxView.pendingOpen(), later.session.id, "menu-bar", (key, by) => acp.open(by, key))
  await acp.send(personNow(), "hello")
  assert.equal(heldOpen(), undefined, "sending lets it go")
  list(own)
  list(later)
  await settled()
  assert.equal(acpStore.get().activeKey, first.session.id, "the person stays where they're at work")
})

await test("a fork that opens at once, as a rewind's, stays the person's", async () => {
  const first = elsewhere(33)
  const own = elsewhere(34)
  const fork = elsewhere(35)
  list(first)
  acp.open(personNow(), first.session.id)
  openWhenListed(inboxView.pendingOpen(), own.session.id, "menu-bar", (key, by) => acp.open(by, key))
  mock.method(getMako(), "liveRewind", async () => ({ ...fork, elsewhere: undefined }))
  await acp.rewind(first.session.id, { id: fork.session.id, requestId: auditId(7999), expectedId: first.session.id })
  assert.equal(acpStore.get().activeKey, fork.session.id, "the fork is on screen")
  list(own)
  await settled()
  assert.equal(acpStore.get().activeKey, fork.session.id)
})

await test("opening a Fin in its Apex claims the person's open from the click", async () => {
  const { openFinInApex } = await import("../src/state/apex-fins")
  const { NativeAgentSchema } = await import("@mako/host/contracts/native-agents")
  const first = elsewhere(36)
  const own = elsewhere(37)
  list(first)
  acp.open(personNow(), first.session.id)
  openWhenListed(inboxView.pendingOpen(), own.session.id, "menu-bar", (key, by) => acp.open(by, key))
  // Another device's Fin can take seconds to resolve; what's on screen hasn't changed yet when its ask is listed.
  openFinInApex(auditId(7998), "Apex", NativeAgentSchema.parse({ bindingId: "fin", provider: "claude", observedAt: 1, nativeId: "fin", title: "Fin", state: { kind: "working" } }))
  list(own)
  await settled()
  assert.equal(acpStore.get().activeKey, first.session.id)
})

await test("a restore held at a start leaves an open the person has under way alone", async () => {
  const own = elsewhere(38)
  const theirs = inboxView.pendingOpen()
  local.setItem("mako:last-conversation", own.session.id)
  hydrateLiveSummaries([], { restore: personNow() })
  await settled()
  assert.deepEqual(heldOpen(), { id: own.session.id, cause: "launch" })
  assert.ok(theirs.mine(), "the person's open still stands")
})

await test("an ask the person has left since doesn't hold back the window's restore", async () => {
  const asked = elsewhere(39)
  const own = elsewhere(40)
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  inboxView.open()
  openWhenListed(personNow(), own.session.id, "reload", () => {})
  assert.deepEqual(heldOpen(), { id: own.session.id, cause: "reload" })
})

await test("the scorecard's start measures the held open, and leaves the window's storage as it was", async () => {
  const { restoreAtStart } = await import("./lib/scorecard-restore")
  const desk = (live: LiveSnapshot[]) => ({ personNow, boot: async () => ({ live }), hydrateLiveSummaries, store: acpStore, heldOpen })
  // Made as the owner creates it: not listed yet, so held until the listing names it.
  acpStore.set({ activeKey: null })
  const own = elsewhere(15)
  // Defined by a getter, as Node's own is, so a start that put back a plain value would show.
  Object.defineProperty(globalThis, "localStorage", { configurable: true, enumerable: true, get: () => local })
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  const starting = restoreAtStart(desk([]), own.session.id, 5_000)
  await settled()
  assert.equal(globalThis.localStorage, local, "the app's storage is back as soon as the start has read it")
  assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, "localStorage"), descriptor, "as it was defined")
  assert.equal(globalThis.sessionStorage, perWindow, "and the window's")
  list(own)
  const restored = await starting
  assert.equal(restored.held, true, "the start held it for its listing")
  assert.ok(shown(own.session.id))
  // Listed already: said so, as the other path.
  acpStore.set({ activeKey: null })
  const listedAlready = elsewhere(16)
  list(listedAlready)
  await settled()
  assert.equal((await restoreAtStart(desk([listedAlready]), listedAlready.session.id, 5_000)).held, false)
})

/** A Thread as the window views it, read from its records. */
function viewed(path: string) {
  const ref: ThreadRef = { harness: "claude", nativeId: path, path }
  return { ref, entries: [], pageStart: 0, totalEntries: 0, hasEarlier: false }
}

/** `first` open, with `beside` in a pane beside it, as the person opened it. */
async function besideIt(first: LiveSnapshot, beside: LiveSnapshot): Promise<void> {
  list(first)
  list(beside)
  acp.open(personNow(), first.session.id)
  await settled()
  const tab = tabFor({ thread: beside.threadId!, tab: beside.sessionId! })
  assert.ok(tab && openInPane(personNow(), tab, beside.threadId!, "right"), "opened beside")
  await settled()
}

await test("a pane the person opens beside, with one pane, is their open from the click", async () => {
  const first = elsewhere(301)
  const beside = elsewhere(302)
  const own = elsewhere(303)
  list(first)
  list(beside)
  acp.open(personNow(), first.session.id)
  await settled()
  openWhenListed(inboxView.pendingOpen(), own.session.id, "menu-bar", (key, by) => acp.open(by, key))
  const before = personNow()
  const tab = tabFor({ thread: beside.threadId!, tab: beside.sessionId! })
  assert.ok(tab && openInPane(personNow(), tab, beside.threadId!, "right"), "opened beside")
  assert.equal(before.mine(), false, "it claims the person's open")
  assert.equal(viewerStore.get().panes.length, 2)
  list(own)
  await settled()
  assert.equal(acpStore.get().activeKey, first.session.id, "the focused pane keeps the person's conversation")
})

await test("closing the pane beside, or focusing it, is the person's change of screen", async () => {
  const first = elsewhere(304)
  const beside = elsewhere(305)
  await besideIt(first, beside)
  const asked = elsewhere(306)
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  const other = viewerStore.get().panes.find((pane) => pane.id !== viewerStore.get().focusedPaneId)!
  closeWorkbenchPane(personNow(), other.id)
  assert.equal(heldOpen(), undefined, "closing it lets the ask go")
  const third = elsewhere(307)
  await besideIt(first, third)
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  const was = acpStore.get().activeKey
  focusWorkbenchPane(personNow(), viewerStore.get().panes.find((pane) => pane.id !== viewerStore.get().focusedPaneId)!.id)
  await settled()
  assert.notEqual(acpStore.get().activeKey, was, "the click moved the window to the other pane's conversation")
  list(asked)
  await settled()
  assert.notEqual(acpStore.get().activeKey, asked.session.id, "the held ask didn't take the pane the person focused")
})

await test("a Thread coming into view in place of another is the person's change of screen", async () => {
  threadsStore.set({ viewing: viewed("/native/a.jsonl") })
  const asked = elsewhere(308)
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  threadsStore.set({ viewing: viewed("/native/b.jsonl") })
  assert.equal(heldOpen(), undefined)
})

await test("a Thread followed where its record moved is the window's doing, not the person's", async () => {
  const { followMovedThread } = await import("../src/state/thread-viewing")
  threadsStore.set({ viewing: viewed("/native/c.jsonl") })
  const asked = elsewhere(309)
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  followMovedThread("/native/c.jsonl", { harness: "claude", nativeId: "c", path: "/native/moved-c.jsonl" })
  assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" })
})

await test("the window's own changes nest: an inner one ending leaves the outer one the window's", async () => {
  const shownFirst = elsewhere(310)
  list(shownFirst)
  const asked = elsewhere(311)
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  asWindow(() => {
    asWindow(() => undefined)
    acpStore.set({ activeKey: shownFirst.session.id })
  })
  assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "still held")
  // One a store tells of only once its batch ends is still the window's.
  acpStore.batch(() => asWindow(() => acpStore.set({ activeKey: null })))
  assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "still held after a batch")
  acpStore.set({ activeKey: shownFirst.session.id })
  assert.equal(heldOpen(), undefined, "the person's own change lets it go")
  // The person's change a batch hasn't told of yet stays theirs, though the window changes something next.
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  acpStore.batch(() => {
    acpStore.set({ activeKey: null })
    viewer.closePane(WINDOW, "none")
  })
  assert.equal(heldOpen(), undefined, "the person's change before the window's lets it go")
})

await test("a reload's pane beside, put back before its conversation is listed, leaves the reload's open standing", async () => {
  const own = elsewhere(312)
  const beside = elsewhere(313)
  perWindow.setItem("mako:reload-conversation", own.session.id)
  perWindow.setItem("mako:chat-panes", JSON.stringify({ resting: { split: "right", first: false, session: { thread: beside.threadId, tab: beside.sessionId } } }))
  hydrateLiveSummaries([], { restore: personNow() })
  const stop = watchSessionPanes(60_000)
  await settled()
  assert.deepEqual(heldOpen(), { id: own.session.id, cause: "reload" }, "the reload holds its conversation")
  list(beside)
  await settled()
  assert.equal(viewerStore.get().panes.length, 2, "the window put back its pane beside")
  list(own)
  await settled()
  stop()
  assert.ok(shown(own.session.id), `the reload's conversation opens; active ${acpStore.get().activeKey}`)
})

await test("a reload's pane beside listed together with its conversation leaves the reload's open standing", async () => {
  const own = elsewhere(314)
  const beside = elsewhere(315)
  perWindow.setItem("mako:reload-conversation", own.session.id)
  perWindow.setItem("mako:chat-panes", JSON.stringify({ resting: { split: "right", first: false, session: { thread: beside.threadId, tab: beside.sessionId } } }))
  hydrateLiveSummaries([], { restore: personNow() })
  const stop = watchSessionPanes(60_000)
  await settled()
  // The same slow device's, both: one listing names them.
  listed.add(own.session.id)
  listed.add(beside.session.id)
  listLive([beside, own])
  await settled()
  stop()
  assert.equal(viewerStore.get().panes.length, 2, "the window put back its pane beside")
  assert.ok(shown(own.session.id), `the reload's conversation opens; active ${acpStore.get().activeKey}`)
})

await test("the focused Session a reload puts back gives way to an ask held for its listing", async () => {
  const restored = elsewhere(396)
  const asked = elsewhere(397)
  list(restored)
  await settled()
  acpStore.set({ activeKey: null })
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  perWindow.setItem("mako:chat-panes", JSON.stringify({ focused: { thread: restored.threadId, tab: restored.sessionId } }))
  const stop = watchSessionPanes(60_000)
  await settled()
  assert.notEqual(acpStore.get().activeKey, restored.session.id, "the ask fills the focused pane next, so it isn't put back meanwhile")
  list(asked)
  await settled()
  stop()
  assert.ok(shown(asked.session.id), `the person's ask opens; active ${acpStore.get().activeKey}`)
})

await test("a pane beside closed because its Session went is the window's doing", async () => {
  const { unlistLive } = await import("../src/state/live-recovery")
  const stop = watchSessionPanes(60_000)
  const first = elsewhere(398)
  const beside = elsewhere(399)
  await besideIt(first, beside)
  const asked = elsewhere(400)
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  // Its Thread is known, so its Session going off the list is it gone, not still loading.
  const groups = threadGroupsStore.get()
  const loaded = threadsStore.get().loaded
  threadsStore.set({ loaded: true })
  threadGroupsStore.set({ groups: { ...groups.groups, [beside.threadId!]: { id: ThreadIdSchema.parse(beside.threadId), sessions: [] } } })
  unlistLive([beside.session.id])
  await settled()
  const panes = viewerStore.get().panes.length
  stop()
  threadsStore.set({ loaded })
  threadGroupsStore.set(groups)
  assert.equal(panes, 1, "the pane beside went with its Session")
  assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "the ask still stands")
  list(asked)
  await settled()
  assert.ok(shown(asked.session.id), "and opens once listed")
})

await test("the window closing a gone pane beside, while the focused pane still waits for its Session, claims nothing of the person's", async () => {
  const { unlistLive } = await import("../src/state/live-recovery")
  const stop = watchSessionPanes(60_000)
  const first = elsewhere(909)
  const beside = elsewhere(910)
  const pending = elsewhere(911)
  await besideIt(first, beside)
  list(pending)
  await settled()
  // The focused pane is bound to a Session the person picked and still waits for it: nothing is active yet.
  acpStore.set({ activeKey: null })
  const focused = viewerStore.get().focusedPaneId
  viewer.bindPanes(personNow(), { [focused]: { thread: pending.threadId!, tab: pending.sessionId! } }, focused)
  await settled()
  const asked = elsewhere(912)
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  const before = personNow()
  const groups = threadGroupsStore.get()
  const loaded = threadsStore.get().loaded
  threadsStore.set({ loaded: true })
  threadGroupsStore.set({ groups: { ...groups.groups, [beside.threadId!]: { id: ThreadIdSchema.parse(beside.threadId), sessions: [] } } })
  unlistLive([beside.session.id])
  await settled()
  const panes = viewerStore.get().panes.length
  const kept = before.mine()
  list(asked)
  await settled()
  const opened = shown(asked.session.id)
  stop()
  threadsStore.set({ loaded })
  threadGroupsStore.set(groups)
  assert.equal(panes, 1, "the pane beside went")
  assert.equal(kept, true, "showing what's left is the window's: no open of the person's")
  assert.ok(opened, `the held ask opens once listed; active ${acpStore.get().activeKey}`)
})

await test("a pane beside closed because its Session moved to another Thread is the window's doing", async () => {
  const stop = watchSessionPanes(60_000)
  const first = elsewhere(401)
  const beside = elsewhere(402)
  await besideIt(first, beside)
  const asked = elsewhere(403)
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  // The host says the Session now belongs to another Thread: its conversation stays listed, so only the panes' own
  // keeping closes the pane beside.
  const groups = threadGroupsStore.get()
  const loaded = threadsStore.get().loaded
  threadsStore.set({ loaded: true })
  threadGroupsStore.set({
    groups: { ...groups.groups, [beside.threadId!]: { id: ThreadIdSchema.parse(beside.threadId), sessions: [] } },
    threadOf: { ...groups.threadOf, [beside.sessionId!]: auditId(7999) },
  })
  await settled()
  const panes = viewerStore.get().panes.length
  stop()
  threadsStore.set({ loaded })
  threadGroupsStore.set(groups)
  assert.equal(panes, 1, "the pane beside went with its Session")
  assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "the ask still stands")
  list(asked)
  await settled()
  assert.ok(shown(asked.session.id), "and opens once listed")
})

await test("the conversation shown meanwhile going off the list doesn't let the launch's restore go", async () => {
  const { unlistLive } = await import("../src/state/live-recovery")
  const newest = elsewhere(316)
  const own = elsewhere(317)
  local.setItem("mako:last-conversation", own.session.id)
  listed.add(newest.session.id)
  hydrateLiveSummaries([newest], { restore: personNow() })
  await settled()
  assert.equal(acpStore.get().activeKey, newest.session.id, "the window shows what it lists meanwhile")
  // Archived on its own device: this window no longer lists it.
  unlistLive([newest.session.id])
  await settled()
  list(own)
  await settled()
  assert.ok(shown(own.session.id), `the launch's conversation opens; active ${acpStore.get().activeKey}`)
})

async function until(what: string, check: () => boolean, ms = 3_000): Promise<void> {
  const deadline = performance.now() + ms
  while (!check()) {
    if (performance.now() > deadline) assert.fail(`timed out waiting for ${what}`)
    await sleep(10)
  }
}

/** A Thread of this Mac's, read from its record, and the host answering its reads after `ms`. */
function nativeThread(n: number): ThreadRef {
  const path = `/native/held-${n}.jsonl`
  return { harness: "claude", nativeId: `held-${n}`, path, threadId: auditId(9000 + n), sessionId: auditId(9500 + n), updatedAt: new Date().toISOString() }
}
function slowReads(ms: number): () => void {
  const page = async (path: string) => {
    await sleep(ms)
    const ref = threadsStore.get().threads.find((each) => each.path === path)
    return ref ? { ref, entries: [], start: 0, total: 0, hasEarlier: false } : null
  }
  const previews = mock.method(getMako(), "previewThread", page)
  const pages = mock.method(getMako(), "pageThread", page)
  return () => {
    previews.mock.restore()
    pages.mock.restore()
  }
}

await test("an ask made while the reload's focused Thread is read outranks it once that read lands", async () => {
  const ref = nativeThread(1)
  const answered = slowReads(150)
  threadsStore.set({ threads: [ref], loaded: true })
  perWindow.setItem("mako:chat-panes", JSON.stringify({ focused: { thread: ref.threadId, tab: ref.sessionId } }))
  const stop = watchSessionPanes(60_000)
  try {
    await settled()
    // The restore is reading the focused Thread, seconds on a slow link; the person asks the menu bar meanwhile.
    const asked = elsewhere(901)
    openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
    await until("the restore's read landed", () => threadsStore.get().viewing?.ref.path === ref.path)
    assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "the restore landing late doesn't let the ask go")
    list(asked)
    await settled()
    assert.ok(shown(asked.session.id), "the person's ask opens once listed")
  } finally {
    stop()
    answered()
    threadsStore.set({ threads: [], viewing: null, opening: null })
  }
})

await test("an ask made while the person's earlier Thread open is read outranks it once that read lands", async () => {
  const ref = nativeThread(2)
  const answered = slowReads(150)
  threadsStore.set({ threads: [ref], loaded: true })
  try {
    void threads.view(personNow(), ref)
    await settled()
    const asked = elsewhere(902)
    openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
    await until("the Thread's read landed", () => threadsStore.get().viewing?.ref.path === ref.path)
    assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "the older open landing doesn't let the newer ask go")
    list(asked)
    await settled()
    assert.ok(shown(asked.session.id), "the newer ask opens once listed")
  } finally {
    answered()
    threadsStore.set({ threads: [], viewing: null, opening: null })
  }
})

await test("a Thread on screen the window learns is an internal review goes by the window's doing", async () => {
  const ref = nativeThread(7)
  threadsStore.set({ threads: [ref], loaded: true, viewing: { ...viewed(ref.path), ref } })
  const asked = elsewhere(913)
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  applyThreads([{ ...ref, nativeAgent: { kind: "internal-review" } }])
  await settled()
  const viewing = threadsStore.get().viewing?.ref.path ?? null
  const held = heldOpen()
  threadsStore.set({ threads: [], viewing: null, opening: null })
  assert.equal(viewing, null, "the review left the screen")
  assert.deepEqual(held, { id: asked.session.id, cause: "menu-bar" }, "the window's close doesn't let the ask go")
  // The same, told of one Thread alone.
  const one = nativeThread(9)
  threadsStore.set({ threads: [one], loaded: true, viewing: { ...viewed(one.path), ref: one } })
  const again = elsewhere(914)
  openWhenListed(inboxView.pendingOpen(), again.session.id, "menu-bar", (key, by) => acp.open(by, key))
  applyThreadRef({ ...one, nativeAgent: { kind: "internal-review" } })
  await settled()
  const left = threadsStore.get().viewing?.ref.path ?? null
  const still = heldOpen()
  threadsStore.set({ threads: [], viewing: null, opening: null })
  assert.equal(left, null, "the review told of alone left the screen")
  assert.deepEqual(still, { id: again.session.id, cause: "menu-bar" }, "and that close is the window's too")
})

await test("a change the window makes that throws leaves no scope behind: the person's next change counts", async () => {
  const asked = elsewhere(903)
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  assert.throws(() => asWindow(() => asWindow(() => { throw new Error("the window's change failed") })))
  assert.equal(windowChanging(), false, "no change of the window's is under way")
  assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "nothing changed, so it's still held")
  const other = elsewhere(904)
  list(other)
  acpStore.set({ activeKey: other.session.id })
  assert.equal(heldOpen(), undefined, "the person's change after it counts")
})

await test("the person stopping a conversation that's starting lets a held ask go", async () => {
  const { beginStart } = await import("../src/state/acp-start")
  beginStart(personNow(), { harness: "claude", cwd: "/Users/someone/project", blocks: [], hiddenUserPrompt: null })
  openWhenListed(inboxView.pendingOpen(), elsewhere(905).session.id, "menu-bar", (key, by) => acp.open(by, key))
  assert.equal(acp.close(personNow()), true)
  assert.equal(heldOpen(), undefined, "a Stop is the person's")
})

await test("replying, moving, starting a Thread, a Session, a fresh start or a handoff lets a held ask go", async () => {
  const { startNewThread } = await import("../src/state/new-thread-start")
  const { startInThread } = await import("../src/state/thread-sessions")
  const ref = nativeThread(8)
  const draft = { id: auditId(9900), thread: auditId(9901), cwd: "/Users/someone/project", title: "A Thread" }
  const sends = [
    ["a reply", () => threads.reply(personNow(), ref, "go on")],
    ["a move and send", () => threads.moveAndSend(personNow(), ref, "codex", "go on")],
    ["a new Thread", () => startNewThread(personNow(), "claude", "/Users/someone/project", "go", [])],
    ["a Session in a Thread", () => startInThread(personNow(), draft, "claude", { prompt: "go", attachments: [] })],
    // One refused before it starts anything: let go though nothing on screen moves.
    ["a fresh start", () => acp.startFresh(personNow(), "claude", "/Users/someone/project", "go", [], "go", undefined, undefined, false, undefined, false, { device: "" })],
    ["a handoff", () => acp.handoff(personNow(), "codex", "go on")],
  ] as const
  for (const [how, send] of sends) {
    openWhenListed(inboxView.pendingOpen(), elsewhere(906).session.id, "menu-bar", (key, by) => acp.open(by, key))
    // Let go as it's sent, before anything it awaits.
    const sent = send().catch(() => false)
    assert.equal(heldOpen(), undefined, how)
    await sent
    await settled()
  }
})

await test("a steer, a queued message sent now and an interrupt let a held ask go, typed or not", async () => {
  const first = elsewhere(318)
  list(first)
  acp.open(personNow(), first.session.id)
  await settled()
  for (const [how, send] of [["a steer", () => acp.steer(personNow(), "now")], ["a queued message sent now", () => acp.steerQueued(personNow(), "queued")], ["an interrupt", () => acp.interruptWith(personNow(), "stop")]] as const) {
    openWhenListed(inboxView.pendingOpen(), elsewhere(319).session.id, "menu-bar", (key, by) => acp.open(by, key))
    await send().catch(() => false)
    assert.equal(heldOpen(), undefined, how)
  }
})

await test("every way a held ask is let go stops its watching", async () => {
  const { personActed } = await import("../src/state/open-when-listed")
  let live = 0
  const restores: Array<() => void> = []
  for (const store of [acpStore, threadsStore, viewerStore]) {
    const original = store.subscribe
    store.subscribe = (listener) => {
      live += 1
      const stop = original(listener)
      let stopped = false
      return () => {
        if (!stopped) {
          stopped = true
          live -= 1
        }
        stop()
      }
    }
    restores.push(() => { store.subscribe = original })
  }
  try {
    const first = elsewhere(320)
    const second = elsewhere(321)
    list(first)
    list(second)
    acp.open(personNow(), first.session.id)
    await settled()
    const base = live
    for (let n = 0; n < 40; n++) {
      const asked = elsewhere(330 + n)
      openWhenListed(inboxView.pendingOpen(), asked.session.id, n % 2 ? "menu-bar" : "notification", (key, by) => acp.open(by, key))
      const way = n % 4
      if (way === 0) acp.activate(personNow(), n % 8 ? first.session.id : second.session.id)
      else if (way === 1) personActed(personNow())
      else if (way === 2) list(asked)
      // The fourth: replaced by the next ask.
      await settled()
    }
    personActed(personNow())
    assert.equal(live - base, 0, "nothing left watching")
  } finally {
    for (const restore of restores) restore()
  }
})

await test("a rewind that takes a moment isn't overtaken by a held ask listed meanwhile", async () => {
  const first = elsewhere(371)
  const own = elsewhere(372)
  const fork = elsewhere(373)
  list(first)
  acp.open(personNow(), first.session.id)
  await settled()
  openWhenListed(inboxView.pendingOpen(), own.session.id, "menu-bar", (key, by) => acp.open(by, key))
  let answer: (value: LiveSnapshot) => void = () => {}
  const rewinds = mock.method(getMako(), "liveRewind", () => new Promise<LiveSnapshot>((resolve) => { answer = resolve }))
  const rewinding = acp.rewind(first.session.id, { id: fork.session.id, requestId: auditId(7997), expectedId: first.session.id })
  // The fork is on its way over the slow link; the held ask's listing lands first.
  list(own)
  await settled()
  answer({ ...fork, elsewhere: undefined })
  await rewinding
  await settled()
  rewinds.mock.restore()
  assert.equal(acpStore.get().activeKey, fork.session.id, "the person's fork is on screen")
})

await test("a fork that takes a moment: the held ask never takes the screen meanwhile", async () => {
  const first = elsewhere(381)
  const own = elsewhere(382)
  const fork = elsewhere(383)
  list(first)
  acp.open(personNow(), first.session.id)
  await settled()
  openWhenListed(inboxView.pendingOpen(), own.session.id, "menu-bar", (key, by) => acp.open(by, key))
  const seen: Array<string | null> = []
  const stop = acpStore.subscribe(() => {
    const key = acpStore.get().activeKey
    if (seen.at(-1) !== key) seen.push(key)
  })
  let answer: (value: LiveSnapshot) => void = () => {}
  const forks = mock.method(getMako(), "liveFork", () => new Promise<LiveSnapshot>((resolve) => { answer = resolve }))
  const live = acpStore.get().conversations[first.session.id]
  assert.ok(live?.kind === "live")
  const forking = acp.fork({ kind: "run", requestId: auditId(7996) }, "parent", live)
  list(own)
  await settled()
  answer({ ...fork, elsewhere: undefined })
  await forking
  await settled()
  stop()
  forks.mock.restore()
  assert.ok(!seen.includes(own.session.id), "the held ask was never on screen")
  assert.equal(acpStore.get().activeKey, fork.session.id)
})

await test("an ask made while a fork or a rewind is made outranks it: the fork shows meanwhile, and the ask opens once listed", async () => {
  for (const how of ["fork", "rewind"] as const) {
    const n = how === "fork" ? 0 : 10
    const first = elsewhere(921 + n)
    const asked = elsewhere(922 + n)
    const fork = elsewhere(923 + n)
    list(first)
    acp.open(personNow(), first.session.id)
    await settled()
    let answer: (value: LiveSnapshot) => void = () => {}
    const made = () => new Promise<LiveSnapshot>((resolve) => { answer = resolve })
    const slow = how === "fork" ? mock.method(getMako(), "liveFork", made) : mock.method(getMako(), "liveRewind", made)
    const live = acpStore.get().conversations[first.session.id]
    assert.ok(live?.kind === "live")
    const making = how === "fork"
      ? acp.fork({ kind: "run", requestId: auditId(7995 - n) }, "parent", live)
      : acp.rewind(first.session.id, { id: fork.session.id, requestId: auditId(7994 - n), expectedId: first.session.id })
    await settled()
    // Asked after the click, while the fork is on its way: the newer ask.
    openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
    answer({ ...fork, elsewhere: undefined })
    await making
    await settled()
    slow.mock.restore()
    assert.equal(acpStore.get().activeKey, fork.session.id, `${how}: the fork shows while the ask waits`)
    assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, `${how}: its landing doesn't let the newer ask go`)
    list(asked)
    await settled()
    assert.ok(shown(asked.session.id), `${how}: the ask opens once listed`)
  }
})

await test("a Thread the window shows by itself lands as the window's, whenever its read lands", async () => {
  const { openSessionTab } = await import("../src/state/thread-sessions")
  const ref = nativeThread(10)
  const answered = slowReads(100)
  threadsStore.set({ threads: [ref], loaded: true })
  try {
    const asked = elsewhere(941)
    openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
    // What the window shows again (a pane it closed leaving this one, a restore): an ask made before it still stands.
    openSessionTab(WINDOW, { kind: "session", id: ref.sessionId!, ref })
    await until("the Thread read and shown", () => threadsStore.get().viewing?.ref.path === ref.path)
    assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "showing it isn't the person's move")
    list(asked)
    await settled()
    assert.ok(shown(asked.session.id), "the held ask opens once listed")
  } finally {
    answered()
    threadsStore.set({ threads: [], viewing: null, opening: null })
  }
})

await test("a reload of another device's conversation keeps a person's ask that reached the window before its boot", async () => {
  const asked = elsewhere(391)
  const own = elsewhere(392)
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  perWindow.setItem("mako:reload-conversation", own.session.id)
  hydrateLiveSummaries([], { restore: personNow() })
  await settled()
  assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "the person's ask still stands")
  list(asked)
  await settled()
  assert.ok(shown(asked.session.id), `the person's ask opens; active ${acpStore.get().activeKey}`)
})

await test("the scorecard's restore time counts from the start's boot read, as a person waits through it", async () => {
  const { restoreAtStart } = await import("./lib/scorecard-restore")
  const own = elsewhere(395)
  list(own)
  await settled()
  acpStore.set({ activeKey: null })
  const slowBoot = { personNow, boot: async () => (await sleep(80), { live: [own] }), hydrateLiveSummaries, store: acpStore, heldOpen }
  const restored = await restoreAtStart(slowBoot, own.session.id, 5_000)
  assert.ok(restored.ms >= 80, `${restored.ms} ms includes the 80 ms boot`)
})

/** The host names `owner` as the conversation that owns a Thread's record once `release` is called. */
function ownerNamedLate(owner: LiveSnapshot) {
  let answer: () => void = () => {}
  const resolving = mock.method(getMako(), "resolveOwner", async () => {
    await new Promise<void>((resolve) => { answer = resolve })
    return { transport: "attached" as const, provider: owner.session.harness, conversationId: owner.session.id, snapshot: owner }
  })
  return { release: () => answer(), restore: () => resolving.mock.restore() }
}

await test("a Thread's owner named late lands as the open that asked for it: an ask made meanwhile still opens", async () => {
  const { openSessionTab } = await import("../src/state/thread-sessions")
  const wrong: string[] = []
  for (const how of ["the person's open", "the window's restore"] as const) {
    const n = how === "the person's open" ? 0 : 1
    const ref = nativeThread(31 + n)
    const answered = slowReads(30)
    const owner = { ...elsewhere(1001 + 2 * n), elsewhere: undefined, threadPath: ref.path }
    const named = ownerNamedLate(owner)
    threadsStore.set({ threads: [ref], loaded: true })
    const asked = elsewhere(1002 + 2 * n)
    try {
      // The person opens a Thread row the window holds no conversation of, so its owner is asked; then, while that's
      // out, they ask for a conversation not listed yet. A restore is the window's own, with the ask made before it.
      if (how === "the window's restore") openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
      if (how === "the person's open") void threads.view(personNow(), ref)
      else openSessionTab(WINDOW, { kind: "session", id: ref.sessionId!, ref })
      await settled()
      if (how === "the person's open") openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
      named.release()
      await until("the owner taken in", () => acpStore.get().activeKey === owner.session.id)
      await settled()
      assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, `${how}: the owner landing late let the ask go`)
      list(asked)
      await settled()
      assert.ok(shown(asked.session.id), `${how}: the ask opens once listed`)
    } catch (error) {
      wrong.push(error instanceof Error ? error.message.split("\n")[0]! : String(error))
    } finally {
      await sleep(60)
      answered()
      named.restore()
      threadsStore.set({ threads: [], viewing: null, opening: null })
    }
  }
  assert.deepEqual(wrong, [], "each lands as the view that asked for it")
})

await test("the reconnect's reread of an open the outage broke is the window's: an ask held over the outage opens", async () => {
  const { rereadFailedOpening } = await import("../src/state/thread-viewing")
  const ref = nativeThread(33)
  const answered = slowReads(80)
  threadsStore.set({ threads: [ref], loaded: true, viewing: null, opening: { kind: "failed", ref, error: "The host is reconnecting." } })
  try {
    const asked = elsewhere(1005)
    openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
    rereadFailedOpening()
    await until("the reread landed", () => threadsStore.get().viewing?.ref.path === ref.path)
    await settled()
    assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "the window's reread let the ask go")
    list(asked)
    await settled()
    assert.ok(shown(asked.session.id), "the ask opens once listed")
  } finally {
    answered()
    threadsStore.set({ threads: [], viewing: null, opening: null })
  }
})

await test("a fork landing after the person opened another listed conversation leaves the screen theirs", async () => {
  const first = elsewhere(1011), other = elsewhere(1012), fork = elsewhere(1013)
  list(first)
  list(other)
  acp.open(personNow(), first.session.id)
  await settled()
  let answer: (value: LiveSnapshot) => void = () => {}
  const slow = mock.method(getMako(), "liveFork", () => new Promise<LiveSnapshot>((resolve) => { answer = resolve }))
  const live = acpStore.get().conversations[first.session.id]
  assert.ok(live?.kind === "live")
  const making = acp.fork({ kind: "run", requestId: auditId(7981) }, "parent", live)
  await settled()
  acp.open(personNow(), other.session.id)
  await settled()
  answer({ ...fork, elsewhere: undefined })
  const made = await making
  await settled()
  slow.mock.restore()
  assert.equal(made, fork.session.id, "the fork is made")
  assert.equal(acpStore.get().activeKey, other.session.id, "the fork landing replaced what the person opened since")
})

await test("a Thread read before paints at once, and its fresh read lands late, as the open that asked: a newer ask opens", async () => {
  const { rememberThread } = await import("../src/state/thread-viewing")
  const ref = nativeThread(34)
  const answered = slowReads(80)
  threadsStore.set({ threads: [ref], loaded: true })
  rememberThread({ ...viewed(ref.path), ref })
  try {
    void threads.view(personNow(), ref)
    // Asked in the same moment, before the last read paints.
    const asked = elsewhere(1014)
    openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
    await until("the fresh read landed", () => threadsStore.get().viewing?.ref.path === ref.path && !threadsStore.get().opening)
    await settled()
    assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "the last read's paint let the newer ask go")
    list(asked)
    await settled()
    assert.ok(shown(asked.session.id), "the ask opens once listed")
  } finally {
    answered()
    threadsStore.set({ threads: [], viewing: null, opening: null })
  }
})

await test("a Thread with no preview lands with its page, late, as the open that asked: a newer ask opens", async () => {
  const ref = nativeThread(35)
  threadsStore.set({ threads: [ref], loaded: true })
  const previews = mock.method(getMako(), "previewThread", async () => null)
  const pages = mock.method(getMako(), "pageThread", async () => (await sleep(80), { ref, entries: [], start: 0, total: 0, hasEarlier: false }))
  try {
    void threads.view(personNow(), ref)
    await settled()
    const asked = elsewhere(1015)
    openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
    await until("the page landed", () => threadsStore.get().viewing?.ref.path === ref.path)
    await settled()
    assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "the page landing let the newer ask go")
    list(asked)
    await settled()
    assert.ok(shown(asked.session.id), "the ask opens once listed")
  } finally {
    previews.mock.restore()
    pages.mock.restore()
    threadsStore.set({ threads: [], viewing: null, opening: null })
  }
})

await test("a Thread still being read whose record moved is read where it went as the window's: an ask made meanwhile opens", async () => {
  const { followMovedThread } = await import("../src/state/thread-viewing")
  const ref = nativeThread(36)
  const to = { ...ref, path: "/native/moved-36.jsonl" }
  const answered = slowReads(80)
  threadsStore.set({ threads: [ref, to], loaded: true })
  try {
    void threads.view(personNow(), ref)
    await settled()
    const asked = elsewhere(1016)
    openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
    followMovedThread(ref.path, to)
    await until("the moved record's read landed", () => threadsStore.get().viewing?.ref.path === to.path)
    await settled()
    assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "reading it where it went let the ask go")
    list(asked)
    await settled()
    assert.ok(shown(asked.session.id), "the ask opens once listed")
  } finally {
    answered()
    threadsStore.set({ threads: [], viewing: null, opening: null })
  }
})

await test("what the person began before an ask, landing after it, leaves the ask standing: a capture, a tab closed, a version, a search hit", async () => {
  const { showPromptVersion } = await import("../src/state/prompt-versions")
  const { openIndexedThread } = await import("../src/state/thread-index")
  const tab = (id: string) => ({ id, title: id, cwd: "/tmp", working: false, streaming: false, unread: false })
  const cases = [
    ["a move and send", "liveCapture", (n: number) => ({ ...elsewhere(n), elsewhere: undefined }), () => threads.moveAndSend(personNow(), nativeThread(37), "claude", "go on")],
    ["a continue with", "liveCapture", (n: number) => ({ ...elsewhere(n), elsewhere: undefined }), () => threads.continueWith(personNow(), nativeThread(38), "claude", "Claude")],
    ["a tab closed", "closeTab", () => ({ activeId: "tab-1" }), () => {
      tabsStore.set({ tabs: [tab("tab-1"), tab("tab-2")], activeId: "tab-2" })
      return actions.closeTab("tab-2")
    }],
    ["another version of a prompt", "liveSnapshot", (n: number) => ({ ...elsewhere(n), elsewhere: undefined }), (id: string) => showPromptVersion(id)],
    ["a search hit", "threadIndexOpen", (n: number) => {
      // One this window lists, so it would open.
      const hit = elsewhere(n)
      list(hit)
      return { kind: "conversation" as const, conversation: hit.session.id }
    }, () => openIndexedThread({ thread: auditId(9937) })],
  ] as const
  const wrong: string[] = []
  for (const [i, [how, method, answer, begin]] of cases.entries()) {
    const n = 1021 + 2 * i
    const shownBefore = elsewhere(1041 + i)
    list(shownBefore)
    acp.open(personNow(), shownBefore.session.id)
    await settled()
    const value = answer(n)
    let release: () => void = () => {}
    const slow = mock.method(getMako(), method, () => new Promise((resolve) => { release = () => resolve(value) }))
    const asked = elsewhere(n + 1)
    try {
      const began = Promise.resolve(begin(elsewhere(n).session.id)).catch(() => undefined)
      await settled()
      openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
      release()
      await began
      await settled()
      assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, `${how}: landing after the ask let it go`)
      list(asked)
      await settled()
      assert.ok(shown(asked.session.id), `${how}: the ask opens once listed`)
    } catch (error) {
      wrong.push(error instanceof Error ? error.message : String(error))
    } finally {
      slow.mock.restore()
    }
  }
  assert.deepEqual(wrong, [], "each lands as the window's once the person asked since")
})

await test("each action's late change lands as the origin it took as it began: an ask made meanwhile still opens", async () => {
  const { openRunThread } = await import("../src/state/automations")
  const { historyBrowser } = await import("../src/state/cloud-history")
  const { submitTransfer } = await import("../src/state/live-transfers")
  const here = (snapshot: LiveSnapshot): LiveSnapshot => ({ ...snapshot, elsewhere: undefined })
  const showing = (id: string) => acpStore.get().activeKey === id
  const viewed = (path: string) => [threadsStore.get().viewing?.ref.path, threadsStore.get().opening?.ref.path].includes(path)
  // Each: the bridge call it awaits, held until the ask is made, and whether what it changes late still shows, as the
  // window's (a late open that's only an open doesn't land at all).
  const cases: { how: string; method?: "cloudHistory" | "liveTransfer" | "resolveContinuation" | "liveFork"; answer?: () => object; begin: () => Promise<void>; landed: () => boolean; lands: boolean; before?: () => Promise<void> }[] = []
  {
    const run = elsewhere(1101)
    cases.push({ how: "a run's Thread", begin: () => openRunThread({ thread: { conversation: run.session.id, request: "run" } }), landed: () => showing(run.session.id), lands: false, before: async () => list(run) })
  }
  {
    const ref = nativeThread(61)
    const row = { id: "history-61", session: ref.sessionId!, harness: ref.harness, activity: 0, owner: "someone" }
    cases.push({ how: "a Cloud history row", method: "cloudHistory", answer: () => ({ kind: "local", target: { kind: "native", ref } }), begin: () => historyBrowser.openLocal(row).then(() => undefined), landed: () => viewed(ref.path), lands: false })
  }
  {
    const switched = elsewhere(1103)
    const ref = nativeThread(63)
    cases.push({
      how: "a harness switch", method: "liveTransfer", answer: () => switched,
      // The viewer still shows a Thread over the conversation being switched, which it leaves for the live one.
      before: async () => {
        list(switched)
        acp.open(personNow(), switched.session.id)
        await settled()
        // SAFETY: what's on screen reads only the viewed Thread's path, which is all this view needs to name.
        threadsStore.set({ viewing: { ref } as never })
      },
      begin: () => submitTransfer(personNow(), switched.session.id, { id: crypto.randomUUID(), provider: "codex", text: "", attachments: [] }).then(() => undefined),
      landed: () => !viewed(ref.path), lands: true,
    })
  }
  for (const [n, how] of [[1105, "an attached open"], [1107, "an attached reply"]] as const) {
    const attached = here(elsewhere(n))
    const ref = nativeThread(n - 1040)
    cases.push({
      how, method: "resolveContinuation", answer: () => ({ transport: "attached", conversationId: attached.session.id, snapshot: attached }),
      begin: () => (how === "an attached open" ? acp.openInteractive(personNow(), ref) : acp.resumeAndSend(personNow(), ref, "go on")).then(() => undefined),
      landed: () => showing(attached.session.id), lands: true,
    })
  }
  {
    const captured = here(elsewhere(1109))
    const fork = here(elsewhere(1110))
    const ref = nativeThread(69)
    cases.push({
      how: "a fork at a message", method: "liveFork", answer: () => fork,
      before: async () => void mock.method(getMako(), "liveCapture", async () => captured),
      begin: () => threads.forkAt(personNow(), ref, { index: 0 }, "claude").then(() => undefined),
      landed: () => showing(fork.session.id), lands: true,
    })
  }
  const wrong: string[] = []
  for (const [i, { how, method, answer, begin, landed, lands, before }] of cases.entries()) {
    const shownBefore = elsewhere(1121 + i)
    list(shownBefore)
    acp.open(personNow(), shownBefore.session.id)
    await settled()
    await before?.()
    let release: (() => void) | undefined
    const slow = method ? mock.method(getMako(), method, () => new Promise((resolve) => { release = () => resolve(answer?.()) })) : undefined
    const asked = elsewhere(1141 + i)
    try {
      // The ask comes as the action awaits what it asked of the host, before what it began lands.
      const began = begin().catch(() => undefined)
      for (let n = 0; method && !release && n < 200; n++) await tick()
      if (method && !release) throw new Error(`${how}: never asked the host (${method})`)
      openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
      release?.()
      await began
      await settled()
      assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, `${how}: landing after the ask let it go`)
      assert.equal(landed(), lands, lands ? `${how}: what it changes shows, as the window's` : `${how}: an open made after the ask doesn't land`)
      list(asked)
      await settled()
      assert.ok(shown(asked.session.id), `${how}: the ask opens once listed`)
    } catch (error) {
      wrong.push(error instanceof Error ? error.message : String(error))
    } finally {
      slow?.mock.restore()
    }
  }
  assert.deepEqual(wrong, [], "each lands as the origin it took as it began")
  // With nothing asked meanwhile, a run's Thread opens as the person's: an ask made before they pressed goes, as it
  // would stay held over what they chose had the Thread opened as the window's.
  const before = elsewhere(1162)
  openWhenListed(inboxView.pendingOpen(), before.session.id, "menu-bar", (key, by) => acp.open(by, key))
  const run = elsewhere(1161)
  list(run)
  await openRunThread({ thread: { conversation: run.session.id, request: "run" } })
  await settled()
  assert.ok(showing(run.session.id), "a run's Thread opens when nothing was asked meanwhile")
  assert.equal(heldOpen(), undefined, "the run's Thread opened as the person's press, so the ask made before it goes")
})

await test("a plan's build that sends once it's claimed, after an ask, leaves the ask standing", async () => {
  const { buildPlan } = await import("../src/state/plan-mode")
  const { proposedPlanBlock } = await import("@mako/sessions/content")
  const claim = getMako().claimPlanBuild.bind(getMako())
  const wrong: string[] = []
  for (const how of ["in its conversation", "in its Thread"] as const) {
    const n = how === "in its conversation" ? 1051 : 1053
    const source = elsewhere(n)
    list(source)
    acp.open(personNow(), source.session.id)
    await settled()
    const ref = nativeThread(40 + n - 1051)
    if (how === "in its Thread") threadsStore.set({ threads: [ref], loaded: true })
    const plan = proposedPlanBlock(`plan-${n}`, "Do the thing.")
    assert.ok(plan)
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const slow = mock.method(getMako(), "claimPlanBuild", async (...args: Parameters<typeof claim>) => (await gate, claim(...args)))
    const asked = elsewhere(n + 1)
    try {
      const building = buildPlan(how === "in its conversation" ? { liveId: source.session.id } : { threadPath: ref.path }, plan).catch(() => undefined)
      await settled()
      openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
      release()
      await building
      await settled()
      assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, `${how}: its request, sent after the ask, let it go`)
    } catch (error) {
      wrong.push(error instanceof Error ? error.message.split("\n")[0]! : String(error))
    } finally {
      slow.mock.restore()
      threadsStore.set({ threads: [], viewing: null, opening: null })
    }
  }
  assert.deepEqual(wrong, [], "each sends as the window's once the person asked since")
})

await test("an open or a covering pane the window makes keeps a held ask, which opens once listed", async () => {
  // The window's own changes (`asWindow`) claim nothing of the person's: an open that moves their intent, as the person's
  // would, dropped the ask though `heldOpen()` still named it.
  const wrong: string[] = []
  for (const [n, how, change] of [
    [2001, "an open", (other: string) => acp.open(personNow(), other)],
    [2003, "a covering pane", () => automationsPane.open()],
    [2005, "an activate", (other: string) => acp.activate(personNow(), other)],
  ] as const) {
    const other = elsewhere(n), asked = elsewhere(n + 1)
    list(other)
    openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
    asWindow(() => change(other.session.id))
    await settled()
    list(asked)
    await settled()
    if (!shown(asked.session.id)) wrong.push(`${how}: the ask didn't open once listed`)
    inboxViewStore.set({ open: false, automations: false, pulls: false })
  }
  assert.deepEqual(wrong, [], "each was the window's, so the ask still opens")
})

await test("a plan built in a new session, its cancel answered after an ask, leaves the ask standing", async () => {
  const { buildPlanInNewSession } = await import("../src/state/plan-mode")
  const { proposedPlanBlock } = await import("@mako/sessions/content")
  const source = elsewhere(2011)
  list(source)
  acp.open(personNow(), source.session.id)
  await settled()
  const live = acpStore.get().conversations[source.session.id]
  assert.ok(live?.kind === "live")
  acpStore.set({ conversations: { ...acpStore.get().conversations, [source.session.id]: { ...live, session: { ...live.session, status: "running" } } } })
  let release: () => void = () => {}
  const slow = mock.method(acp, "cancelConversation", () => new Promise<boolean>((resolve) => { release = () => resolve(true) }))
  const plan = proposedPlanBlock("plan-2011", "Do the thing.")
  assert.ok(plan)
  const asked = elsewhere(2012)
  try {
    const building = buildPlanInNewSession({ liveId: source.session.id }, plan).catch((error: Error) => error.message)
    await settled()
    assert.equal(slow.mock.callCount(), 1, "its running turn was stopped first")
    openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
    release()
    const outcome = await building
    await settled()
    assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, `the new session, shown after the ask, let it go (${String(outcome)})`)
    list(asked)
    await settled()
    assert.ok(shown(asked.session.id), "the ask opens once listed")
  } finally {
    slow.mock.restore()
  }
})

/** A plan build in a new session: its planning conversation `a` running, with `b` another Thread beside it. */
async function planBuild(n: number) {
  const { buildPlanInNewSession } = await import("../src/state/plan-mode")
  const { proposedPlanBlock } = await import("@mako/sessions/content")
  const { proposedPlanReply } = await import("../src/lib/proposed-plan")
  const { draftText } = await import("../src/state/drafts")
  const { sessionDraftKey } = await import("../src/state/thread-groups")
  const a = elsewhere(n)
  const b = elsewhere(n + 1)
  list(a)
  list(b)
  acp.open(personNow(), a.session.id)
  await settled()
  const live = acpStore.get().conversations[a.session.id]
  assert.ok(live?.kind === "live")
  // Planning, in its harness's plan mode, launched at its default.
  const modes = [{ id: "plan", name: "Plan", access: "plan" as const }, { id: "default", name: "Default", access: "ask" as const }]
  acpStore.set({ conversations: { ...acpStore.get().conversations, [a.session.id]: { ...live, session: { ...live.session, status: "running", modes, currentMode: "plan", launchMode: "default" } } } })
  let release: () => void = () => {}
  const stops = mock.method(acp, "cancelConversation", () => new Promise<boolean>((resolve) => { release = () => resolve(true) }))
  const focus = mock.method(window, "dispatchEvent", () => true)
  const plan = proposedPlanBlock(`plan-${n}`, "Do the thing.")
  assert.ok(plan)
  const before = threadGroupsStore.get()
  return {
    a,
    b,
    /** Asks for the build; `during` runs while the stop is under way, seconds on a slow link, before it answers. */
    async build(during: () => Promise<void> = async () => {}) {
      const building = buildPlanInNewSession({ liveId: a.session.id }, plan).catch((error: Error) => error.message)
      await settled()
      assert.deepEqual(stops.mock.calls.map((call) => call.arguments[0]), [a.session.id], "its running turn was stopped first, by its own key")
      await during()
      release()
      assert.equal(await building, undefined, "the build is made")
      await settled()
    },
    /** The draft the build made beside the plan's own Thread, carrying its implementation request. */
    built() {
      const draft = threadGroupsStore.get().drafts[a.threadId!]
      assert.ok(draft, "the build's new tab is beside the plan's own Thread")
      const key = sessionDraftKey(draft)
      assert.ok(key)
      assert.ok(draftText(key).includes(proposedPlanReply(plan, "implement")), "carrying the plan's implementation request")
      assert.deepEqual(draft.access, { harness: a.session.harness, mode: "default" }, "starting where its session left plan mode for, not planning again")
      return draft
    },
    plan,
    stopped: () => stops.mock.callCount(),
    /** Answers a stop asked of it, so nothing waits on one forever. */
    answer: () => release(),
    focused: () => focus.mock.calls.some((call) => call.arguments[0]?.type === "mako:focus-composer"),
    done() {
      stops.mock.restore()
      focus.mock.restore()
      threadGroupsStore.set(before)
    },
  }
}

await test("a plan built in a new session, its cancel answered after the person opened another Thread, goes beside its own Thread and leaves theirs on screen", async () => {
  const { pendingPlan, setPendingPlan } = await import("../src/state/plan-choice")
  const { currentSettingsTarget, newTabSettingsTarget } = await import("../src/state/composer-settings")
  const { openSessionTab } = await import("../src/state/thread-sessions")
  const build = await planBuild(2013)
  const planOn = { kind: "mode", mode: "plan" } as const
  try {
    setPendingPlan(newTabSettingsTarget(build.a.session.harness), planOn)
    await build.build(async () => {
      acp.open(personNow(), build.b.session.id)
      await settled()
    })
    assert.ok(shown(build.b.session.id), "the Thread the person opened stays on screen")
    const { drafts, open } = threadGroupsStore.get()
    assert.equal(drafts[build.b.threadId!], undefined, "nothing is drafted beside the Thread the person opened")
    const draft = build.built()
    assert.notEqual(open, build.a.threadId, "without taking the screen")
    assert.equal(build.focused(), false, "nor the keyboard: the composer the person is at keeps it")
    openSessionTab(personNow(), { kind: "draft", id: "kept", draft })
    await settled()
    assert.equal(threadGroupsStore.get().open, build.a.threadId, "the kept tab opens later")
    const target = currentSettingsTarget()
    assert.equal(target.harness, build.a.session.harness, "on the plan's agent")
    assert.equal(pendingPlan(target), undefined, "out of plan mode")
  } finally {
    build.done()
  }
})

await test("a plan built in a new session with another Thread on screen (its tab kept open there) goes beside its own Thread", async () => {
  const build = await planBuild(2015)
  try {
    acp.open(personNow(), build.b.session.id)
    await settled()
    await build.build()
    assert.equal(threadGroupsStore.get().drafts[build.b.threadId!], undefined, "nothing is drafted beside the Thread on screen")
    build.built()
    assert.equal(threadGroupsStore.get().open, build.a.threadId, "the person asked for it and stayed: it's shown")
    assert.ok(build.focused(), "with its composer focused")
  } finally {
    build.done()
  }
})

await test("a plan built in a new session, the person still on its Thread as the cancel answers, shows the new tab", async () => {
  const build = await planBuild(2017)
  try {
    await build.build()
    build.built()
    assert.equal(threadGroupsStore.get().open, build.a.threadId, "the new tab is on screen")
    assert.ok(build.focused(), "with its composer focused")
  } finally {
    build.done()
  }
})

await test("a plan built in a new session, its cancel answered after the person opened the Inbox, keeps its tab beside its Thread and the Inbox open", async () => {
  const build = await planBuild(2051)
  try {
    // The Inbox moves the person's intent and changes none of what the screen watch reads (the conversation, the
    // Thread viewed, the panes): only the build's origin says they moved.
    await build.build(async () => {
      inboxView.open()
      await settled()
    })
    assert.equal(inboxViewStore.get().open, true, "the Inbox the person opened stays open")
    build.built()
    assert.equal(build.focused(), false, "and the build's composer takes no keyboard")
  } finally {
    build.done()
    inboxViewStore.set({ open: false, automations: false, pulls: false })
  }
})

await test("a plan built in a new session in a window that routes (the web desk) is refused before anything stops or changes", async () => {
  const { windowRoutesStore } = await import("../src/state/window-routes")
  const { startPlanBuild } = await import("../src/components/transcript/plan-state")
  const { planChoiceStore } = await import("../src/state/plan-choice")
  const build = await planBuild(2049)
  const said = mock.method(toast, "error", () => "fixture")
  try {
    const before = { groups: threadGroupsStore.get(), conversation: acpStore.get().conversations[build.a.session.id], choices: planChoiceStore.get() }
    windowRoutesStore.set({ routes: { open: () => {}, newSession: () => true, newThreadIn: () => {}, threadMenu: () => null } })
    const asked = startPlanBuild({ liveId: build.a.session.id }, build.plan, "new")
    await settled()
    assert.equal(build.stopped(), 0, "the planning turn isn't stopped")
    await asked
    assert.deepEqual(said.mock.calls.map((call) => call.arguments), [["The plan was not built", { description: "This window can't open a new session beside it. Build it here instead." }]], "it says so, and what to do instead")
    assert.equal(acpStore.get().conversations[build.a.session.id], before.conversation, "nor its conversation touched")
    assert.equal(threadGroupsStore.get(), before.groups, "no tab is made")
    assert.equal(planChoiceStore.get(), before.choices, "no plan choice changes")
    assert.equal(build.focused(), false, "nor the keyboard moved")
  } finally {
    build.answer()
    windowRoutesStore.set({ routes: null })
    said.mock.restore()
    build.done()
  }
})

await test("a plan built in a new session beside a new tab the person left in plan mode takes that tab out of plan mode", async () => {
  const build = await planBuild(2047)
  try {
    // Pressed + while planning: the tab took the plan mode from the screen, and kept the words typed in it.
    const left = { id: crypto.randomUUID(), thread: build.a.threadId!, cwd: build.a.session.cwd, title: "Planning", access: { harness: build.a.session.harness, mode: "plan" } }
    threadGroupsStore.set({ drafts: { ...threadGroupsStore.get().drafts, [left.thread]: left } })
    await build.build()
    const draft = build.built()
    assert.equal(draft.id, left.id, "the tab the person left is the one reused")
  } finally {
    build.done()
  }
})

await test("a plan built in a new session, its planning session out of plan mode by then, still takes the tab the person left in plan mode out of it", async () => {
  const build = await planBuild(2053)
  try {
    // Pressed + while planning, so the tab took plan mode; the person then turned plan off in the planning session.
    const left = { id: crypto.randomUUID(), thread: build.a.threadId!, cwd: build.a.session.cwd, title: "Planning", access: { harness: build.a.session.harness, mode: "plan" } }
    threadGroupsStore.set({ drafts: { ...threadGroupsStore.get().drafts, [left.thread]: left } })
    const live = acpStore.get().conversations[build.a.session.id]
    assert.ok(live?.kind === "live")
    acpStore.set({ conversations: { ...acpStore.get().conversations, [live.key]: { ...live, session: { ...live.session, currentMode: "default" } } } })
    await build.build()
    const draft = build.built()
    assert.equal(draft.id, left.id, "the tab the person left is the one reused")
  } finally {
    build.done()
  }
})

await test("a plan built in a new session of a conversation replying through another agent starts the tab on that agent, out of plan mode", async () => {
  const build = await planBuild(2055)
  try {
    // The planning session is Claude's, in plan mode; the person chose to reply from an earlier binding on Codex.
    const live = acpStore.get().conversations[build.a.session.id]
    assert.ok(live?.kind === "live")
    const binding = (id: string, provider: string) => ({ id, provider, nativeId: `native-${id}`, path: `/${provider}/${id}`, coveredBlocks: 0, includesBase: true })
    const control = { merges: [], transfers: [], activeBindingId: "own", bindings: [binding("own", live.harness), binding("earlier", "codex")] }
    acpStore.set({ conversations: { ...acpStore.get().conversations, [live.key]: { ...live, control, replyBindingId: "earlier" } } })
    await build.build()
    const draft = threadGroupsStore.get().drafts[build.a.threadId!]
    assert.ok(draft, "the build's new tab is beside the plan's own Thread")
    assert.equal(draft.harness, "codex", "on the agent the conversation replies through, as its composer showed")
    assert.equal(draft.access, undefined, "without the Claude session's plan mode, another agent's")
  } finally {
    build.done()
  }
})

await test("a plan built in a new session, replying through another agent, still takes a kept tab on the planning agent out of its plan mode", async () => {
  const build = await planBuild(2057)
  try {
    const live = acpStore.get().conversations[build.a.session.id]
    assert.ok(live?.kind === "live")
    // Pressed + while Claude planned, and picked Claude in the tab; then the reply went to an earlier Codex binding.
    const left = { id: crypto.randomUUID(), thread: build.a.threadId!, cwd: build.a.session.cwd, title: "Planning", harness: live.harness, access: { harness: live.harness, mode: "plan" } }
    threadGroupsStore.set({ drafts: { ...threadGroupsStore.get().drafts, [left.thread]: left } })
    const binding = (id: string, provider: string) => ({ id, provider, nativeId: `native-${id}`, path: `/${provider}/${id}`, coveredBlocks: 0, includesBase: true })
    const control = { merges: [], transfers: [], activeBindingId: "own", bindings: [binding("own", live.harness), binding("earlier", "codex")] }
    acpStore.set({ conversations: { ...acpStore.get().conversations, [live.key]: { ...live, control, replyBindingId: "earlier" } } })
    await build.build()
    const draft = threadGroupsStore.get().drafts[build.a.threadId!]
    assert.ok(draft)
    assert.equal(draft.id, left.id, "the tab the person left is the one reused")
    assert.equal(draft.harness, live.harness, "on the agent they picked in it")
    assert.notEqual(draft.access?.mode, "plan", "and out of that agent's plan mode, though the reply goes to another")
  } finally {
    build.done()
  }
})

await test("a plan built in a new session, the person moving the screen without an open during the cancel, as a shared link does, keeps what they moved to", async () => {
  const build = await planBuild(2043)
  try {
    // Settings › Account › Shared links activates directly (account-section.tsx): no explicit open moves the intent.
    await build.build(async () => {
      acp.activate(personNow(), build.b.session.id)
      await settled()
    })
    assert.equal(acpStore.get().activeKey, build.b.session.id, "the conversation the person moved to stays on screen")
    build.built()
    assert.notEqual(threadGroupsStore.get().open, build.a.threadId, "the new tab waits without taking the screen")
    assert.equal(build.focused(), false, "nor the keyboard")
  } finally {
    build.done()
  }
})

await test("a plan built in a new session, the person opening another Session of the same Thread during the cancel, keeps that Session on screen", async () => {
  const build = await planBuild(2019)
  const sibling = elsewhere(2041)
  const same = { ...sibling, threadId: build.a.threadId }
  owners.set(same.session.id, same)
  try {
    list(same)
    await build.build(async () => {
      acp.open(personNow(), same.session.id)
      await settled()
    })
    assert.ok(shown(same.session.id), "the Session the person opened stays on screen")
    build.built()
    assert.notEqual(threadGroupsStore.get().open, build.a.threadId, "the new tab waits without taking the screen")
    assert.equal(build.focused(), false, "nor the keyboard")
  } finally {
    build.done()
  }
})

await test("an automation made from a Thread, its draft answered after an ask, leaves the ask standing", async () => {
  const { automationFromThread } = await import("../src/state/automations-view")
  const source = elsewhere(2021)
  list(source)
  acp.open(personNow(), source.session.id)
  await settled()
  const draft = getMako().draftAutomation.bind(getMako())
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const slow = mock.method(getMako(), "draftAutomation", async (id: string) => (await gate, draft(id)))
  const asked = elsewhere(2022)
  try {
    const making = automationFromThread(source.session.id, "Scorecard")
    await settled()
    openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
    release()
    await making
    await settled()
    assert.equal(inboxViewStore.get().automations, true, "its editor opened")
    assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "the editor, opened after the ask, let it go")
    list(asked)
    await settled()
    assert.ok(shown(asked.session.id), "the ask opens once listed")
  } finally {
    slow.mock.restore()
  }
})

await test("a Thread started from an issue, its read answered after the person opened another, leaves them there", async () => {
  const { startThreadFromIssue } = await import("../src/components/pulls/start-from-issue")
  const before = elsewhere(1211)
  list(before)
  acp.open(personNow(), before.session.id)
  await settled()
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const read = getMako().boardIssue.bind(getMako())
  let asked = false
  const slow = mock.method(getMako(), "boardIssue", async (...args: Parameters<typeof read>) => (asked = true, await gate, read(...args)))
  try {
    const issue = { key: "7", repository: "acme/reef", number: 7, title: "Tide tables", state: "open" as const, url: "https://example.com/acme/reef/issues/7", labels: [], createdAt: 1, updatedAt: 1, assigned: false, comments: 0 }
    const going = startThreadFromIssue(issue, "/Users/someone/reef")
    for (let n = 0; !asked && n < 200; n++) await tick()
    assert.ok(asked, "the issue's read began")
    const other = elsewhere(1212)
    list(other)
    acp.open(personNow(), other.session.id)
    await settled()
    const ask = elsewhere(1213)
    openWhenListed(inboxView.pendingOpen(), ask.session.id, "menu-bar", (key, by) => acp.open(by, key))
    const tabs = tabsStore.get().tabs.length
    release()
    await going
    await settled()
    assert.equal(acpStore.get().activeKey, other.session.id, "the person stays on what they opened while GitHub answered")
    assert.equal(tabsStore.get().tabs.length, tabs, "no new Thread opens over it")
    assert.deepEqual(heldOpen(), { id: ask.session.id, cause: "menu-bar" }, "and the ask made meanwhile still stands")
  } finally {
    slow.mock.restore()
  }
})

await test("a Thread started from an issue, its read answered after the person opened the Inbox, keeps the Inbox open", async () => {
  const { startThreadFromIssue } = await import("../src/components/pulls/start-from-issue")
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const read = getMako().boardIssue.bind(getMako())
  let asked = false
  const slow = mock.method(getMako(), "boardIssue", async (...args: Parameters<typeof read>) => (asked = true, await gate, read(...args)))
  try {
    const issue = { key: "8", repository: "acme/reef", number: 8, title: "Reef survey", state: "open" as const, url: "https://example.com/acme/reef/issues/8", labels: [], createdAt: 1, updatedAt: 1, assigned: false, comments: 0 }
    const going = startThreadFromIssue(issue, "/Users/someone/reef")
    for (let n = 0; !asked && n < 200; n++) await tick()
    assert.ok(asked, "the issue's read began")
    inboxView.open()
    const tabs = tabsStore.get().tabs.length
    release()
    await going
    await settled()
    assert.equal(inboxViewStore.get().open, true, "the Inbox the person opened while GitHub answered stays open")
    assert.equal(tabsStore.get().tabs.length, tabs, "and no new Thread opens behind it")
  } finally {
    slow.mock.restore()
    inboxViewStore.set({ open: false, automations: false, pulls: false })
  }
})

await test("a project made on a slow host, after the person opened another, leaves them there", async () => {
  const { createProject } = await import("../src/state/open-project")
  const { claimOpen } = await import("../src/state/screen-origin")
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  let asked = false
  const slow = mock.method(getMako(), "createProject", async ({ path }: { path: string }) => (asked = true, await gate, { path }))
  try {
    const going = createProject(claimOpen(), "/Users/someone/tide", true)
    for (let n = 0; !asked && n < 200; n++) await tick()
    assert.ok(asked, "the host was asked to make it")
    const other = elsewhere(1221)
    list(other)
    acp.open(personNow(), other.session.id)
    await settled()
    const ask = elsewhere(1222)
    openWhenListed(inboxView.pendingOpen(), ask.session.id, "menu-bar", (key, by) => acp.open(by, key))
    const tabs = tabsStore.get().tabs.length
    release()
    assert.equal(await going, undefined, "the project is made")
    await settled()
    assert.equal(acpStore.get().activeKey, other.session.id, "the person stays on what they opened while the host made it")
    assert.equal(tabsStore.get().tabs.length, tabs, "no new Thread opens over it")
    assert.deepEqual(heldOpen(), { id: ask.session.id, cause: "menu-bar" }, "and the ask made meanwhile still stands")
  } finally {
    slow.mock.restore()
  }
})

await test("a failed run's Show, pressed before an ask, opens Automations as the press: the ask still opens", async () => {
  const { noteAutomationRun } = await import("../src/state/automations")
  let press: (() => void) | undefined
  const said = mock.method(toast, "error", (_title: string, options?: { action?: { onClick?: () => void } }) => {
    press = options?.action?.onClick
    return "fixture"
  })
  try {
    noteAutomationRun({ occurrence: "now-1", automation: "triage", project: "/Users/someone/reef", clientKey: "automation:triage:now-1", cause: { kind: "person" }, status: "failed", at: Date.now(), why: "The agent stopped" })
    assert.ok(press, "the failed run's toast offers Show")
    press()
    // The menu bar asks before the view's module is read in: the ask is the newer.
    const ask = elsewhere(1231)
    openWhenListed(inboxView.pendingOpen(), ask.session.id, "menu-bar", (key, by) => acp.open(by, key))
    await settled()
    assert.equal(inboxViewStore.get().automations, true, "Automations opens")
    list(ask)
    await settled()
    assert.ok(shown(ask.session.id), "the ask opens once listed, as Automations opened as the press")
  } finally {
    said.mock.restore()
    mock.method(toast, "error", () => "fixture")
  }
})

await test("a window following its Session onto a branch, after an ask, follows as its own: the ask still opens", async () => {
  const { workspaceMoved } = await import("../src/state/workspace-moves")
  const from = elsewhere(1241)
  list(from)
  acp.open(personNow(), from.session.id)
  await settled()
  const to = elsewhere(1242)
  const read = mock.method(getMako(), "liveSnapshot", async (id: string) => (id === to.session.id ? to : null))
  try {
    const ask = elsewhere(1243)
    openWhenListed(inboxView.pendingOpen(), ask.session.id, "menu-bar", (key, by) => acp.open(by, key))
    await workspaceMoved({ type: "workspace-moved", from: from.session.id, to: to.session.id, changed: 0, told: false, branch: "mako/thread" })
    await settled()
    assert.equal(acpStore.get().activeKey, to.session.id, "the window follows its Session")
    assert.deepEqual(heldOpen(), { id: ask.session.id, cause: "menu-bar" }, "as its own, so the ask still stands")
    list(ask)
    await settled()
    assert.ok(shown(ask.session.id), "and opens once listed")
  } finally {
    read.mock.restore()
  }
})

await test("a start the host answers under another id, after an ask, shows the answer and leaves the ask standing", async () => {
  const { startNewThread } = await import("../src/state/new-thread-start")
  const before = elsewhere(1201)
  list(before)
  acp.open(personNow(), before.session.id)
  await settled()
  let release: () => void = () => {}
  const answer = { ...elsewhere(1202), elsewhere: undefined }
  let asked = false
  const slow = mock.method(getMako(), "liveStart", () => new Promise((resolve) => {
    asked = true
    release = () => resolve(answer)
  }))
  try {
    const sent = startNewThread(personNow(), "claude", "/Users/someone/project", "go", [])
    for (let n = 0; !asked && n < 200; n++) await tick()
    assert.ok(asked, "the start was asked of the host")
    const ask = elsewhere(1203)
    openWhenListed(inboxView.pendingOpen(), ask.session.id, "menu-bar", (key, by) => acp.open(by, key))
    release()
    await sent
    await settled()
    assert.equal(acpStore.get().activeKey, answer.session.id, "the start shows as the conversation the host answered with")
    assert.deepEqual(heldOpen(), { id: ask.session.id, cause: "menu-bar" }, "taking the host's id for the start is the window's, so the ask still stands")
  } finally {
    slow.mock.restore()
  }
})

await test("a message sent to an Apex, taken after an ask, opens the Apex as the window's and leaves the ask standing", async () => {
  const { sendToApex } = await import("../src/state/apex-fins")
  const apex = elsewhere(2031)
  list(apex)
  let release: (sent: boolean) => void = () => {}
  const asked = elsewhere(2032)
  // The person sends: the send is theirs from the click, and slow on a slow link.
  const by = personNow()
  const sending = sendToApex(by, apex.session.id, () => new Promise<boolean>((resolve) => { release = resolve }))
  await settled()
  openWhenListed(inboxView.pendingOpen(), asked.session.id, "menu-bar", (key, by) => acp.open(by, key))
  release(true)
  assert.equal(await sending, true)
  await settled()
  assert.deepEqual(heldOpen(), { id: asked.session.id, cause: "menu-bar" }, "the Apex, opened after the ask, let it go")
  list(asked)
  await settled()
  assert.ok(shown(asked.session.id), "the ask opens once listed")
})

await test("a first start on a slow host gives way to the Inbox the person opened while it booted", async () => {
  const own = elsewhere(1261)
  local.setItem("mako:last-conversation", own.session.id)
  const events = mock.method(getMako(), "onEvent", () => () => {})
  const boot = getMako().boot.bind(getMako())
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  let asked = false
  const slow = mock.method(getMako(), "boot", async () => (asked = true, await gate, boot()))
  try {
    const starting = actions.boot()
    for (let n = 0; !asked && n < 200; n++) await tick()
    assert.ok(asked, "the start asked the host for its boot")
    inboxView.open()
    release()
    const dispose = await starting
    await settled()
    list(own)
    await settled()
    assert.notEqual(acpStore.get().activeKey, own.session.id, "the conversation the app last showed doesn't open under the Inbox the person opened")
    dispose()
  } finally {
    slow.mock.restore()
    events.mock.restore()
  }
})

await test("a reconnect's retry, after the person opened the Inbox, gives way to it as the first try would have", async () => {
  const own = elsewhere(1271)
  local.setItem("mako:last-conversation", own.session.id)
  const boot = getMako().boot.bind(getMako())
  let calls = 0
  const flaky = mock.method(getMako(), "boot", async () => {
    calls += 1
    if (calls === 1) throw new Error("The boot dropped on its way")
    return boot()
  })
  try {
    // The window never got as far as ready, so the boot the host answers puts back what the window last showed.
    store.set({ phase: "booting" })
    await actions.reconnect(personNow())
    assert.equal(calls, 1, "the first try failed, and its retry waits")
    inboxView.open()
    for (let n = 0; calls < 2 && n < 250; n++) await sleep(20)
    assert.equal(calls, 2, "the retry asked the host again")
    await settled()
    assert.equal(store.get().phase, "ready", "and the retry brought the window up")
    list(own)
    await settled()
    assert.notEqual(acpStore.get().activeKey, own.session.id, "the conversation the app last showed doesn't open under the Inbox")
  } finally {
    flaky.mock.restore()
    inboxViewStore.set({ open: false, automations: false, pulls: false })
  }
})

await test("the menu bar opens its conversation once it's listed, past 8 s", async () => {
  // The menu bar names a conversation the window doesn't list for longer than the 8 s it used to wait.
  let receive: (event: HostEvent) => void = () => {}
  mock.method(getMako(), "onEvent", (listener: typeof receive) => {
    receive = listener
    return () => {}
  })
  const dispose = await actions.boot()
  acpStore.set({ activeKey: null })
  const own = elsewhere(7)
  receive({ type: "app-open-conversation", id: own.session.id })
  await sleep(8_500)
  assert.equal(acpStore.get().activeKey, null)
  list(own)
  await settled()
  assert.ok(shown(own.session.id), "the menu bar's conversation opens once it's listed, however long that takes")
  dispose()
})

// The session it booted keeps its own timers; the checks are done.
process.exit(failed.length ? 1 : 0)
