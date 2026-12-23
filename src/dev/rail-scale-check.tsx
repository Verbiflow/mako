// Explicit isolated fixture for the rail at scale; never imported by the application entry point.
import { Profiler, type ProfilerOnRenderCallback } from "react"
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import type { ApexEntry } from "@mako/host/contracts/apexes"
import { AgentThreads } from "@/components/rail/agent-threads"
import { WorkspaceFocusContext } from "@/components/stage/workspace-focus-context"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { ThreadRef } from "@/lib/types"
import { apexesStore } from "@/state/apexes"
import { prefsStore, RAIL_GROUPINGS } from "@/state/prefs"
import { threadsStore } from "@/state/thread-store"
import { railSearchStore, setRailSearching } from "@/state/rail-search"
import { acpStore, replaceAcpConversation } from "@/state/acp-state"
import { listLive } from "@/state/live-recovery"
import { applyThreadRef, applyThreads } from "@/state/threads"
import type { LiveSummary } from "@mako/host/contracts/live-conversations"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

/*
 * The desk's rail over `?threads=` Threads (5,400 by default) in 60 projects, every 180th an Apex, a few working and a
 * few waiting on the person, as a heavy person's Mac lists them, and `?live=` of them (48) with a live conversation, half
 * of those working, as a person's Fins run. `railScale.measure(grouping)` mounts the rail in that grouping and answers
 * the React commit time of the mount, of one Thread starting work, of one finishing, of one live conversation's turn
 * starting and ending, of a working Thread's file growing, of the slowest keystroke of a search typed into it, and the rows drawn: `bench-rail-scale.mjs` reads it.
 */
installMockBridge()
const search = new URLSearchParams(location.search)
const COUNT = Number(search.get("threads") ?? 5400)
const LIVE = Number(search.get("live") ?? 48)
const PROJECTS = 60
const DAY = 86_400_000
const now = Date.now()
const uuid = (kind: number, n: number) => `${kind.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`
const titleOf = (n: number) => `Thread ${n}: ${["fix the flaky upload", "wire the billing webhook", "tidy the settings page", "trace the slow start"][n % 4]}`
const refs: ThreadRef[] = Array.from({ length: COUNT }, (_, n) => {
  const cwd = `/Users/you/code/project-${String(n % PROJECTS).padStart(2, "0")}`
  const at = now - ((n * 7919) % (90 * DAY))
  return {
    harness: ["claude", "codex", "cursor"][n % 3]!,
    nativeId: `scale-${n}`,
    path: `/mock/scale/${n}.jsonl`,
    cwd,
    workspace: cwd,
    title: titleOf(n),
    startedAt: new Date(at - DAY).toISOString(),
    updatedAt: new Date(at).toISOString(),
    bytes: 1_000 + n,
    threadId: uuid(1, n),
    sessionId: uuid(2, n),
  }
})
const apexes = Object.fromEntries(
  Array.from({ length: Math.ceil(COUNT / 180) }, (_, index): [string, ApexEntry] => {
    const n = index * 180
    return [uuid(1, n), { thread: uuid(1, n), name: titleOf(n), handle: `apex-${n}`, createdAt: now, from: "new", by: "person" }]
  }),
)

// Every 113th Thread has a live conversation, as a Fin's does; every other one is mid-turn.
const liveRefs = Array.from({ length: Math.min(LIVE, COUNT) }, (_, index) => refs[(index * 113) % COUNT]!)
const summaries: LiveSummary[] = liveRefs.map((ref, index) => ({
  session: { id: `live-${index}`, harness: ref.harness, cwd: ref.cwd!, status: index % 2 ? "ready" : "running", connection: "connected", modes: [], currentMode: null, configOptions: [] },
  revision: 1,
  createdAt: now - index * 60_000,
  threadPath: ref.path,
}))

/** What the person types into the rail's search, matching every 4th Thread's title first, then a few. */
const SEARCH = "upload 12"

const commits: number[] = []
const onRender: ProfilerOnRenderCallback = (_id, _phase, duration) => {
  commits.push(duration)
}
const frames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
const total = () => commits.reduce((sum, each) => sum + each, 0)
const root = createRoot(document.getElementById("root")!)

/** The rail as the desk draws it, in its width, under the profiler. */
function rail() {
  return (
    <TooltipProvider>
      <WorkspaceFocusContext value={{ identity: "scale", cwd: "/Users/you/code/project-00", title: "project-00", ready: true }}>
        <aside className="thread-scale h-screen w-64 bg-shell">
          <Profiler id="rail" onRender={onRender}>
            <AgentThreads />
          </Profiler>
        </aside>
      </WorkspaceFocusContext>
    </TooltipProvider>
  )
}

