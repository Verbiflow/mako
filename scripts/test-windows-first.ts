import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ThreadPage } from "@mako/sessions"
import type { Entry } from "@mako/sessions/entries"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { namedWork } from "@mako/host/base/event-loop"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

// Windows opening at once, as a host starting opens every Thread a person left open, while it reads Fins in for their
// own work. Each window waits for its history's newest page from the sync daemon; each also starts its whole history's
// read. On 2026-12-02 a bench of 12 windows and 44 Fins read in found the windows' newest pages asked twice each (the
// window's and its whole read's), the whole reads' earlier pages asked beside them, and the Fins' journals read in
// beside the windows' own: the window the person looks at waited 600 ms to 1.8 s for 100 entries.
// Each window's newest page is asked once; no earlier page is asked while a window waits for its newest; and Fins read
// in for their own work wait for the windows.
const harness = "test-provider"
const WINDOWS = 6
const FINS = 8
const ENTRIES = 1_000
const PAGE = 100
const PAGE_MS = 5

function entry(index: number): Entry {
  const id = `entry-${index}`
  return index % 2 === 0 ? { type: "user", id, text: `Ask ${index}` } : { type: "text", id, text: `Answer ${index}` }
}

/** What the sync daemon was asked for, and what was outstanding when each ask came. */
const asks = { newest: new Map<string, number>(), earlier: 0, earlierWhileNewestWaited: 0, outstandingNewest: 0 }

/** A session as the catalog serves it, a page at a time: `stale`, an earlier build's view of it (after an update). */
class Native {
  readonly entries = Array.from({ length: ENTRIES }, (_, index) => entry(index))
  constructor(readonly path: string, readonly nativeId: string) {}
  private page(before: number | undefined, translator: string): ThreadPage {
    const end = before ?? this.entries.length
    const start = Math.max(0, end - PAGE)
    return {
      ref: { harness, nativeId: this.nativeId, path: this.path, bytes: ENTRIES * 100, title: "A session", cwd: "/tmp" },
      entries: structuredClone(this.entries.slice(start, end)), start, total: this.entries.length, hasEarlier: start > 0, translator,
    }
  }
  async read(before: number | undefined, translator: string): Promise<ThreadPage> {
    if (before === undefined) {
      asks.newest.set(this.path, (asks.newest.get(this.path) ?? 0) + 1)
      asks.outstandingNewest += 1
    } else {
      asks.earlier += 1
      if (asks.outstandingNewest > 0) asks.earlierWhileNewestWaited += 1
    }
    try {
      await new Promise((resolve) => setTimeout(resolve, PAGE_MS))
      return this.page(before, translator)
    } finally {
      if (before === undefined) asks.outstandingNewest -= 1
    }
  }
}

const driver: ProviderLiveDriver = {
  ...noCapabilities,
  approvalEvidence: { kind: "submission-only", reason: "fixture" },
  launchEnvironment: { kind: "unavailable", reason: "fixture" },
  nativeIdentity: { kind: "unavailable", reason: "fixture" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  planning: { via: "setting", option: "plan", proposal: "fixture", feedback: { kind: "next-message", reason: "fixture" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "fixture" },
  turnRecovery: { kind: "manual", reason: "fixture" },
  resume: fixtureResume(),
  provider: harness,
  available: () => true,
  start: async (id) => ({ id, nativeId: "none", nativePath: "/tmp/none", harness, cwd: "/tmp", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }),
  prompt: async () => {},
  permission: async () => {},
  cancel: async () => {},
  close: () => {},
  setMode: async () => {},
}

const root = mkdtempSync(join(tmpdir(), "mako-windows-first-"))
const hosts: LiveConversations[] = []
try {
  const natives = new Map<string, Native>()
  let stale = false
  const host = () => {
    const live = new LiveConversations({
      appPath: root, root: join(root, "conversations"), driver: () => driver, emit: () => {},
      history: async (at, before) => (await natives.get(at)?.read(before, "build-2")) ?? null,
      staleHistory: async (at, before) => (stale ? (await natives.get(at)?.read(before, "build-1")) ?? null : null),
      holdHistory: async () => true,
      nativePath: (identity) => [...natives.values()].find((each) => each.nativeId === identity.nativeId)?.path,
      resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
      work: namedWork(),
    })
    hosts.push(live)
    return live
  }
  const waitFor = async (predicate: () => boolean, message: string, ms = 30_000) => {
    const until = Date.now() + ms
    while (!predicate()) {
      if (Date.now() > until) throw new Error(message)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  // Conversations whose journals name their sessions' records (their copies let go), as a host leaves them.
  const capturing = host()
  const ids: string[] = []
  for (let index = 0; index < WINDOWS + FINS; index++) {
    const path = join(root, `session-${index}.jsonl`)
    writeFileSync(path, "")
    natives.set(path, new Native(path, `native-${index}`))
    const id = randomUUID()
    await capturing.capture(id, path)
    ids.push(id)
  }
  await waitFor(() => ids.every((id) => Boolean(capturing.snapshot(id)?.baseSource)), "each journal names its session once it's held")
  await capturing.stop()
  const windows = ids.slice(0, WINDOWS)
  const fins = ids.slice(WINDOWS)

  // A host starts after an update: an earlier build's views answer first. The Fins are read in for their own work
  // while every window opens.
  stale = true
  asks.newest.clear()
  asks.earlier = 0
  asks.earlierWhileNewestWaited = 0
  const live = host()
  const work = namedWork()
  const finsLoadedWhenAnswered: number[] = []
  const reading = live.readIn(fins, "read in Fins to resume")
  const answered = await Promise.all(windows.map((id) => work.run("mako:live-read", async () => {
    const snapshot = await live.windowSnapshot(id)
    finsLoadedWhenAnswered.push(fins.filter((fin) => live.held(fin)).length)
    return snapshot
  })))
  for (const snapshot of answered) {
    const base = snapshot?.base
    assert.ok(base && base.start + base.entries.length === ENTRIES && base.start > 0, "each window is answered with its newest page")
  }
  const newestAsks = windows.map((id) => asks.newest.get(natives.get(live.held(id)!.baseSource!.path)!.path) ?? 0)
  assert.deepEqual(newestAsks, windows.map(() => 1), `each window's newest page is asked once, not once for the window and again for its whole read: ${newestAsks.join(", ")}`)
  assert.equal(asks.earlierWhileNewestWaited, 0, `no earlier page is asked while a window waits for its newest (${asks.earlierWhileNewestWaited} of ${asks.earlier} were)`)
  assert.ok(Math.max(...finsLoadedWhenAnswered) <= 1, `the Fins read in for their own work wait for the windows: ${finsLoadedWhenAnswered.join(", ")} read in as windows were answered`)
  assert.ok(await reading, "and are read in afterwards")
  assert.ok(fins.every((id) => live.held(id)), "every Fin is read in")
  await waitFor(() => windows.every((id) => (live.held(id)?.base?.entries.length ?? 0) === ENTRIES), "every window's whole history is read meanwhile")
  console.log(`windows first: ${WINDOWS} newest pages asked once each, ${asks.earlier} earlier pages after them, Fins read in after the windows`)
} finally {
  for (const live of hosts) await live.stop().catch(() => undefined)
  rmSync(root, { recursive: true, force: true })
}
