import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import type { ThreadMarkChange, ThreadMarkEntry } from "@mako/host/contracts/thread-marks"
import type { TidyProposal } from "@mako/host/contracts/tidy"
import { applyThreadMarks } from "@/state/thread-marks"
import { reviewTidy } from "@/state/tidy"

function proposal(): TidyProposal {
  return { thread: randomUUID(), id: randomUUID(), activity: 3, createdAt: 4, reason: "The requested answer was delivered." }
}
const picked = proposal()
const offline = proposal()
const skipped = proposal()
const ignored = proposal()
const stale = proposal()
const offered = [picked, offline, skipped, ignored, stale]
const calls: string[] = []
applyThreadMarks(offered.map(tidy => ({ thread: tidy.thread, status: null, statusAt: null, by: null, unreadAt: null, tidy })))

Object.defineProperty(globalThis, "window", { configurable: true, value: {
  mako: {
    async markThread(operation: string, thread: string, change: ThreadMarkChange): Promise<ThreadMarkEntry> {
      assert.ok(operation)
      assert.equal(change.status, undefined)
      const choice = change.review
      assert.ok(choice)
      calls.push(choice.action + " " + thread)
      if (thread === offline.thread) throw new Error("Offline")
      const done = choice.action === "approve"
      return { thread, ...(done && { doneRequest: randomUUID() }), status: done ? "done" : null, statusAt: done ? 10 : null, by: done ? "person" : null, unreadAt: null }
    },
  },
} })
try {
  const result = await reviewTidy([picked, picked, offline, { ...stale, id: randomUUID() }], "approve", [skipped])
  assert.equal(result.confirmed, 1)
  assert.equal(result.unconfirmed, 2)
  assert.ok(result.unconfirmedIds.has(offline.id))
  assert.ok(!result.unconfirmedIds.has(picked.id))
  assert.equal(await result.undo?.(), 1)
  assert.deepEqual(calls, ["approve " + picked.thread, "approve " + offline.thread, "dismiss " + skipped.thread, "undo " + picked.thread])
} finally {
  Reflect.deleteProperty(globalThis, "window")
}
