import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import type { SyncFailureView, SyncStatus, SyncTier } from "@mako/host/contracts/sync-status"
import { SyncRailLine, SyncSection } from "@/components/settings/sync-section"
import { TooltipProvider } from "@/components/ui/tooltip"
import { syncStatus, syncStatusStore } from "@/state/sync-status"
import { threadsStore } from "@/state/thread-store"
import { fixtureHarnesses } from "../src/dev/harness-fixtures"
import { dropTags, unescapeMarkup } from "./lib/markup-text"

/**
 * Settings › Devices & sync's Sync and the rail's line (`sync-section.tsx`), rendered from the status the host reads: what of
 * the last 7 days is in the cloud, by tier (working now, today, this week), as it catches up, once it's all there,
 * while it waits for power, and Sessions not synced said in a person's words, the account's own and their correlation
 * IDs kept for each line's menu; a Session this Mac couldn't read offers Read again, which reads it and the status.
 */
threadsStore.set({ descriptors: fixtureHarnesses })
const text = (html: string) => unescapeMarkup(dropTags(html.replace(/<\/(p|div|span|button)>/g, "\n"))).replace(/[ \t]+/g, " ").replace(/\n[ \n]*/g, "\n").trim()
const draw = (status: SyncStatus | undefined, node: "section" | "rail" = "section") => {
  syncStatusStore.set({ status })
  return renderToStaticMarkup(<TooltipProvider>{node === "section" ? <SyncSection /> : <SyncRailLine />}</TooltipProvider>)
}
const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000
const tier = (name: SyncTier["tier"], threads: number, sessions: number, readable: number, whole: number, held = sessions): SyncTier => {
  const inCloud = Math.min(readable, whole)
  return { tier: name, threads, sessions, readable, held, whole, inCloud, threadsInCloud: inCloud === sessions ? threads : Math.floor((threads * inCloud) / sessions) }
}
const whole = [tier("now", 2, 3, 3, 3), tier("day", 9, 14, 14, 14), tier("week", 31, 58, 58, 58)]

