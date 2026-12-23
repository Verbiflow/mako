// Explicit isolated fixture for the inspector at scale; never imported by the application entry point.
import { Profiler, type ProfilerOnRenderCallback } from "react"
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import { ChangesPanel } from "@/components/inspector/changes-panel"
import { ChangesReading } from "@/components/stage/side-readings"
import { WorkspaceFocusContext } from "@/components/stage/workspace-focus-context"
import { TooltipProvider } from "@/components/ui/tooltip"
import { getMako } from "@/lib/bridge"
import type { GitFile, GitStatus } from "@/lib/types"
import { prefsStore } from "@/state/prefs"
import { store } from "@/state/session"
import { workspaceTransitionStore } from "@/state/workspace-transition"
import { installMockBridge } from "./mock-bridge"
import { META } from "./mock-fixtures"
import "../index.css"

/*
 * The inspector's Changes over `?files=` changed files (13,000 by default) in a deep tree, as an agent's codegen or a
 * dependency bump leaves a checkout. `inspectorScale.measure(layout, view)` mounts the panel and answers the React
 * commit time of the mount, of a status push that changed nothing (the host sends a fresh copy 180 ms after every burst
 * of writes), of one that changed one file's line counts, of one that added a file, and of folding a folder: the
 * numbers `bench-inspector-scale.mjs` reads.
 */
installMockBridge()
const search = new URLSearchParams(location.search)
const COUNT = Number(search.get("files") ?? 13_000)
const CWD = "/Users/someone/code/large"

/** Twelve files a folder, in seven packages of 23 areas of modules: paths four folders deep, as a monorepo's are. */
function changed(count: number): GitFile[] {
  return Array.from({ length: count }, (_, n): GitFile => ({
    path: `pkg${Math.floor(n / 12) % 7}/src/area${Math.floor(n / 84) % 23}/mod${Math.floor(n / 1932)}/file-${n}.ts`,
    status: n % 11 === 0 ? "untracked" : n % 17 === 0 ? "added" : "modified",
    staged: n % 3 === 0,
    insertions: n % 40,
    deletions: n % 9,
    binary: false,
  }))
}

const FILES = changed(COUNT)
const status = (files: GitFile[]): GitStatus => ({ cwd: CWD, root: CWD, branch: "main", head: "a".repeat(40), upstream: "origin/main", ahead: 0, behind: 0, files })
/** What the host sends: a fresh copy of every file, as JSON across the bridge makes it. */
const pushed = (files: GitFile[]) => status(files.map((file) => ({ ...file })))

const bridge = getMako()
window.mako = {
  ...bridge,
  gitStatus: async () => store.get().git ?? status(FILES),
  gitLog: async () => [],
  gitDiff: async (path) => ({ path, binary: false, oldFile: { name: path, contents: "export const a = 1\n" }, newFile: { name: path, contents: "export const a = 2\n" } }),
}

const commits: number[] = []
const onRender: ProfilerOnRenderCallback = (_id, _phase, duration) => {
  commits.push(duration)
}
const frames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
const total = () => commits.reduce((sum, each) => sum + each, 0)
const root = createRoot(document.getElementById("root")!)

/** The inspector's Changes, in its width, with its tab's reading, under the profiler. */
function inspector() {
  return (
    <TooltipProvider>
      <WorkspaceFocusContext value={{ identity: "scale", cwd: CWD, title: "large", ready: true }}>
        <Profiler id="inspector" onRender={onRender}>
          <aside className="flex h-screen w-[380px] flex-col bg-surface text-foreground">
            <div className="h-8 shrink-0"><ChangesReading /></div>
            <div className="min-h-0 flex-1"><ChangesPanel /></div>
          </aside>
        </Profiler>
      </WorkspaceFocusContext>
    </TooltipProvider>
  )
}

/** One change's commit time and its wall time to the frame after it. */
async function timed(change: () => void) {
  await frames()
  commits.length = 0
  const started = performance.now()
  flushSync(change)
  const sync = performance.now() - started
  await frames()
  return { commitMs: total(), syncMs: sync }
}

async function measure(layout: "files" | "review", view: "tree" | "folders") {
  flushSync(() => root.render(null))
  prefsStore.set({ theme: "dark", autoOpenDiff: false, changesView: layout, filesView: view, collapsedDirs: [], foldTestFiles: false })
  store.set({ phase: "ready", meta: { ...META, cwd: CWD }, git: pushed(FILES), elsewhere: undefined })
  workspaceTransitionStore.set({ kind: "ready" })
  await frames()
  const mount = await timed(() => root.render(inspector()))
  // Let a lazy pass (diff reads, measured heights) settle before timing what follows.
  await new Promise((done) => setTimeout(done, 300))
  const same = await timed(() => store.set({ git: pushed(FILES) }))
  const edited = FILES.map((file, n) => (n === 4_321 % COUNT ? { ...file, insertions: (file.insertions ?? 0) + 1 } : file))
  const one = await timed(() => store.set({ git: pushed(edited) }))
  const added = await timed(() => store.set({ git: pushed([...edited, { path: "pkg0/src/area0/new-file.ts", status: "untracked", staged: false, insertions: 12, deletions: 0, binary: false }]) }))
  const fold = await timed(() => prefsStore.set({ collapsedDirs: ["pkg3"] }))
  const unfold = await timed(() => prefsStore.set({ collapsedDirs: [] }))
  return {
    layout,
    view,
    files: COUNT,
    mountCommitMs: mount.commitMs,
    mountWallMs: mount.syncMs,
    samePushMs: same.commitMs,
    samePushWallMs: same.syncMs,
    onePushMs: one.commitMs,
    onePushWallMs: one.syncMs,
    addPushMs: added.commitMs,
    addPushWallMs: added.syncMs,
    foldMs: fold.commitMs,
    unfoldMs: unfold.commitMs,
    domNodes: document.getElementsByTagName("*").length,
  }
}

Object.assign(window, { inspectorScale: { measure } })
