import assert from "node:assert/strict"
import type { ThreadRef } from "@mako/sessions"

/**
 * A catalog row that changes in place (a Fin writing its transcript: its size and time) goes into the window's list
 * without the whole list being read, sorted and checked again (`grewInPlace` in `src/state/threads.ts`). The list it
 * leaves must be the list the full pass makes, whatever the change: so every random world here is played twice, once
 * as the desk plays it and once with every change made to take the full pass, and the two lists and what each says has
 * been seen moving are compared after every change. The worlds cross the list's cap, fold Sessions into one Thread,
 * archive and restore rows, add and remove rows, move a Session to another record, and bring child and internal
 * Sessions, which no list shows.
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
const { applyThreadRef, applyThreadRemoved, applyThreads, threadsStore } = await import("../src/state/threads")
const { nativeSessionRefs } = await import("../src/state/thread-store")
const { THREAD_LIST_CAP } = await import("@mako/host/contracts/thread-list")
installMockBridge()

/** A small seeded generator, so a failing world can be played again from its seed. */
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

const BASE = Date.UTC(2026, 11, 1)
const at = (second: number) => new Date(BASE + second * 1000).toISOString()

type Change = { kind: "ref"; ref: ThreadRef } | { kind: "removed"; path: string }

/**
 * A world's catalog and the changes the host sends after it, its paths and native ids under `root`: what the window
 * learns of a native id stays learned, so two plays never share one.
 */
function world(seed: number, root: string) {
  const r = random(seed)
  const count = r.chance(0.5) ? 40 + r.int(80) : THREAD_LIST_CAP - 30 + r.int(90)
  const row = (n: number, extra: Partial<ThreadRef> = {}): ThreadRef => ({
    harness: ["claude", "codex", "cursor"][n % 3]!,
    nativeId: `${root}:n-${n}`,
    path: `${root}/${n}.jsonl`,
    cwd: `/Users/someone/code/p-${n % 7}`,
    title: `Thread ${n}`,
    // Some rows share a time, so their order among equals counts.
    updatedAt: at(r.int(count * 2)),
    bytes: 1_000 + n,
    // Some Threads have several Sessions, which the cap keeps together.
    threadId: `thread-${r.chance(0.2) ? r.int(count) : n}`,
    ...(r.chance(0.9) && { sessionId: `session-${n}` }),
    ...(r.chance(0.08) && { archived: true }),
    ...extra,
  })
  const list = Array.from({ length: count }, (_, n) => row(n))
  const held = new Map(list.map((ref) => [ref.path, ref]))
  let next = count
  let clock = count * 2
  const changes: Change[] = []
  for (let step = 0; step < 160; step += 1) {
    const paths = [...held.keys()]
    const some = held.get(paths[r.int(paths.length)]!)!
    const roll = r.next()
    let ref: ThreadRef
    if (roll < 0.55) {
      // A Session's file grows: its size, and its time now, or the same, or (a clock behind) earlier.
      const when = r.chance(0.8) ? (clock += 1 + r.int(3)) : r.chance(0.5) ? Date.parse(some.updatedAt ?? at(0)) / 1000 - BASE / 1000 : r.int(clock)
      ref = { ...some, bytes: (some.bytes ?? 0) + 1 + r.int(4096), updatedAt: at(when) }
    } else if (roll < 0.62) ref = { ...some, archived: some.archived ? undefined : true }
    // Into another row's Thread: a row past the cap stays only while a row of its Thread is within it.
    else if (roll < 0.7) ref = { ...some, threadId: held.get(paths[r.int(paths.length)]!)!.threadId }
    else if (roll < 0.72) ref = { ...some, sessionId: some.sessionId ? undefined : `session-moved-${step}` }
    else if (roll < 0.76) ref = { ...some, nativeId: `${root}:n-moved-${step}` }
    else if (roll < 0.79) ref = { ...some, title: `Renamed ${step}` }
    else if (roll < 0.83) ref = { ...some, active: r.chance(0.5) }
    else if (roll < 0.86) ref = { ...some, parent: { thread: "thread-0", session: "session-0" } }
    else if (roll < 0.88) ref = { ...some, nativeAgent: { kind: "internal-review" } }
    else if (roll < 0.91) ref = { ...some, path: `${root}/moved-${step}.jsonl`, updatedAt: at((clock += 1)) }
    else if (roll < 0.95) {
      changes.push({ kind: "removed", path: some.path })
      held.delete(some.path)
      continue
    } else ref = row(next++, { updatedAt: at((clock += 1)) })
    changes.push({ kind: "ref", ref })
    held.set(ref.path, ref)
  }
  return { list, changes }
}

/** What the window holds after a change, with its world's root named alike in either play. */
const strip = (root: string, held: { threads: readonly ThreadRef[]; seen: string[] }) => JSON.stringify(held).replaceAll(root, "<root>")

/** The window's list and what it has seen moving after each change, as the desk plays them or each by the full pass. */
function play(seed: number, root: string, fullPass: boolean) {
  threadsStore.set({ threads: [], loaded: false, working: {}, attention: {}, observed: {}, externalActivity: {} })
  const { list, changes } = world(seed, root)
  applyThreads(list)
  const after: string[] = []
  let inPlace = 0
  for (const change of changes) {
    // Any change to the native refs' revision makes the next row take the full pass.
    if (fullPass) nativeSessionRefs.revision += 1
    const before = observed
    if (change.kind === "ref") applyThreadRef(change.ref)
    else applyThreadRemoved(change.path)
    // The full pass observes every row again; a row placed in place is the only one observed. (A child's or an internal
    // Session's row is never placed at all.)
    if (change.kind === "ref" && !change.ref.parent && !change.ref.nativeAgent && observed - before === 1) inPlace += 1
    const { threads } = threadsStore.get()
    after.push(strip(root, { threads, seen: Object.keys(threadsStore.get().observed).filter((path) => path.startsWith(root)).sort() }))
  }
  return { after, inPlace }
}

// How many rows a change reads: the full pass observes every row again, the in-place one only the row that changed.
const observe = nativeSessionRefs.observe.bind(nativeSessionRefs)
let observed = 0
nativeSessionRefs.observe = (ref) => {
  observed += 1
  return observe(ref)
}

let inPlace = 0
let changes = 0
for (let seed = 1; seed <= 60; seed += 1) {
  const desk = play(seed, `/w/desk-${seed}`, false)
  const full = play(seed, `/w/full-${seed}`, true)
  assert.equal(full.inPlace, 0, "a forced full pass never goes in place")
  assert.equal(desk.after.length, full.after.length)
  for (let step = 0; step < desk.after.length; step += 1) assert.equal(desk.after[step], full.after[step], `seed ${seed}, change ${step}`)
  changes += desk.after.length
  inPlace += desk.inPlace
}
// The worlds must have taken the in-place path often, or nothing was compared.
assert.ok(inPlace > changes / 4, `only ${inPlace} of ${changes} changes went in place`)
console.log(`test-rail-ref-growth: ${changes} changes over 60 worlds, the same list as the full pass after each (${inPlace} in place)`)