// 1. Catching up: the Thread at work and today's are in; this week's and the rest go, the older sessions read first.
let html = draw({ state: "syncing", sessions: 75, tiers: [whole[0]!, whole[1]!, tier("week", 31, 58, 40, 9, 45)], sending: 2, stale: 1, lastSuccessAt: minutesAgo(0.1), failures: [], backfill: { sessions: 5_012, done: 1_880, startedAt: minutesAgo(8) } })
let said = text(html)
assert.match(said, /Threads active in the last 7 days/)
assert.match(said, /Catching up/)
assert.match(said, /Working now\n2 Threads · 3 Sessions\nAll 2 Threads/)
assert.match(said, /Today\n9 Threads · 14 Sessions\nAll 9 Threads/)
assert.match(said, /This week\n31 Threads · 58 Sessions\n4 of 31 Threads/)
assert.match(said, /40 of 58 readable on your other devices · 9 ready to continue anywhere · 13 still being read on this Mac/)
assert.match(said, /Reading this Mac's older sessions into its records: 1,880 of 5,012\./)
assert.match(said, /1 Session changed since its last copy, going up in turn\./)

// 2. All of it in the cloud: a finished backfill isn't said.
html = draw({ state: "synced", sessions: 75, tiers: whole, sending: 0, stale: 0, lastSuccessAt: minutesAgo(0.2), failures: [], backfill: { sessions: 5_012, done: 5_012, startedAt: minutesAgo(40), endedAt: minutesAgo(12) } })
said = text(html)
assert.match(html, /data-sync-state="synced"/)
assert.match(said, /In sync/)
assert.match(said, /This week\n31 Threads · 58 Sessions\nAll 31 Threads/)
assert.match(said, /Last sent just now\./)
assert.doesNotMatch(said, /Reading this Mac's older sessions/, "a finished backfill isn't said")
assert.equal(draw({ state: "synced", sessions: 75, tiers: whole, sending: 0, stale: 0, failures: [] }, "rail"), "", "the rail says nothing while sync is well")

// 3. On a low battery: catching up waits, the Thread at work still goes.
said = text(draw({ state: "paused", sessions: 75, tiers: [whole[0]!, whole[1]!, tier("week", 31, 58, 41, 12, 50)], sending: 0, stale: 2, lastSuccessAt: minutesAgo(3), failures: [] }))
assert.match(said, /Waiting for power/)
assert.match(said, /Catching up waits while this Mac is on a low battery or in Low Power Mode; the Thread you're working in still goes up\./)
assert.match(said, /2 Sessions changed since their last copy, going up in turn\./)

// 4. Sessions not synced, as the sync daemon says, the longest failing first: the rail says how many and what kept the
// first out in a person's words; Settings says each, by the title its host lists or else by its harness, with what Mako
// does next, the account's words and correlation ID left for the line's menu.
const refused: SyncFailureView = { at: minutesAgo(5), since: minutesAgo(40), harness: "claude", nativeId: "8d0c3a1e", title: "Fix the login race in the session store", kind: "refused", message: "The account refused one chunk of this Session: The pack was refused (PUT /chunks answered 400, correlation 0a9b8c7d-6e5f)", correlationId: "0a9b8c7d-6e5f" }
const unreachable: SyncFailureView = { at: minutesAgo(2), since: minutesAgo(12), harness: "codex", nativeId: "019a2b7c", kind: "unreachable", message: "The archive's storage couldn't be read (POST /sessions/with-chunks answered 503, correlation 6f1c2d3e)", correlationId: "6f1c2d3e" }
const failing = (failures: SyncFailureView[]): SyncStatus => ({ state: "failing", sessions: 75, tiers: [whole[0]!, whole[1]!, tier("week", 31, 58, 57, 50)], sending: 1, stale: 0, lastSuccessAt: minutesAgo(6), failures, retrying: 1 })
let rail = draw(failing([refused, unreachable]), "rail")
assert.match(rail, /data-sync-rail="2"/)
assert.match(text(rail), /2 Sessions not synced\nThe account turned down part of it · since .+\nWhy/)
assert.doesNotMatch(rail, /correlation|PUT \/chunks/, "the rail speaks the person's words, not the gateway's")
html = draw(failing([refused, unreachable]))
let failures = text(/<div role="status"[^]*$/.exec(html)?.[0] ?? "")
assert.match(failures, /2 Sessions aren't synced/)
assert.match(failures, /“Fix the login race in the session store” in Claude Code\nThe account turned down part of it · since .+\. Mako sends it again on its own, less often each time\./, "named by the title its host lists")
assert.match(failures, /A Codex session\nMako can't reach the account · since /, "one with no title anywhere, by its harness")
assert.doesNotMatch(failures, /0a9b8c7d|Copy details/, "the account's words wait in each line's menu")
assert.match(html, /data-sync-failure-menu/)
assert.doesNotMatch(html, /data-sync-read-again/, "nothing to press for a Session Mako sends again on its own")
// A title the rail lists stands in for one the host doesn't send.
threadsStore.set({ threads: [{ harness: "codex", nativeId: "019a2b7c", path: "/Users/you/.codex/019a2b7c.jsonl", cwd: "/Users/you/api", updatedAt: new Date().toISOString(), title: "Wire the importer" }] })
assert.match(text(draw(failing([refused, unreachable]))), /“Wire the importer” in Codex/)
threadsStore.set({ threads: [] })

// One Session not synced: the rail and Settings name it.
rail = draw(failing([refused]), "rail")
assert.match(text(rail), /“Fix the login race in the session store”\nisn't synced\nClaude Code · The account turned down part of it · since /)
failures = text(/<div role="status"[^]*$/.exec(draw(failing([refused])))?.[0] ?? "")
assert.match(failures, /“Fix the login race in the session store” in Claude Code isn't synced/)
assert.doesNotMatch(failures, /Sessions aren't synced/)

// 5. A Session this Mac couldn't read into its records: one quiet line with the one action that fixes it, which reads it
// and the status again, leaving nothing said once it reads.
const unread: SyncStatus = {
  state: "failing", sessions: 75, tiers: [whole[0]!, tier("day", 9, 14, 14, 13, 13), whole[2]!], sending: 0, stale: 0, lastSuccessAt: minutesAgo(6),
  failures: [{ at: minutesAgo(1), since: minutesAgo(60 * 20), harness: "antigravity", nativeId: "5e6f7a8b", title: "Trace the nightly import job", kind: "unread", message: "Mako couldn't read this Session into its records" }],
}
html = draw(unread)
failures = text(/<div role="status"[^]*$/.exec(html)?.[0] ?? "")
assert.match(failures, /“Trace the nightly import job” in Antigravity isn't synced/)
assert.match(failures, /Mako couldn't read it on this Mac · since .+\. Mako tries again on its own/)
assert.doesNotMatch(failures, /next change/, "no promise that waits on the person")
assert.match(html, /data-sync-read-again/)
const asked: Array<[string, string]> = []
Object.assign(globalThis, {
  window: {
    mako: {
      syncReadAgain: async (harness: string, nativeId: string) => (asked.push([harness, nativeId]), true),
      syncStatus: async (): Promise<SyncStatus> => ({ state: "synced", sessions: 75, tiers: whole, sending: 0, stale: 0, lastSuccessAt: Date.now(), failures: [] }),
    },
  },
})
assert.equal(await syncStatus.readAgain("antigravity", "5e6f7a8b"), true)
assert.deepEqual(asked, [["antigravity", "5e6f7a8b"]])
html = renderToStaticMarkup(<TooltipProvider><SyncSection /></TooltipProvider>)
assert.match(html, /data-sync-state="synced"/)
assert.doesNotMatch(html, /data-sync-failures/, "read again, and in sync")

// 6. Before the host has read it, and with no cloud on the account: no tiers, no state.
said = text(draw({ state: "starting", sessions: 75 }))
assert.match(said, /Reading 75 Sessions on this Mac…/)
assert.equal(draw({ state: "off", reason: "no-cloud" }, "rail"), "")

console.log("Sync status: catching up by tier with the backfill said, in sync, waiting for power, Sessions not synced in a person's words in the rail and Settings, Read again, and nothing to say while well")
