// A window asked to open a conversation it doesn't list yet (another device's, on a slow link, listed here seconds
// after its owner reported it) opens it once the listing names it: the one it last showed at its first start, a
// reload's, one a notification or a link names, and one the menu bar names, past the 8 s it used to give up after.
// Unless the person picked something else meanwhile: then it stays theirs.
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

/** Each check by its name, PASS or FAIL with why; the suite fails if any does. */
const failed: string[] = []
async function test(name: string, check: () => Promise<void>): Promise<void> {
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
  const { openNotificationSubject } = await import("../src/state/notification-open")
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

await test("the menu bar opens its conversation once it's listed, past 8 s", async () => {
  // The menu bar names a conversation the window doesn't list for longer than the 8 s it used to wait.
  let receive: (event: HostEvent) => void = () => {}
  mock.method(getMako(), "onEvent", (listener: typeof receive) => {
    receive = listener
    return () => {}
  })
  const { actions } = await import("../src/state/session")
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
