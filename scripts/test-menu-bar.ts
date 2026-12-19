import assert from "node:assert/strict"
import type { LifecycleState, LifecycleWork } from "../packages/host/src/contracts/app-lifecycle"
import { lifecycleCommandFor, MENU_BAR_AGENT_ROWS, menuBarEntries, menuBarLook, type MenuBarEntry } from "../electron/menu-bar-menu"
import { MENU_BAR_ICONS } from "../electron/menu-bar-icons"

/**
 * The menu bar item's words and choices (`electron/menu-bar-menu.ts`): what Mako is doing, the agents at work by name
 * (Fins with the Thread that started them), and Open, Restart and Quit Completely, with Option's Restart Now and what
 * each asks the host.
 */

const work = (id: string, title: string, status: LifecycleWork["status"], lead?: string): LifecycleWork => ({
  id, token: id, title, provider: "claude", cwd: "/Users/someone/project", status, stoppable: true,
  ...lead && { lead: { id: `${lead}-id`, title: lead } },
})
const state = (items: LifecycleWork[], operation: LifecycleState["operation"] = { kind: "idle" }): LifecycleState => ({ work: items, revision: "r7", operation })
const labels = (entries: MenuBarEntry[]) => entries.map((entry) => (entry.kind === "separator" ? "---" : entry.label))
type ActionEntry = Extract<MenuBarEntry, { kind: "action" }>
const action = (entries: MenuBarEntry[], name: string): ActionEntry => {
  const found = entries.find((entry): entry is ActionEntry => entry.kind === "action" && entry.action === name)
  assert.ok(found, `the menu has ${name}`)
  return found
}

// Quiet: one line, Open, Restart, Quit.
const quiet = menuBarEntries(state([]), { reachable: true, alt: false })
assert.deepEqual(labels(quiet), ["No agents working", "---", "Open Mako", "Restart Mako", "---", "Quit Mako Completely"])
assert.deepEqual(menuBarLook(state([]), true), { working: false, tooltip: "Mako" })
assert.equal(action(quiet, "quit").accelerator, "Command+Q")

// At work: each agent by name with its state, a Fin with the Thread that started it; the build and a report on its way
// are Mako's own and get no row.
const busy = state([
  work("c1", "Fix the login redirect", "running"),
  work("c2", "Write the tests", "waiting", "Fix the login redirect"),
  work("local-build", "Preparing your update", "finishing"),
  work("notice:post", "Sending a Fin's report", "finishing"),
  work("native:abc", "A CLI session", "running"),
])
const entries = menuBarEntries(busy, { reachable: true, alt: false })
assert.deepEqual(labels(entries), [
  "2 agents working · 1 needs you",
  "Fix the login redirect", "Write the tests", "A CLI session",
  "---", "Open Mako", "Restart Mako When Agents Finish", "---", "Quit Mako Completely",
])
const agents = entries.filter((entry) => entry.kind === "agent")
assert.deepEqual(agents.map((entry) => entry.kind === "agent" && [entry.sublabel, entry.state, entry.opens]), [
  ["Working", "working", true],
  ["Fin of Fix the login redirect · Needs you", "needs-you", true],
  ["Working", "working", false],
])
assert.equal(action(entries, "quit").sublabel, "Turns pause and go on when Mako opens")
assert.deepEqual(menuBarLook(busy, true), { working: true, tooltip: "Mako · 2 agents working · 1 needs you" })
assert.equal(labels(menuBarEntries(state([work("c2", "Write the tests", "waiting")]), { reachable: true, alt: false }))[0], "1 agent needs you")

// Option: a restart that goes now, its turns pausing for the next start.
const alt = menuBarEntries(busy, { reachable: true, alt: true })
assert.ok(labels(alt).includes("Restart Mako Now"))
assert.equal(action(alt, "restart-now").sublabel, "Turns pause and go on after it")
assert.ok(labels(menuBarEntries(state([]), { reachable: true, alt: true })).includes("Restart Mako"), "with nothing at work, Option changes nothing")

