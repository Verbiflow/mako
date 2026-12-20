import assert from "node:assert/strict"
import { reloadSelection } from "../src/lib/reload-selection.ts"

/**
 * A window comes back from a reload, a raw one included, on the conversation it showed (`reload-selection.ts`, the
 * selection kept per window under `mako:reload-conversation`); New stays New through every reload. The draft each
 * conversation held comes back from its own key (`test-draft-persistence.ts`).
 */
const saved = new Map<string, string>()
const kept = new Map<string, string>()
const storageOf = (map: Map<string, string>) => ({ getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => map.set(key, value), removeItem: (key: string) => map.delete(key) })
Object.assign(globalThis, { sessionStorage: storageOf(saved), localStorage: storageOf(kept) })
const { acpStore } = await import("../src/state/acp-state.ts")

const harnesses = ["claude", "codex", "cursor", "grok", "opencode", "devin"]
const summaries = harnesses.map((harness, index) => ({ session: { id: `019d0011-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, harness }, createdAt: index + 1 }))

for (const summary of summaries) {
  // Selecting a conversation keeps it for this window's next start, whatever reloads it.
  acpStore.set({ activeKey: summary.session.id })
  const kept = saved.get("mako:reload-conversation")
  assert.equal(kept, summary.session.id, `${summary.session.harness}: its selection is kept`)
  assert.deepEqual(reloadSelection(summaries, kept, null), { kind: "listed", summary }, `${summary.session.harness}: a reload selects it again`)
}

// New conversation: kept as New, and every reload after selects nothing.
acpStore.set({ activeKey: null })
assert.equal(saved.get("mako:reload-conversation"), "new")
assert.equal(reloadSelection(summaries, saved.get("mako:reload-conversation"), null), null, "New stays selected across reloads")
assert.equal(reloadSelection(summaries, "new", null), null, "and again")

// A window's first start selects the newest; one already selected keeps it; one from another host goes by its route.
assert.deepEqual(reloadSelection(summaries, null, null), { kind: "listed", summary: summaries.at(-1) }, "a first start: the newest")
assert.equal(reloadSelection(summaries, summaries[0]!.session.id, summaries[1]!.session.id), null, "something selected already wins")
assert.deepEqual(reloadSelection(summaries, "elsewhere-1", null), { kind: "elsewhere", key: "elsewhere-1" }, "not listed here: restored by its own route")
assert.equal(reloadSelection([], null, null), null, "nothing to select")

// The app's next start opens what it last showed, as the last desk's copy drew it, while the host still lists it.
acpStore.set({ activeKey: summaries[1]!.session.id })
const lastShown = kept.get("mako:last-conversation")
assert.equal(lastShown, summaries[1]!.session.id, "the app keeps what it showed last")
assert.deepEqual(reloadSelection(summaries, null, null, lastShown), { kind: "listed", summary: summaries[1] }, "a first start opens it")
assert.deepEqual(reloadSelection(summaries, summaries[2]!.session.id, null, lastShown), { kind: "listed", summary: summaries[2] }, "a reload keeps its own window's")
assert.deepEqual(reloadSelection(summaries, null, null, "gone-1"), { kind: "listed", summary: summaries.at(-1) }, "one no longer listed: the newest")
assert.equal(reloadSelection(summaries, null, null, "new"), null, "the app last showed New: New")

console.log("Reload selection: every harness's conversation comes back selected after a reload, New stays New, and a start opens what the app last showed")
