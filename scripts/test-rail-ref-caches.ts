import assert from "node:assert/strict"
import type { ThreadRef } from "@mako/sessions"
import type { LiveSummary } from "@mako/host/contracts/live-conversations"

/**
 * The rail reads every listed Thread again on each change, and remembers what it read of each catalog row by the row
 * itself (an unchanged row is the same object): its archive keys, its identity keys, its start, whether a
 * conversation reads it, and whether it rests idle with nothing to read. Each answer must be the one a row read
 * afresh gets: so every row here is asked twice, then asked again as a copy of itself, which nothing remembers, over
 * random worlds of marks, archives and conversations, and again after the conversations change.
 */

const saved = new Map<string, string>()
Object.defineProperty(globalThis, "window", { value: {}, configurable: true })
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  },
})
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { acpForThread, acpStore } = await import("../src/state/acp-state")
const { listLive } = await import("../src/state/live-recovery")
const { canonicalThreadRefs, readsThreadRefs } = await import("../src/state/acp-presence")
const { archivedThread, nativeThreadTarget } = await import("../src/state/thread-lifecycle")
const { restsIdle, threadStatus } = await import("../src/state/thread-status")
const { threadsStore } = await import("../src/state/thread-store")
const { rowStarted } = await import("../src/state/thread-groups")
const { archivedByKeys, threadArchiveKey, threadShownKey } = await import("@mako/host/contracts/thread-lifecycle")
installMockBridge()

function random(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, int: (below: number) => Math.floor(next() * below), chance: (p: number) => next() < p }
}

const copy = <T>(value: T): T => structuredClone(value)
const HARNESSES = ["claude", "codex", "cursor"]

/** The archive check as it read before it kept each row's keys: what a row read afresh is archived by. */
function archivedAfresh(ref: ThreadRef, keys: ReadonlySet<string>): boolean {
  const own = [threadArchiveKey(nativeThreadTarget(ref)), threadArchiveKey({ kind: "file", path: ref.path })]
  if (ref.nativeId) own.push(threadArchiveKey({ kind: "native", provider: ref.harness, nativeId: ref.nativeId }))
  return archivedByKeys(own, keys, ref)
}

function world(seed: number) {
  const r = random(seed)
  const count = 30 + r.int(60)
  const refs: ThreadRef[] = Array.from({ length: count }, (_, n) => ({
    harness: HARNESSES[n % 3]!,
    path: `/w/${seed}/${n}.jsonl`,
    cwd: "/Users/someone/code/p",
    title: `Thread ${n}`,
    updatedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString(),
    ...(r.chance(0.85) && { nativeId: `n-${seed}-${r.chance(0.1) ? 0 : n}` }),
    ...(r.chance(0.15) && { identity: `id-${seed}-${n}` }),
    ...(r.chance(0.7) && { sessionId: `s-${seed}-${n}` }),
    ...(r.chance(0.7) && { threadId: `t-${seed}-${n}` }),
    ...(r.chance(0.6) && { startedAt: r.chance(0.9) ? new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString() : "not a time" }),
    ...(r.chance(0.05) && { locked: true }),
    ...(r.chance(0.08) && { active: r.chance(0.5) }),
    ...(r.chance(0.05) && { heldBy: "another host" }),
    ...(r.chance(0.08) && { nativeArchived: true, ...(r.chance(0.5) && { nativeArchiveStamp: "7" }) }),
  }))
  const marked = () => refs[r.int(count)]!.path
  const working = Object.fromEntries(Array.from({ length: r.int(4) }, () => [marked(), { kind: "working" as const, since: 1 }]))
  const attention = Object.fromEntries(Array.from({ length: r.int(5) }, () => [marked(), r.chance(0.5)
    ? { kind: "review" as const, at: 1, unread: r.chance(0.5) }
    : { kind: "failed" as const, at: 1 }]))
  const observed = Object.fromEntries(Array.from({ length: r.int(4) }, () => [marked(), true]))
  const externalActivity = Object.fromEntries(Array.from({ length: r.int(4) }, () => [marked(), {
    provider: "claude", since: 1, status: (["active", "open", "needs-input"] as const)[r.int(3)]!,
  }]))
  // Conversations reading some rows by their file, some by their native id, some reading none.
  const conversations = (round: number): LiveSummary[] => Array.from({ length: 3 + r.int(8) }, (_, index) => {
    const ref = refs[r.int(count)]!
    const byFile = r.chance(0.6)
    return {
      session: {
        id: `live-${seed}-${round}-${index}`,
        harness: ref.harness,
        cwd: "/Users/someone/code/p",
        status: (["ready", "running", "closed"] as const)[r.int(3)]!,
        connection: "connected",
        modes: [],
        currentMode: null,
        configOptions: [],
        ...(!byFile && ref.nativeId && { nativeId: ref.nativeId }),
      },
      revision: 1,
      createdAt: index,
      ...(byFile && { threadPath: ref.path }),
    }
  })
  const keyed = (ref: ThreadRef) => [
    threadArchiveKey({ kind: "file", path: ref.path }),
    ...(ref.nativeId ? [threadArchiveKey({ kind: "native", provider: ref.harness, nativeId: ref.nativeId })] : []),
  ]
  const archive = new Set(refs.flatMap((ref) => r.chance(0.15) ? [keyed(ref)[r.int(keyed(ref).length)]!] : []))
  for (const ref of refs) if (ref.nativeArchived && r.chance(0.5)) archive.add(threadShownKey(keyed(ref)[0]!, ref.nativeArchiveStamp))
  return { r, refs, working, attention, observed, externalActivity, conversations, archive }
}

