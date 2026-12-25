// An ask to open a conversation that reaches the window before its first boot: the menu bar's row, a banner's click or
// a `mako:` link that started the window (electron/client-main.ts sends them just before it answers mako:boot). The
// boot's listing opens it when it names it, and a later listing does when it doesn't; the conversation the app last
// showed, or the newest, never takes its place. Each case boots its own window, so each runs in its own process.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { mock } from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { toast } from "sonner"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { LiveHistoryRead } from "@mako/host/contracts/live-history"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { auditId, auditSnapshot } from "./performance-audit-fixtures"

const CASES = {
  "menu bar, listed at boot": { ask: "menu-bar", atBoot: true },
  "menu bar, listed after boot": { ask: "menu-bar", atBoot: false },
  "banner, listed at boot": { ask: "banner", atBoot: true },
  "link, listed after boot": { ask: "link", atBoot: false },
} as const

const named = process.argv[2]
if (named === undefined) {
  const failed: string[] = []
  for (const name of Object.keys(CASES)) {
    const ran = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), name], { encoding: "utf8", timeout: 60_000 })
    const said = `${ran.stdout}${ran.stderr}`.trim()
    if (ran.status === 0) console.log(`PASS: ${name}`)
    else {
      failed.push(name)
      console.log(`FAIL: ${name}: ${said.split("\n").filter((line) => /Assertion|expected|actual|Error/.test(line)).slice(0, 4).join(" | ") || said.slice(-400)}`)
    }
  }
  process.exit(failed.length ? 1 : 0)
}
const chosen = Object.entries(CASES).find(([name]) => name === named)?.[1]
assert.ok(chosen, `no case named ${named}`)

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
const page = { addEventListener: () => {}, removeEventListener: () => {}, visibilityState: "visible", hasFocus: () => true }
Object.defineProperty(globalThis, "window", { value: { addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true }, configurable: true })
Object.assign(globalThis, { document: page, localStorage: local, sessionStorage: storage(), requestAnimationFrame: (run: () => void) => setTimeout(run, 16), cancelAnimationFrame: clearTimeout })
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { getMako } = await import("../src/lib/bridge")
const { acpStore } = await import("../src/state/acp-state")
const { listLive } = await import("../src/state/live-recovery")
const { installNotificationEnvironment, notificationsStore } = await import("../src/state/notifications")
const { openNotificationSubject } = await import("../src/state/notification-open")
installMockBridge()
mock.method(toast, "error", () => "fixture")
mock.method(toast, "info", () => "fixture")
mock.method(console, "warn", () => {})

function elsewhere(n: number, createdAt: number) {
  const snapshot = auditSnapshot(1, "claude", 256, 512)
  snapshot.session = { ...snapshot.session, id: auditId(7000 + n), status: "ready" }
  snapshot.requests.forEach((request) => { request.status = "completed" })
  return { ...snapshot, createdAt, elsewhere: "Studio", threadId: auditId(7100 + n), sessionId: auditId(7200 + n) }
}
const asked = elsewhere(1, 1)
const newer = elsewhere(2, 2)
const shownLast = elsewhere(3, 3)
// The conversation the app last showed isn't listed at boot either: its launch hold mustn't replace the ask.
local.setItem("mako:last-conversation", shownLast.session.id)
const owners = new Map([asked, newer, shownLast].map((owned) => [owned.session.id, owned]))
const listed = new Set([newer.session.id, ...chosen.atBoot ? [asked.session.id] : []])
const reader = new LiveHistoryReader()
const reads: string[] = []
mock.method(getMako(), "liveRead", (id: string, input: LiveHistoryRead) => {
  reads.push(id)
  return reader.read(id, input, async () => (listed.has(id) ? owners.get(id) ?? null : null))
})
let receive: (event: HostEvent) => void = () => {}
mock.method(getMako(), "onEvent", (listener: typeof receive) => {
  receive = listener
  return () => {}
})
const boot = getMako().boot.bind(getMako())
let answer: () => void = () => {}
const answered = new Promise<void>((resolve) => { answer = resolve })
mock.method(getMako(), "boot", async () => {
  const payload = await boot()
  await answered
  return { ...payload, live: [...listed].map((id) => owners.get(id)!) }
})
// The desk's environment is installed at its first render, before the boot answers (`bindNotifications`).
installNotificationEnvironment({
  visibleSubjects: () => new Set(), focused: () => true, now: () => Date.now(), cue: () => {}, toast: () => {}, dismissToast: () => {},
  desktop: async () => true, dismissDesktop: () => {}, badge: () => {}, schedule: () => () => {}, announces: () => true,
  open: (subject) => void openNotificationSubject(subject),
})
async function settled(): Promise<void> {
  for (let n = 0; n < 40; n++) await tick()
}
function shown(id: string): boolean {
  const held = acpStore.get().conversations[id]
  return acpStore.get().activeKey === id && held?.kind === "live" && held.hydrated === true
}

const { actions } = await import("../src/state/session")
const booting = actions.boot()
await settled()
const subject = `live:${asked.session.id}`
if (chosen.ask === "banner")
  notificationsStore.set({ items: [{ id: "notice", kind: "finished", subject: { id: subject, target: { kind: "live", key: asked.session.id }, title: "Scorecard", agent: "Claude" }, body: "", at: Date.now(), seen: false }] })
// Sent as client-main sends them: just before the boot's answer.
receive(chosen.ask === "menu-bar" ? { type: "app-open-conversation", id: asked.session.id } : { type: "notification-activated", id: "activation", subject })
await settled()
answer()
await booting
await settled()
if (!chosen.atBoot) {
  assert.notEqual(acpStore.get().activeKey, asked.session.id, "not open before it's listed")
  // The one the app last showed is listed first: it doesn't take the ask's place.
  listed.add(shownLast.session.id)
  listLive([...listed].map((id) => owners.get(id)!))
  await settled()
  assert.notEqual(acpStore.get().activeKey, shownLast.session.id, "the launch's own restore doesn't replace the person's ask")
  listed.add(asked.session.id)
  listLive([...listed].map((id) => owners.get(id)!))
  await settled()
}
assert.ok(shown(asked.session.id), `the ask's conversation is shown; shown instead: ${acpStore.get().activeKey}`)
// Named by the boot's listing, it's opened before the start picks anything to show meanwhile, so nothing else is read.
if (chosen.atBoot) assert.deepEqual([...new Set(reads)], [asked.session.id], "only the ask's conversation is read")
process.exit(0)