// Many agents: the first rows, then the rest behind one line that opens Mako.
const many = state(Array.from({ length: MENU_BAR_AGENT_ROWS + 3 }, (_, index) => work(`c${index}`, `Thread ${index}`, "running")))
const long = menuBarEntries(many, { reachable: true, alt: false })
assert.equal(long.filter((entry) => entry.kind === "agent").length, MENU_BAR_AGENT_ROWS)
assert.ok(labels(long).includes("and 3 more…"))

// A pending restart says so and can be cancelled; while the host leaves, nothing more can be asked of it.
const pending = menuBarEntries(state([work("c1", "Fix the login redirect", "running")], { kind: "waiting", action: "restart" }), { reachable: true, alt: false })
assert.ok(labels(pending).includes("Restarts once agents finish") && labels(pending).includes("Cancel Restart"))
assert.ok(!labels(pending).some((label) => label.startsWith("Restart Mako")))
const leaving = menuBarEntries(state([], { kind: "applying", action: "install" }), { reachable: true, alt: false })
assert.ok(labels(leaving).includes("Installing the update…"))
assert.equal(action(leaving, "quit").enabled, false)

// A host that doesn't answer: Open starts it again, Quit leaves.
assert.deepEqual(labels(menuBarEntries(null, { reachable: false, alt: false })), ["Mako isn't running", "---", "Open Mako", "---", "Quit Mako Completely"])

// What each asks the host: with agents at work, quitting or restarting now stops them as a restart does, so the next
// start continues each turn; with none, it goes at once; Restart waits for them.
assert.deepEqual(lifecycleCommandFor("quit", busy), { kind: "stop", action: "quit", revision: "r7" })
assert.deepEqual(lifecycleCommandFor("quit", state([])), { kind: "wait", action: "quit" })
assert.deepEqual(lifecycleCommandFor("restart-now", busy), { kind: "stop", action: "restart", revision: "r7" })
assert.deepEqual(lifecycleCommandFor("restart", busy), { kind: "wait", action: "restart" })

// A server an agent left running isn't an agent at work: the menu says it's quiet, and its Restart and Quit name the
// server they stop; choosing one is the go-ahead, so neither waits on it.
const serving: LifecycleState = { ...state([]), background: [{ id: "studio", title: "Review Studio", provider: "codex", cwd: "/Users/someone/project", processes: [{ id: "exec-1", label: "Review Studio on port 20053" }], unnamed: 0 }] }
const servingMenu = menuBarEntries(serving, { reachable: true, alt: false })
assert.equal(labels(servingMenu)[0], "No agents working")
assert.equal(action(servingMenu, "restart").sublabel, "Stops Review Studio on port 20053")
assert.equal(action(servingMenu, "quit").sublabel, "Stops Review Studio on port 20053")
assert.deepEqual(lifecycleCommandFor("restart", serving), { kind: "wait", action: "restart", stops: ["studio\0exec-1"] })
assert.deepEqual(lifecycleCommandFor("quit", serving), { kind: "wait", action: "quit", stops: ["studio\0exec-1"] })

// The icon: template PNGs at 1x and 2x, 18 points square, the working one different.
for (const look of ["idle", "working"] as const) {
  const x1 = Buffer.from(MENU_BAR_ICONS[look].x1, "base64")
  const x2 = Buffer.from(MENU_BAR_ICONS[look].x2, "base64")
  assert.equal(x1.readUInt32BE(16), 18)
  assert.equal(x2.readUInt32BE(16), 36)
}
assert.notEqual(MENU_BAR_ICONS.idle.x2, MENU_BAR_ICONS.working.x2)

console.log("Menu bar: what Mako is doing, agents by name (Fins with their Thread, housekeeping left out, the rest behind one line), Open, Restart (waiting, or Now with Option), Quit Completely, a pending operation and its Cancel, a host that's gone, what each asks the host, and its template icons")
