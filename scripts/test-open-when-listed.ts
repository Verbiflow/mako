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
const { actions } = await import("../src/state/session")
const { tabsStore } = await import("../src/state/tabs")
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
  hydrateLiveSummaries([])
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
  hydrateLiveSummaries([])
  await settled()
  assert.ok(reads.slice(before).includes(own.session.id), "the reload reads it at once")
  assert.equal(acpStore.get().activeKey, null, "unread, it isn't shown")
  list(own)
  await settled()
  assert.ok(shown(own.session.id), "the reload's conversation opens once it's listed")
  perWindow.removeItem("mako:reload-conversation")
})

await test("a conversation listed after the person opened another doesn't take the screen", async () => {
  // A reload whose person opens another conversation before the listing lands keeps what they opened.
  acpStore.set({ activeKey: null })
  const own = elsewhere(3)
  const other = elsewhere(4)
  list(other)
  perWindow.setItem("mako:reload-conversation", own.session.id)
  hydrateLiveSummaries([])
  await settled()
  acp.open(other.session.id)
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
  openWhenListed(own.session.id, "menu-bar", (key) => acp.open(key))
  listed.add(own.session.id)
  hydrateLiveSummaries([own], true)
  await settled()
  assert.ok(shown(own.session.id), "the host coming back lists it, and that opens it")
})

await test("a listing of another conversation leaves the ask held", async () => {
  acpStore.set({ activeKey: null })
  const own = elsewhere(9)
  const other = elsewhere(10)
  openWhenListed(own.session.id, "menu-bar", (key) => acp.open(key))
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
  acp.open(first.session.id)
  openWhenListed(own.session.id, "reload", (key) => acp.open(key))
  acp.open(second.session.id)
  acp.open(first.session.id)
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
  acp.open(first.session.id)
  openWhenListed(own.session.id, "menu-bar", (key) => acp.open(key))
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
  acp.open(first.session.id)
  openWhenListed(own.session.id, "notification", (key) => acp.open(key))
  // Settings › Account › Shared links activates directly (account-section.tsx).
  acp.activate(second.session.id)
  list(own)
  await settled()
  assert.equal(acpStore.get().activeKey, second.session.id)
})

await test("a Thread the person starts from New isn't replaced by the launch's restore", async () => {
  const { beginStart } = await import("../src/state/acp-start")
  // First start: the conversation the app last showed isn't listed yet, and nothing else is: the window shows New.
  const own = elsewhere(26)
  local.setItem("mako:last-conversation", own.session.id)
  hydrateLiveSummaries([])
  await settled()
  assert.deepEqual(heldOpen(), { id: own.session.id, cause: "launch" }, "the launch holds the last-shown conversation")
  // The person types into New and sends: a Thread starts and is on screen.
  const started = beginStart({ harness: "claude", cwd: "/tmp/open-when-listed", blocks: [], hiddenUserPrompt: null })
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
  acp.activate(first.session.id)
  openWhenListed(own.session.id, "menu-bar", (key) => acp.open(key))
  acp.activate(second.session.id)
  acp.activate(first.session.id)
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
  acp.open(first.session.id)
  openWhenListed(own.session.id, "menu-bar", (key) => acp.open(key))
  noteComposing("hello")
  assert.equal(heldOpen(), undefined, "typing lets it go")
  openWhenListed(later.session.id, "menu-bar", (key) => acp.open(key))
  await acp.send("hello")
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
  acp.open(first.session.id)
  openWhenListed(own.session.id, "menu-bar", (key) => acp.open(key))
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
  acp.open(first.session.id)
  openWhenListed(own.session.id, "menu-bar", (key) => acp.open(key))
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
  hydrateLiveSummaries([])
  await settled()
  assert.deepEqual(heldOpen(), { id: own.session.id, cause: "launch" })
  assert.ok(theirs(), "the person's open still stands")
})

await test("an ask the person has left since doesn't hold back the window's restore", async () => {
  const asked = elsewhere(39)
  const own = elsewhere(40)
  openWhenListed(asked.session.id, "menu-bar", (key) => acp.open(key))
  inboxView.open()
  openWhenListed(own.session.id, "reload", () => {})
  assert.deepEqual(heldOpen(), { id: own.session.id, cause: "reload" })
})

await test("the scorecard's start measures the held open, and leaves the window's storage as it was", async () => {
  const { restoreAtStart } = await import("./lib/scorecard-restore")
  const desk = (live: LiveSnapshot[]) => ({ boot: async () => ({ live }), hydrateLiveSummaries, store: acpStore, heldOpen })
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
