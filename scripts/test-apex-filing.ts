import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import type { LiveSummary } from "@mako/host/contracts/live-conversations"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { filedWords, OFFER_ARM_MS, offerArmed, offerShown } from "../src/lib/apex-offer"
import { acpStore, railAcpStore } from "../src/state/acp-state"
import { apexViewStore, applyThreadParents } from "../src/state/apex-fins"
import { selectAcpPresence } from "../src/state/acp-presence"
import { listLive } from "../src/state/live-recovery"
import { threadsStore } from "../src/state/thread-store"

/**
 * Filing a Thread under an Apex, and taking it back out (`thread-parents`, `PartOfApexLine`): the offer never stands
 * where a click or a send meant for the composer lands, the toast says where a filed Thread went, and Undo puts the
 * Thread back in the list and out of its Fin view at once, with no restart.
 */

// ── The offer: never while a turn runs, nor in a visit the person sent in; its button arms after a moment ──
const thread = "thread-a"
assert.equal(offerShown({ offered: true, thread, running: false, engaged: undefined }), true, "a quiet Thread just opened shows it")
assert.equal(offerShown({ offered: true, thread, running: true, engaged: undefined }), false, "not while a turn runs: a send just made one")
assert.equal(offerShown({ offered: true, thread, running: false, engaged: thread }), false, "nor after that turn, for the rest of the visit")
assert.equal(offerShown({ offered: true, thread, running: false, engaged: "thread-b" }), true, "a send in another Thread says nothing of this one")
assert.equal(offerShown({ offered: false, thread, running: false, engaged: undefined }), false)
assert.equal(offerShown({ offered: true, thread: undefined, running: false, engaged: undefined }), false, "a draft has no Thread to file")
const shownAt = 1_000_000
assert.equal(offerArmed(undefined, shownAt), false, "not yet on screen")
assert.equal(offerArmed(shownAt, shownAt + 120), false, "a click meant for what stood there before lands on nothing")
assert.equal(offerArmed(shownAt, shownAt + OFFER_ARM_MS - 1), false)
assert.equal(offerArmed(shownAt, shownAt + OFFER_ARM_MS), true, "it files once the line has stood still a moment")
assert.deepEqual(filedWords("Rover sim demo video"), {
  title: "Filed under Rover sim demo video",
  description: "It's one of Rover sim demo video's Fins now: open Rover sim demo video to find it.",
}, "the toast says where it went and where to find it")

// ── Undo: the Thread's row, its open conversation and its Fin view follow at once ──
const apexThread = ThreadIdSchema.parse(randomUUID())
const apexSession = SessionIdSchema.parse(randomUUID())
const filed = ThreadIdSchema.parse(randomUUID())
const filedSession = SessionIdSchema.parse(randomUUID())
const summary = (id: string, fields: Partial<LiveSummary>): LiveSummary => ({
  session: { id, harness: "claude", cwd: "/Users/someone/project", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] },
  revision: 1,
  createdAt: Date.parse("2026-12-20T09:00:00Z"),
  threadPath: `/Users/someone/.claude/projects/p/${id}.jsonl`,
  ...fields,
})
const parent = { thread: apexThread, session: apexSession }
acpStore.set({ activeKey: "filed", conversations: {} })
listLive([summary("apex", { threadId: apexThread, sessionId: apexSession }), summary("filed", { threadId: filed, sessionId: filedSession, parent })])
threadsStore.set((state) => ({ ...state, threads: [{ path: "/Users/someone/.claude/projects/p/filed.jsonl", harness: "claude", nativeId: "filed", title: "Write the launch copy", threadId: filed, parent }] }))
apexViewStore.set({ open: { apex: apexThread, apexTitle: "Rover sim demo video", child: filed, shown: true } })
const presence = () => selectAcpPresence(railAcpStore.get()).find((each) => each.key === "filed")
assert.equal(presence()?.apex, apexThread, "filed: shown inside its Apex, never as a row of its own")

applyThreadParents([{ thread: filed, parent: null }])
assert.equal(acpStore.get().conversations.filed?.parent, undefined, "Undo: its conversation names no Apex")
assert.equal(presence()?.apex, undefined, "so the list shows it as a Thread of its own again")
assert.equal(threadsStore.get().threads[0]?.parent, undefined, "and its saved row says so too")
assert.equal(apexViewStore.get().open, null, "its way back to the Apex goes: it stays open, as its own Thread")

// Filed again (by hand, or another window's Undo undone): inside the Apex again, everywhere at once.
applyThreadParents([{ thread: filed, parent }])
assert.deepEqual(acpStore.get().conversations.filed?.parent, parent)
assert.equal(presence()?.apex, apexThread)
assert.deepEqual(threadsStore.get().threads[0]?.parent, parent)
const before = acpStore.get().conversations
applyThreadParents([{ thread: filed, parent }])
assert.equal(acpStore.get().conversations, before, "said again, nothing moves")

console.log("apex filing: the offer never stands where a send or a click lands, the toast says where it went, and Undo puts it back in the list at once")
