import assert from "node:assert/strict"
import { test } from "node:test"
import { z } from "zod"
import { offerSettle, pickedForSettle, QUIET_WEEK, railRestStore, restsInRail, settleRows } from "@/state/rail-settle"
import { railResting, restActivity } from "@/state/rail-resting"
import { preferenceScope } from "@/state/preference"
import { threadMarksStore } from "@/state/thread-marks"
import { EMPTY_FOLD } from "@/lib/thread-fold"
import { acpStore } from "@/state/acp-state"
import { listLive } from "@/state/live-recovery"
import type { LiveSummary } from "@mako/host/contracts/live-conversations"
import type { ThreadMarkEntry } from "@mako/host/contracts/thread-marks"

const now = Date.UTC(2026, 11, 28)
const recent = now - QUIET_WEEK + 86400_000
const old = now - QUIET_WEEK - 1

test("a six-day-old Thread can rest early, until its activity changes", () => {
  assert.equal(restsInRail(recent, recent, now), false)
  assert.equal(restsInRail(now - QUIET_WEEK, recent, now), false)
  assert.equal(restsInRail(old, old, now), true)
  const minuteAgo = now - 60_000
  assert.equal(restsInRail(minuteAgo, minuteAgo, now, { activity: minuteAgo, showUntil: 0 }), true)
  const kept = { activity: recent, showUntil: 0 }
  assert.equal(restsInRail(recent, recent, now, kept), true)
  assert.equal(restsInRail(recent, recent + 1, now, kept), false)
  assert.equal(restsInRail(old, old, now, { activity: old, showUntil: now + QUIET_WEEK }), false)
})

test("a fresh prompt or Fin report keeps a formerly quiet row visible while its order is held", () => {
  const key = "held"
  const row = { key, thread: "t", at: new Date(old).toISOString(), row: { path: key, harness: "test", nativeId: key } }
  const choices = new Map([["t", { activity: old, showUntil: 0 }]])
  const current = new Map([[key, { at: now, source: "Last message" as const }]])
  const result = railResting([row], [], {}, now, choices, 40, false,
    item => restActivity(item, acpStore.get(), EMPTY_FOLD, current))
  assert.equal(result.settledKeys, "")
  assert.equal(result.visible.get("t")?.activity, now)
  assert.equal(restsInRail(old, now, now), false)
  assert.equal(restsInRail(old, now - QUIET_WEEK, now), false)
})

test("only visible quiet Threads can change, even across a page boundary", () => {
  const rows = ["pin", "review", "unread", "busy", "rest", "quiet", "next"].map(thread => ({
    key: thread + "-row", thread, at: new Date(recent).toISOString(),
    row: { path: thread + "-row", harness: "test", nativeId: thread },
  }))
  const review: ThreadMarkEntry = { thread: "review", status: "in-review", by: "person", statusAt: now, unreadAt: null }
  const unread: ThreadMarkEntry = { thread: "unread", status: null, by: null, statusAt: null, unreadAt: now }
  const choices = new Map(rows.slice(0, 5).map(row => [row.thread, { activity: recent, showUntil: 0 }]))
  const list = (expanded: boolean) => railResting(rows, ["pin-row"], { review, unread }, now, choices, 5, expanded,
    row => row.thread === "busy" ? undefined : recent)
  assert.equal(list(false).settledKeys, "rest-row\n")
  assert.deepEqual([...list(false).visible.keys()], ["quiet"])
  assert.deepEqual([...list(true).visible.keys()], ["rest", "quiet"])
})

test("the selection cannot settle a replaced row, a newly busy Thread or later activity", () => {
  const settle = { thread: "t", key: "r", activity: recent, settled: false }
  const picked = [{ settle }]
  assert.deepEqual(pickedForSettle(picked, new Map()), [])
  for (const change of [{ key: "other" }, { activity: now }, { settled: true }]) {
    assert.deepEqual(pickedForSettle(picked, new Map([["t", { ...settle, ...change }]])), [])
  }
  assert.deepEqual(pickedForSettle(picked, new Map([["t", settle]])), [settle])
})

test("open Fins, an uncertain device and work in another Session keep the Thread visible", () => {
  const thread = "00000000-0000-4000-8000-000000000001"
  const key = "one"
  const row = { harness: "test", nativeId: "one", path: key, threadId: thread, updatedAt: new Date(old).toISOString() }
  const item = { thread, key, row, at: row.updatedAt }
  const times = new Map<string, never>()
  const summary: LiveSummary = {
    session: { id: "one", harness: "test", cwd: "/repo", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] },
    threadId: thread, threadPath: key, createdAt: old, revision: 1,
  }
  const read = () => restActivity(item, acpStore.get(), EMPTY_FOLD, times)
  listLive([summary])
  assert.equal(read(), old)
  listLive([{ ...summary, hasSessionQuestions: true, revision: ++summary.revision }])
  assert.equal(read(), undefined, "a saved question still needs an answer")
  for (const kind of ["working", "needs", "idle", "failed", "queued"]) {
    const children = { total: 1, working: 0, needs: 0, queued: 0, idle: 0, failed: 0, done: 0, [kind]: 1 }
    listLive([{ ...summary, children, revision: ++summary.revision }])
    assert.equal(read(), undefined, kind)
  }
  const presence = { key: "two", harness: "test", cwd: "/repo", createdAt: old, status: "ready" as const }
  listLive([{ ...summary, revision: ++summary.revision }])
  for (const extra of [{ quietSince: old }, { status: "running" as const }, { waitingOn: "Approval" }]) {
    const members = [{ kind: "native" as const, ref: row, key }, { kind: "live" as const, key: "two", presence: { ...presence, ...extra } }]
    const fold = { ...EMPTY_FOLD, byLead: new Map([[key, { thread, lead: key, members }]]) }
    assert.equal(restActivity(item, acpStore.get(), fold, times), undefined)
  }
})

