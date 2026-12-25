/**
 * A turn's record merge reads only the record's pages after what the base already merged, where the catalog vouches
 * that its decode still holds them (`ThreadPage.reading`), and the whole record where it doesn't. Every merge leaves the
 * same base whichever it read: a conversation that grows turn by turn, one whose record was rewound, one whose decode
 * changed entries partway through a turn (a compaction, a decoder's checkpoint that moved), and one whose catalog
 * vouches for nothing. Each scenario runs twice, with the reading and without, on the same scripted record.
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { ThreadPage } from "@mako/sessions"
import type { Entry } from "@mako/sessions/entries"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

/** Entries a page of the scripted record holds: small, so a whole read is many pages. */
const PAGE = 10
const waitFor = async (check: () => boolean, message: string) => {
  for (let i = 0; i < 400 && !check(); i++) await delay(5)
  assert.ok(check(), message)
}

/** What a scenario does to the record before the merge after turn `turn`, and whether the catalog vouches for any of it. */
interface Change {
  turn: number
  change(entries: Entry[]): Entry[]
  vouches: boolean
  /** The record changes again under the merge, as it reads back a page before its newest. */
  whilePaging?(entries: Entry[]): Entry[]
  /** A turn, by its request's index, that is cut off before the merge (its blocks then stand as the stream said them). */
  cutOff?: number
}

/**
 * The harness's record, decoded as a catalog would: each change is a decode of its own, which vouches for the entries
 * it shares with an earlier one from its start (`unchanged`), unless the change is one no continuation could follow.
 */
class Record {
  entries: Entry[] = []
  private version = 0
  private decodes = new Map<string, Entry[]>()
  private reading = randomUUID()
  private vouches = true
  set(entries: Entry[], vouches = true): void {
    this.entries = entries
    this.version++
    this.reading = randomUUID()
    this.vouches = vouches
    if (!vouches) this.decodes.clear()
    this.decodes.set(this.reading, [...entries])
  }
  page(path: string, before?: number): ThreadPage {
    const end = before ?? this.entries.length
    const start = Math.max(0, end - PAGE)
    return {
      ref: { harness: "test-provider", nativeId: "native-session", path, bytes: this.version },
      entries: this.entries.slice(start, end), start, total: this.entries.length, hasEarlier: start > 0, checkpoint: this.version, translator: "t-1",
    }
  }
  named(path: string, since: string | undefined): ThreadPage {
    const earlier = since === undefined ? undefined : this.decodes.get(since)
    let unchanged: number | undefined
    if (earlier && this.vouches) {
      unchanged = 0
      while (unchanged < earlier.length && unchanged < this.entries.length && earlier[unchanged] === this.entries[unchanged]) unchanged++
    }
    return { ...this.page(path), reading: unchanged === undefined ? { id: this.reading } : { id: this.reading, unchanged } }
  }
}