async function measure(grouping: string) {
  flushSync(() => root.render(null))
  prefsStore.set({ railGrouping: RAIL_GROUPINGS.find((each) => each === grouping) ?? "apexes" })
  apexesStore.set((state) => ({ ...state, byThread: apexes, loaded: true }))
  // The catalog comes in as the host's does: rows set into the store directly skip what applyThreads keeps of them,
  // and every change after then cost the rail eight times what it costs the desk.
  threadsStore.set({ threads: [], loaded: false, working: {}, attention: {}, observed: {} })
  applyThreads(refs)
  acpStore.set({ activeKey: null, conversations: {} })
  listLive(summaries)
  await frames()
  commits.length = 0
  const started = performance.now()
  flushSync(() => root.render(rail()))
  const mountWall = performance.now() - started
  const mount = total()
  await frames()
  const working = refs[37]!
  commits.length = 0
  flushSync(() => threadsStore.set({ working: { [working.path]: { kind: "working", since: Date.now() } } }))
  await frames()
  const start = total()
  commits.length = 0
  flushSync(() => threadsStore.set({ working: {}, attention: { [working.path]: { kind: "review", at: Date.now(), unread: true } } }))
  await frames()
  const finish = total()
  commits.length = 0
  flipLive(1)
  await frames()
  const liveStart = total()
  commits.length = 0
  flipLive(1)
  await frames()
  const liveFinish = total()
  // A working Thread's session file growing, as its harness writes it: the catalog row's new size and time.
  commits.length = 0
  const growing = performance.now()
  flushSync(() => grow(working))
  const growWall = performance.now() - growing
  await frames()
  const grew = total()
  // Typing a search a keystroke at a time; each keystroke's commits, the slowest counted, and the box closed again.
  const typed: number[] = []
  flushSync(() => setRailSearching(true))
  await frames()
  for (let end = 1; end <= SEARCH.length; end += 1) {
    commits.length = 0
    railSearchStore.set({ query: SEARCH.slice(0, end) })
    await frames()
    typed.push(total())
  }
  flushSync(() => setRailSearching(false))
  await frames()
  return {
    grouping: prefsStore.get().railGrouping,
    threads: COUNT,
    mountCommitMs: Math.round(mount * 10) / 10,
    mountWallMs: Math.round(mountWall * 10) / 10,
    startWorkMs: Math.round(start * 10) / 10,
    finishWorkMs: Math.round(finish * 10) / 10,
    liveStartMs: Math.round(liveStart * 10) / 10,
    liveFinishMs: Math.round(liveFinish * 10) / 10,
    rowGrowsMs: Math.round(grew * 10) / 10,
    rowGrowsWallMs: Math.round(growWall * 10) / 10,
    keystrokeMs: Math.round(Math.max(...typed) * 10) / 10,
    rows: document.querySelectorAll("[data-thread-row]").length,
    domNodes: document.querySelectorAll("*").length,
  }
}

/** `ref`'s session file grew a little just now, as the host's catalog says it of a Thread at work. */
function grow(ref: ThreadRef) {
  const held = threadsStore.get().threads.find((each) => each.path === ref.path) ?? ref
  applyThreadRef({ ...held, bytes: (held.bytes ?? 0) + 512, updatedAt: new Date(Date.now()).toISOString() })
}

/** The `index`th live conversation's turn starts if it was resting, or ends if it ran, as its host's batch says. */
function flipLive(index: number) {
  const key = `live-${index % Math.max(summaries.length, 1)}`
  const held = acpStore.get().conversations[key]
  // With `?live=0` there's none to flip, and the rail is timed without them.
  if (!summaries.length) return
  if (held?.kind !== "live") throw new Error(`No live conversation ${key}`)
  const status = held.session.status === "running" ? "ready" : "running"
  flushSync(() => replaceAcpConversation(key, { ...held, session: { ...held.session, status } }))
}

/**
 * `count` Threads in turn starting work and finishing it, `count` live conversations' turns starting and ending,
 * `count` Threads' files growing (each a Thread at rest, so each climbs the list), `count` files of Threads already at
 * work growing again (`busy`: the mid-turn conversations' rows, as a Fin writes its transcript many times a minute),
 * and a search typed `count` times, on the rail mounted in `grouping` (or the `only` kind), mounting it first unless
 * it's `mounted` already: the time each kind took, in all, for a profiler to read across many.
 */