test("a batch persists only IDs and activity in this account, leaving work status alone", () => {
  const held = new Map<string, string>()
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  const scope = preferenceScope.get()
  const marks = threadMarksStore.get()
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => held.set(key, value),
  } })
  try {
    preferenceScope.set({ localScope: "one", generation: 1 })
    const rows = ["one", "two", "busy"].map(thread => ({ thread, key: "/repo/" + thread, activity: recent, settled: false }))
    const release = offerSettle(new Map(rows.map(row => [row.thread, row])), row => row.thread !== "busy")
    settleRows(rows)
    release()
    assert.equal(threadMarksStore.get(), marks)
    assert.equal(held.size, 1)
    assert.ok(![...held.values()].join("").includes("/repo/"))
    preferenceScope.set({ localScope: "two", generation: 2 })
    assert.equal(railRestStore.get().choices.size, 0)
    preferenceScope.set({ localScope: "one", generation: 3 })
    assert.deepEqual([...railRestStore.get().choices.keys()], ["one", "two"])
  } finally {
    if (before) Object.defineProperty(globalThis, "localStorage", before)
    else Reflect.deleteProperty(globalThis, "localStorage")
    preferenceScope.set(scope)
  }
})

const undoToast = z.object({
  description: z.literal("1 skipped · 2 unconfirmed"),
  action: z.object({ label: z.literal("Undo"), onClick: z.function({ input: [] }) }),
})

test("quiet selection previews only eligible rows and Undo follows confirmed, unchanged marks", async () => {
  const { offerDone } = await import("@/state/rail-done")
  const { selectQuietThreads, offerPick, railSelectionStore, markPickedDone, clearPicked } = await import("@/state/rail-selection")
  const { applyThreadMarks } = await import("@/state/thread-marks")
  const { toast } = await import("sonner")
  const before = Object.getOwnPropertyDescriptor(globalThis, "window")
  const marks = threadMarksStore.get()
  const calls: string[] = []
  const ids = ["ok", "busy", "recent", "read", "review", "failed", "again", "new", "later", "replaced", "replayed", "blocked"]
  const clocks = new Map(ids.map(id => [id, id === "recent" ? Date.now() : 1]))
  clocks.delete("busy")
  const release = offerDone(key => clocks.get(key))
  const clean = ids.map(key => offerPick({ key, thread: key, target: { kind: "live", id: key }, archiveBlocked: key === "blocked" }))
  const done = (thread: string): ThreadMarkEntry => ({ thread, status: "done", by: "person", statusAt: 50, doneRequest: crypto.randomUUID(), unreadAt: null })
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: {
    markThread: async (_id: string, thread: string, change: { status: string | null }) => {
      calls.push(thread)
      if (thread === "failed") throw new Error("Owner unavailable")
      const entry = change.status ? done(thread) : { thread, status: null, by: null, statusAt: null, unreadAt: null }
      applyThreadMarks([entry])
      if (thread === "replayed" && change.status) {
        // The first reply was lost. Replaying that operation reads the newer person's mark.
        const newer = { ...done(thread), statusAt: 200 }
        applyThreadMarks([newer])
        return newer
      }
      return entry
    },
  } } })
  try {
    applyThreadMarks([{ ...done("review"), status: "in-review" }, { ...done("read"), status: null, unreadAt: 1 }])
    assert.equal(selectQuietThreads(ids), "ok")
    assert.deepEqual(railSelectionStore.get().picked.map(row => row.key), ["ok", "failed", "again", "new", "later", "replaced", "replayed"])
    assert.deepEqual(calls, [])
    clocks.set("again", 2)
    await markPickedDone()
    assert.deepEqual(calls, ["ok", "failed", "new", "later", "replaced", "replayed"])
    assert.equal(threadMarksStore.get().byThread.failed, undefined)
    const { action } = undoToast.parse(toast.getHistory().at(-1))
    // Another explicit request can share the first request's millisecond.
    applyThreadMarks([{ ...done("new"), status: "backlog" }, done("replaced")])
    clocks.set("later", 3)
    await action.onClick()
    assert.deepEqual(calls, ["ok", "failed", "new", "later", "replaced", "replayed", "ok"])
    assert.equal(threadMarksStore.get().byThread.replayed?.statusAt, 200)
    assert.equal(threadMarksStore.get().byThread.new?.status, "backlog")
    assert.equal(threadMarksStore.get().byThread.later?.status, "done")
  } finally {
    clearPicked()
    release()
    clean.forEach(drop => drop())
    threadMarksStore.set(marks)
    if (before) Object.defineProperty(globalThis, "window", before)
    else Reflect.deleteProperty(globalThis, "window")
  }
})