let asked = 0
let resting = 0
for (let seed = 1; seed <= 80; seed += 1) {
  const { r, refs, working, attention, observed, externalActivity, conversations, archive } = world(seed)
  threadsStore.set({ threads: refs, loaded: true, working, attention, observed, externalActivity })
  for (let round = 0; round < 3; round += 1) {
    // Each round the conversations change, and with them what reads which row.
    acpStore.set({ activeKey: null, conversations: {} })
    const summaries = conversations(round)
    listLive(summaries)
    const live = acpStore.get().conversations
    // A live archive key too, for a conversation that reads one of the rows.
    const keys = new Set(archive)
    const someone = Object.keys(live)[r.int(Object.keys(live).length)]
    if (someone && r.chance(0.5)) keys.add(threadArchiveKey({ kind: "live", id: someone }))
    const state = threadsStore.get()
    for (const ref of refs) {
      const fresh = copy(ref)
      for (let time = 0; time < 2; time += 1) {
        asked += 1
        assert.equal(acpForThread(acpStore.get(), ref), acpForThread(acpStore.get(), fresh), `seed ${seed}: who reads ${ref.path}`)
        assert.equal(archivedThread(ref, keys), archivedAfresh(fresh, keys), `seed ${seed}: whether ${ref.path} is archived`)
        assert.equal(rowStarted(ref), rowStarted(fresh), `seed ${seed}: when ${ref.path} started`)
        if (restsIdle(ref, state)) {
          resting += 1
          assert.equal(threadStatus(fresh, state).kind, "idle", `seed ${seed}: ${ref.path} rests idle`)
        }
      }
    }
    // Mostly each the owner of the row it reads, under a title that changes from round to round, or not.
    const owners = summaries.map((summary) => {
      const own = refs.find((ref) => ref.path === summary.threadPath || (summary.session.nativeId !== undefined && ref.nativeId === summary.session.nativeId))
      const of = own && r.chance(0.8) ? own : refs[r.int(refs.length)]!
      return {
        harness: summary.session.harness,
        nativeId: summary.session.nativeId,
        threadPath: summary.threadPath,
        sessionId: of.sessionId,
        threadId: of.threadId,
        title: r.chance(0.8) ? `Named ${r.int(2)}` : undefined,
        worked: 0,
      }
    })
    const pinned = refs.filter(() => r.chance(0.05)).map((ref) => ref.path)
    const canonical = canonicalThreadRefs(refs, owners, pinned)
    assert.deepEqual(canonical, canonicalThreadRefs(copy(refs), owners, pinned), `seed ${seed}: the rows the rail lists`)
    // And the same rows again while nothing changed, by identity: the rows drawn from them aren't drawn again.
    const again = canonicalThreadRefs(refs, owners, pinned)
    assert.equal(again.length, canonical.length)
    again.forEach((ref, index) => assert.equal(ref, canonical[index], `seed ${seed}: ${ref.path} kept`))
    const reads = readsThreadRefs(refs)
    const readsAfresh = readsThreadRefs(copy(refs))
    for (const presence of Object.values(live).map((conversation) => ({
      harness: conversation.harness,
      threadPath: conversation.threadPath,
      nativePaths: conversation.nativePaths,
      nativeId: conversation.kind === "live" ? conversation.session.nativeId : undefined,
      elsewhere: conversation.elsewhere,
    })))
      assert.equal(reads(presence), readsAfresh(presence), `seed ${seed}: whether a conversation reads a row`)
  }
}
// Some rows must have rested idle, and some not, or the shortcut wasn't compared.
assert.ok(resting > asked / 4 && resting < asked, `${resting} of ${asked} rows rested`)
console.log(`test-rail-ref-caches: ${asked} reads over 80 worlds, each as a row read afresh reads (${resting} resting idle)`)
