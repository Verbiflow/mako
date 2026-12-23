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
import type { LiveSummary } from "@mako/host/contracts/live-conversations"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

/*
 * The desk's rail over `?threads=` Threads (5,400 by default) in 60 projects, every 180th an Apex, a few working and a
 * few waiting on the person, as a heavy person's Mac lists them, and `?live=` of them (48) with a live conversation, half
 * of those working, as a person's Fins run. `railScale.measure(grouping)` mounts the rail in that grouping and answers
 * the React commit time of the mount, of one Thread starting work, of one finishing, of one live conversation's turn
 * starting and ending, of the slowest keystroke of a search typed into it, and the rows drawn: `bench-rail-scale.mjs` reads it.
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
  threadsStore.set({ threads: refs, loaded: true, working: {}, attention: {} })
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
    keystrokeMs: Math.round(Math.max(...typed) * 10) / 10,
    rows: document.querySelectorAll("[data-thread-row]").length,
    domNodes: document.querySelectorAll("*").length,
  }
}

/** The `index`th live conversation's turn starts if it was resting, or ends if it ran, as its host's batch says. */
function flipLive(index: number) {
  const key = `live-${index}`
  const held = acpStore.get().conversations[key]
  if (held?.kind !== "live") throw new Error(`No live conversation ${key}`)
  const status = held.session.status === "running" ? "ready" : "running"
  flushSync(() => replaceAcpConversation(key, { ...held, session: { ...held.session, status } }))
}

/**
 * `count` Threads in turn starting work and finishing it, then `count` live conversations' turns flipping, all on the
 * rail mounted in `grouping`: the time each kind took, in all, for a profiler to read across many.
 */
async function burst(grouping: string, count: number) {
  await measure(grouping)
  commits.length = 0
  let started = performance.now()
  for (let n = 0; n < count; n += 1) {
    const ref = refs[(n * 37) % refs.length]!
    flushSync(() => threadsStore.set({ working: { [ref.path]: { kind: "working", since: Date.now() } } }))
    flushSync(() => threadsStore.set({ working: {}, attention: { [ref.path]: { kind: "review", at: Date.now(), unread: true } } }))
  }
  const marks = { wallMs: performance.now() - started, commitMs: total() }
  commits.length = 0
  started = performance.now()
  for (let n = 0; n < count * 2; n += 1) flipLive(n % summaries.length)
  return { marks, live: { wallMs: performance.now() - started, commitMs: total() } }
}

Reflect.set(window, "railScale", { measure, burst })