async function burst(grouping: string, count: number, only?: "marks" | "live" | "grows" | "busy" | "search", mounted = false) {
  if (!mounted) await measure(grouping)
  // Each change waits out its frames, as the desk's do, so what the rail does after a commit is counted too. Its wall
  // time runs to the page laid out again: the commit, its effects, and the style and layout it leaves.
  const time = async (changes: (() => void)[]) => {
    commits.length = 0
    let wallMs = 0
    for (const change of changes) {
      const started = performance.now()
      change()
      void document.body.offsetHeight
      wallMs += performance.now() - started
      await frames()
    }
    return { commitMs: total(), wallMs, changes: changes.length }
  }
  const pick = (n: number) => refs[(n * 37) % refs.length]!
  const each = (run: (n: number) => void) => Array.from({ length: count }, (_, n) => () => run(n))
  const marks = only && only !== "marks" ? undefined : await time(each((n) => {
    const ref = pick(n)
    flushSync(() => threadsStore.set({ working: { [ref.path]: { kind: "working", since: Date.now() } } }))
    flushSync(() => threadsStore.set({ working: {}, attention: { [ref.path]: { kind: "review", at: Date.now(), unread: true } } }))
  }))
  const live = only && only !== "live" ? undefined : await time(each((n) => flipLive(n % Math.max(summaries.length, 1))))
  const grows = only && only !== "grows" ? undefined : await time(each((n) => flushSync(() => grow(pick(n)))))
  // Each mid-turn conversation's row has grown once before the run, as it had while its turn began.
  const working = liveRefs.filter((_, index) => summaries[index]!.session.status === "running")
  if (working.length && (!only || only === "busy")) for (const ref of working) flushSync(() => grow(ref))
  await frames()
  const busy = !working.length || (only && only !== "busy") ? undefined : await time(each((n) => flushSync(() => grow(working[n % working.length]!))))
  // A search typed a keystroke at a time and closed, `count` times over.
  flushSync(() => setRailSearching(true))
  const search = only && only !== "search" ? undefined : await time(Array.from({ length: count * SEARCH.length }, (_, n) => () => {
    railSearchStore.set({ query: SEARCH.slice(0, (n % SEARCH.length) + 1) })
  }))
  flushSync(() => setRailSearching(false))
  return { marks, live, grows, busy, search }
}

/** The rail's rows as drawn, in order: each row's key and its words. */
const drawn = () => [...document.querySelectorAll<HTMLElement>("[data-flip-key]")].map((node) => `${node.dataset.flipKey}\t${node.textContent}`)

/**
 * The rows once they hold still for five frames running (a search closed a moment ago leaves through a transition,
 * which a loaded machine can keep pending for a while), or as they stand after two seconds.
 */
async function settledRows(): Promise<string[]> {
  let rows = drawn()
  for (let still = 0, waited = 0; still < 5 && waited < 120; waited += 1) {
    await new Promise((done) => setTimeout(done, 16))
    const now = drawn()
    still = now.join("\n") === rows.join("\n") ? still + 1 : 0
    rows = now
  }
  return rows
}

/**
 * The rail mounted in `grouping` and taken through a run of every kind of change (`burst`), one Thread left working and
 * one waiting to be read, as it settles: its rows. What `same` compares, and what a picture of the rail shows.
 */
async function show(grouping: string): Promise<string[]> {
  await burst(grouping, 10)
  const [working, asking] = [refs[(5 * 37) % refs.length]!, refs[(9 * 37) % refs.length]!]
  const at = Date.now()
  flushSync(() => threadsStore.set({ working: { [working.path]: { kind: "working", since: at } }, attention: { [asking.path]: { kind: "review", at, unread: true } } }))
  return settledRows()
}

/**
 * Whether the rail, mounted in `grouping` and taken through a run of every kind of change (`burst`) and a mark left
 * on, draws the rows it draws when the same world is read afresh: every catalog row a copy nothing remembers, the rail
 * mounted again. The clock stands still meanwhile, so every age reads the same. Answers the first row that differs,
 * or the first row when there's none to compare.
 */
async function same(grouping: string): Promise<{ rows: number; differs?: { at: number; kept: string; afresh: string } }> {
  const clock = Date.now
  const now = clock()
  Date.now = () => now
  try {
    const kept = await show(grouping)
    flushSync(() => root.render(null))
    threadsStore.set({ threads: structuredClone(threadsStore.get().threads) })
    flushSync(() => root.render(rail()))
    const afresh = await settledRows()
    const at = kept.findIndex((row, index) => row !== afresh[index])
    if (at === -1 && kept.length && kept.length === afresh.length) return { rows: kept.length }
    const first = at === -1 ? Math.min(kept.length, afresh.length) : at
    return { rows: kept.length, differs: { at: first, kept: kept[first] ?? "(none)", afresh: afresh[first] ?? "(none)" } }
  } finally {
    Date.now = clock
  }
}

Reflect.set(window, "railScale", { measure, burst, show, same })

