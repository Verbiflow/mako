import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import type { ThreadPage } from "@mako/sessions"
import type { Entry } from "@mako/sessions/entries"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

// A conversation read in for work of its own (resuming Fins, a restart's cut turns) reads the history its journal names
// by its session only once nothing the person waits on reads one (`LiveSources.readBaseLater`), one at a time, and not
// at all once it's let go before its turn. A host starting on 2026-12-02 read 45 Fins in to resume them, each reading its
// whole history from the sync daemon at once beside the windows' own, and the windows waited 5 to 32 s for theirs.
const harness = "test-provider"
const ENTRIES = 600

function entry(index: number): Entry {
  const id = `entry-${index}`
  return index % 2 === 0 ? { type: "user", id, text: `Ask ${index}` } : { type: "text", id, text: `Answer ${index}` }
}

/** A session as the catalog serves it a page at a time, held while `gate` is set. */
class Native {
  readonly entries = Array.from({ length: ENTRIES }, (_, index) => entry(index))
  reads = 0
  gate: Promise<void> | undefined
  constructor(readonly path: string, readonly nativeId: string) {}
  async page(before?: number): Promise<ThreadPage> {
    this.reads += 1
    await this.gate
    const end = before ?? this.entries.length
    const start = Math.max(0, end - 100)
    return {
      ref: { harness, nativeId: this.nativeId, path: this.path, bytes: ENTRIES * 100, title: "A session", cwd: "/tmp" },
      entries: structuredClone(this.entries.slice(start, end)), start, total: this.entries.length, hasEarlier: start > 0, translator: "build-1",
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
  start: async (id) => ({ id, nativeId: id, nativePath: "/tmp/none", harness, cwd: "/tmp", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }),
  prompt: async () => {},
  permission: async () => {},
  cancel: async () => {},
  close: () => {},
  setMode: async () => {},
}

const waitFor = async (predicate: () => boolean, message: string, ms = 10_000) => {
  const until = Date.now() + ms
  while (!predicate()) {
    if (Date.now() > until) throw new Error(message)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const root = mkdtempSync(join(tmpdir(), "mako-history-reads-later-"))
const hosts: LiveConversations[] = []
try {
  const natives = ["shown", "working", "let-go"].map((name) => {
    const path = join(root, `${name}.jsonl`)
    writeFileSync(path, "")
    return new Native(path, `native-${name}`)
  })
  const byPath = new Map(natives.map((native) => [native.path, native]))
  const host = () => {
    const live = new LiveConversations({
      appPath: root, root: join(root, "conversations"), driver: () => driver, emit: () => {},
      history: async (at, before) => (await byPath.get(at)?.page(before)) ?? null,
      holdHistory: async () => true,
      nativePath: (identity) => natives.find((native) => native.nativeId === identity.nativeId)?.path,
      resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
    })
    hosts.push(live)
    return live
  }

  // Each captured, its copy let go once the record store holds it: its journal names its history by its session.
  const first = host()
  const [shown, working, letGo] = await Promise.all(natives.map(async (native) => {
    const id = randomUUID()
    await first.capture(id, native.path)
    return { id, native }
  }))
  await waitFor(() => [shown, working, letGo].every(({ id }) => Boolean(first.snapshot(id)?.baseSource)), "each journal names its session once it's held")
  await first.stop()

  // The next host: a window opens one while the catalog is slow to answer it, and two are read in for their own work.
  const live = host()
  for (const native of natives) native.reads = 0
  let release!: () => void
  shown.native.gate = new Promise<void>((resolve) => { release = resolve })
  const opening = live.windowSnapshot(shown.id)
  await waitFor(() => shown.native.reads > 0, "the window asks for its history")
  const readIn = live.readIn([working.id, letGo.id], "read in Fins to resume")
  await readIn
  assert.ok(live.loaded(working.id) && live.loaded(letGo.id), "both are read in")
  const released = new WeakRef(live.held(letGo.id)!)
  assert.ok(live.letGo(letGo.id), "one is let go again, as the memory budget lets one go")
  await new Promise((resolve) => setTimeout(resolve, 100))
  setFlagsFromString("--expose-gc")
  const collect: () => void = runInNewContext("gc")
  collect()
  assert.equal(released.deref(), undefined, "a blocked window must not retain an unloaded conversation through the queue")
  assert.equal(working.native.reads, 0, "a conversation read in for its own work doesn't read its history while a window's is read")
  assert.equal(letGo.native.reads, 0, "nor does one let go")

  release()
  shown.native.gate = undefined
  await opening
  await waitFor(() => (live.held(shown.id)?.base?.entries.length ?? 0) === ENTRIES, "the window's history is read whole")
  await waitFor(() => (live.held(working.id)?.base?.entries.length ?? 0) === ENTRIES, "then the one read in for its work reads its own")
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(letGo.native.reads, 0, "the one let go before its turn is never read")
  assert.equal(live.snapshot(letGo.id)?.base, null, "read in again, its history waits its turn")
  await waitFor(() => (live.held(letGo.id)?.base?.entries.length ?? 0) === ENTRIES, "and is read once nothing else is")
  console.log("History reads later: a conversation read in for its own work reads its history after the window's, and not once it's let go")
} finally {
  for (const live of hosts) await live.stop().catch(() => undefined)
  rmSync(root, { recursive: true, force: true })
}