/** The base after each merge as plain values, and how many pages each merge read. */
async function run(named: boolean, turns: number, changes: readonly Change[] = [], forkAfter?: number): Promise<{ bases: unknown[]; pages: number[] }> {
  const root = mkdtempSync(join(tmpdir(), "mako-record-merge-tail-"))
  try {
    const id = randomUUID()
    const nativePath = join(root, "native-session")
    const record = new Record()
    let emit: ((event: LiveDriverEvent) => void) | undefined
    let turn = 0
    const session = (bindingId: string, status: LiveSessionState["status"] = "ready", nativeRunId?: string): LiveSessionState => ({
      id: bindingId, nativeId: "native-session", nativePath, harness: "test-provider", cwd: root,
      status, connection: "connected", modes: [], currentMode: null, configOptions: [], nativeRunId,
    })
    const driver: ProviderLiveDriver = {
      ...noCapabilities,
      resume: fixtureResume(),
      approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
      launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
      nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
      nativeExclusion: NO_NATIVE_EXCLUSION,
      nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
      planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
      backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
      turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
      provider: "test-provider", available: () => true,
      start: async (_cwd, options) => {
        emit = options.emit
        return session(options.conversationId)
      },
      prompt: async (bindingId, text, _attachments, _settings, dispatch) => {
        dispatch.report({ kind: "submitted", source: "transport-call" })
        const at = turn++
        emit?.({ type: "live-session", session: session(bindingId, "running", `run-${at}`) })
        emit?.({ type: "live-update", id: bindingId, update: { kind: "tool", id: `call-${at}`, title: "Check", name: "Check", status: "completed", output: `checked ${at}` } })
        emit?.({ type: "live-update", id: bindingId, update: { kind: "text", text: `Answer ${at}` } })
        // The record holds the turn by the time it ends: the call without the output it streamed, which the merge fills.
        record.set([...record.entries,
          { type: "user", id: `u${at}`, text },
          { type: "tool", id: `call-${at}`, name: "Check", status: "completed", input: "" },
          { type: "text", id: `a${at}`, text: `Answer ${at}` },
        ])
        emit?.({ type: "live-session", session: session(bindingId) })
      },
      permission: async () => {}, cancel: async () => {}, close: async () => {}, setMode: async () => {},
    }
    let pages = 0
    let underRead: ((entries: Entry[]) => Entry[]) | undefined
    const host = new LiveConversations({
      appPath: root, root: join(root, "journals"), driver: () => driver, emit: () => {},
      checkpoint: async () => `checkpoint-${turn}`,
      history: async (path, before) => {
        pages++
        const moving = before === undefined ? undefined : underRead
        if (moving) {
          underRead = undefined
          record.set(moving(record.entries), false)
        }
        return record.page(path, before)
      },
      ...named && {
        historyReading: async (path: string, since: string | undefined) => {
          pages++
          return record.named(path, since)
        },
      },
    })
    const bases: unknown[] = []
    const read: number[] = []
    try {
      await host.start("test-provider", root, { conversationId: id })
      // With `forkAfter`, the turns after it go on in a fork of the conversation at its last turn.
      let conversation = id
      for (let asked = 0; asked < turns; asked++) {
        if (asked === forkAfter) {
          const last = host.snapshot(id)!.requests.at(-1)!.id
          conversation = "00000000-0000-4000-8000-00000000f0f0"
          host.fork(id, { id: conversation, provider: "test-provider", point: { kind: "run", requestId: last } })
        }
        const requests = host.snapshot(conversation)?.requests.length ?? 0
        host.submit(conversation, `00000000-0000-4000-8000-${String(asked).padStart(12, "0")}`, `Question ${asked}`)
        await waitFor(() => host.snapshot(conversation)?.requests[requests]?.status === "completed", `turn ${asked} did not complete`)
        for (const change of changes) {
          if (change.turn !== asked) continue
          record.set(change.change(record.entries), change.vouches)
          underRead = change.whilePaging
          const cut = change.cutOff
          const resident = cut === undefined ? undefined : host["records"].get(conversation)
          if (resident) resident.snapshot = { ...resident.snapshot,
            requests: resident.snapshot.requests.map((request, index) => index === cut ? { ...request, status: "interrupted" } : request) }
        }
        pages = 0
        await host.windowSnapshot(conversation)
        const snapshot = host.snapshot(conversation)!
        // A record that moved under the read is merged at the next turn's, whichever way it's read.
        if (!changes.some((change) => change.turn === asked && change.whilePaging))
          assert.equal(snapshot.baseCoveredBlocks, snapshot.blocks.length, `turn ${asked}: the merge covers every block`)
        bases.push(JSON.parse(JSON.stringify(snapshot.base).replaceAll(root, "<root>")))
        read.push(pages)
      }
    } finally {
      await host.close(id)
      if (forkAfter !== undefined) await host.close("00000000-0000-4000-8000-00000000f0f0").catch(() => {})
      await host.stop()
    }
    return { bases, pages: read }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** The scenario with the catalog's reading and without: the same base after every merge. Says what each read. */
async function same(label: string, turns: number, changes: readonly Change[] = [], forkAfter?: number) {
  const tail = await run(true, turns, changes, forkAfter)
  const whole = await run(false, turns, changes, forkAfter)
  for (const [at, base] of whole.bases.entries()) assert.deepEqual(tail.bases[at], base, `${label}: the merge after turn ${at} leaves the base a whole read does`)
  return { tail: tail.pages, whole: whole.pages }
}

// A conversation that grows a turn at a time: after the first merge, each reads the page its turn is on.
const grown = await same("grown", 40)
assert.ok(grown.whole.at(-1)! >= 12, `a whole read reads every page (${grown.whole.at(-1)})`)
for (const [at, pages] of grown.tail.entries()) if (at > 0) assert.ok(pages <= 2, `grown: the merge after turn ${at} reads only its turn's pages (${pages})`)

// Rewound: the record lost its last two turns, and the catalog's whole decode vouches for nothing. That merge reads it whole.
const rewound = await same("rewound", 30, [{ turn: 20, change: (entries) => entries.slice(0, -6), vouches: false }])
assert.equal(rewound.tail[20], rewound.whole[20], "a rewound record is read whole")
assert.ok(rewound.tail[25]! <= 2, "and the merges after it read only their turns again")

// A decode that changed an entry partway through: a compaction's summary, a decoder's checkpoint that moved back. The
// catalog vouches only for what comes before it, so the merge goes back to the prompt before the change.
const rewritten = await same("rewritten", 30, [{
  turn: 25, vouches: true,
  change: (entries) => entries.map((entry, index) => index === 3 * 10 + 2 && entry.type === "text" ? { ...entry, text: "Answer 10, summarized" } : entry),
}])
assert.ok(rewritten.tail[25]! > 2 && rewritten.tail[25]! < rewritten.whole[25]!, `a change ten turns back reads back to the prompt before it (${rewritten.tail[25]} of ${rewritten.whole[25]} pages)`)

// The same entry saying something else, as a harness that rewrote it would decode it.
function retold(entry: Entry, text: string): Entry {
  if (entry.type !== "user" && entry.type !== "text") throw new Error(`a ${entry.type} entry has no text to retell`)
  return { ...entry, text }
}

// The record moves under the merge as it reads back to the prompt before a change: an entry comes in at its front (a
// decoder's checkpoint that moved). The pages it read no longer join, so it leaves the merge to the next turn's, as a
// whole read does, and never splices pages of two decodes.
const moved = await same("moved", 25, [{
  turn: 20, vouches: true, change: (entries) => entries.map((entry, at) => at === entries.length - 31 ? retold(entry, "rewritten") : entry),
  whilePaging: (entries) => [{ type: "text", id: "moved-in", text: "Moved in" }, ...entries],
}])
assert.ok(moved.tail[20]! > 1, "the merge read back past its newest page before the record moved")

// A turn cut off after it was merged merges as the stream said it: what the base made of it before no longer stands,
// so the merge reads the whole record again, as a whole read does.
const cut = await same("cut off", 25, [{ turn: 20, vouches: true, change: (entries) => entries, cutOff: 10 }])
assert.equal(cut.tail[20], cut.whole[20], "a turn cut off since the last merge reads the whole record")

// A change in the very first turn leaves no prompt before it to begin at: the merge reads the whole record.
const first = await same("first turn", 25, [{ turn: 20, vouches: true, change: (entries) => [retold(entries[0]!, "Question 0, edited"), ...entries.slice(1)] }])
assert.equal(first.tail[20], first.whole[20], "with no prompt before the change, the whole record is read")

// A fork's record merges with the history it went on from, so each of its merges reads its record whole.
const forked = await same("forked", 24, [], 20)
assert.deepEqual(forked.tail.slice(20), forked.whole.slice(20), "a fork's merges read what a whole read does")

console.log(`Record merge tail: a merge reads only its turn's pages (${grown.tail.at(-1)} of ${grown.whole.at(-1)} after 40 turns), the whole record when rewound or changed before any prompt, and leaves the base a whole read does`)
