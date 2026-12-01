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
import { prefsStore } from "@/state/prefs"
import { threadsStore } from "@/state/thread-store"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

/*
 * The desk's rail over `?threads=` Threads (5,400 by default) in 60 projects, every 180th an Apex, a few working and a
 * few waiting on the person, as a heavy person's Mac lists them. `railScale.measure(grouping)` mounts the rail in that
 * grouping and answers the React commit time of the mount, of one Thread starting work, of one finishing, and the rows
 * drawn: `bench-rail-scale.mjs` reads it.
 */
installMockBridge()
const search = new URLSearchParams(location.search)
const COUNT = Number(search.get("threads") ?? 5400)
const PROJECTS = 60
const DAY = 86_400_000
const now = Date.now()
const uuid = (kind: number, n: number) => `${kind.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`
const refs: ThreadRef[] = Array.from({ length: COUNT }, (_, n) => {
  const cwd = `/Users/you/code/project-${String(n % PROJECTS).padStart(2, "0")}`
  const at = now - ((n * 7919) % (90 * DAY))
  return {
    harness: ["claude", "codex", "cursor"][n % 3]!,
    nativeId: `scale-${n}`,
    path: `/mock/scale/${n}.jsonl`,
    cwd,
    workspace: cwd,
    title: `Thread ${n}: ${["fix the flaky upload", "wire the billing webhook", "tidy the settings page", "trace the slow start"][n % 4]}`,
    startedAt: new Date(at - DAY).toISOString(),
    updatedAt: new Date(at).toISOString(),
    bytes: 1_000 + n,
    threadId: uuid(1, n),
    sessionId: uuid(2, n),
  }
})
const apexes = Object.fromEntries(
  refs.filter((_, n) => n % 180 === 0).map((ref) => [ref.threadId!, { thread: ref.threadId!, name: ref.title!, handle: `apex-${ref.nativeId}` } as unknown as ApexEntry]),
)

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
  // SAFETY: the grouping is a stored choice; a build that doesn't know one reads its default, as a window would.
  prefsStore.set({ railGrouping: grouping as never })
  apexesStore.set((state) => ({ ...state, byThread: apexes, loaded: true }))
  threadsStore.set({ threads: refs, loaded: true, working: {}, attention: {} })
  await frames()
  commits.length = 0
  const started = performance.now()
  flushSync(() => root.render(rail()))
  const mountWall = performance.now() - started
  const mount = total()
  await frames()
  const working = refs[37]!
  commits.length = 0
  flushSync(() => threadsStore.set({ working: { [working.path]: { kind: "working", since: Date.now() } as never } }))
  await frames()
  const start = total()
  commits.length = 0
  flushSync(() => threadsStore.set({ working: {}, attention: { [working.path]: { kind: "review", at: Date.now(), unread: true } as never } }))
  await frames()
  const finish = total()
  return {
    grouping: prefsStore.get().railGrouping,
    threads: COUNT,
    mountCommitMs: Math.round(mount * 10) / 10,
    mountWallMs: Math.round(mountWall * 10) / 10,
    startWorkMs: Math.round(start * 10) / 10,
    finishWorkMs: Math.round(finish * 10) / 10,
    rows: document.querySelectorAll("[data-thread-row]").length,
    domNodes: document.querySelectorAll("*").length,
  }
}

Reflect.set(window, "railScale", { measure })
