import { Git } from "@mako/git"
import assert from "node:assert/strict"
import { mock } from "node:test"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setImmediate as tick, setTimeout as delay } from "node:timers/promises"
import { WorkspaceClients } from "@mako/host/workspaces/clients"
import { WorkspaceGit } from "@mako/host/git/workspace-git"
import type { BootPayload, HostEvent } from "@mako/host/contracts/host-events-boot"
import type { GitStatus } from "@mako/host/contracts/git-workspace-search"
import { ArtifactPreviews } from "@mako/host/workspaces/artifact-previews"
import { childBackend } from "@mako/host/workspaces/watch-backend"

const gitRunner = new Git()
const services = { git: gitRunner, previews: new ArtifactPreviews(() => []), watch: childBackend(), attachments: join(tmpdir(), "mako-test-attachments") }

const root = await realpath(await mkdtemp(join(tmpdir(), "mako-window-boot-")))
const originalCwd = process.cwd()
// The file watcher's child runs under tsx too, from the folder this test moves into.
if (process.env.TSX_TSCONFIG_PATH) process.env.TSX_TSCONFIG_PATH = resolve(process.env.TSX_TSCONFIG_PATH)
/** Starting a host waits for its file watcher, which takes a process; held Git never resolves at all. */
const held = (what: string) => delay(10_000, undefined, { ref: false }).then(() => { throw new Error(what) })
const git = Promise.withResolvers<GitStatus>()
const gitRoot = Promise.withResolvers<string | null>()
mock.method(WorkspaceGit.prototype, "root", () => gitRoot.promise)
mock.method(WorkspaceGit.prototype, "status", () => git.promise)
const clients = new WorkspaceClients(() => {}, services)
let payload: BootPayload
try {
  process.chdir(root)
  // Held Git promises reproduce the live failure without touching a real repo.
  const pool = await Promise.race([
    clients.ready("fixture"),
    held("Window startup waited for Git discovery"),
  ])
  payload = {
    tabs: pool.snapshots(), activeTabId: pool.activeId,
    live: [], models: [], platform: "darwin", archives: { revision: 0, keys: [] },
  }
  assert.equal(payload.tabs[0]?.git, undefined, "Pending Git is not reported as a clean worktree")
  assert.equal(payload.tabs[0]?.session.meta.cwd, root)
  const opened = await Promise.race([
    pool.open({ cwd: root }),
    held("Opening another tab waited for Git status"),
  ])
  assert.equal(opened.git, undefined, "An unfinished Git read must not become a clean worktree")
  await Promise.race([
    pool.active.setCwd(root),
    held("Workspace restoration waited for Git status"),
  ])
} finally {
  await clients.dispose()
  process.chdir(originalCwd)
  mock.restoreAll()
  gitRoot.resolve(null)
  git.resolve({ cwd: root, ahead: 0, behind: 0, files: [] })
  await rm(root, { recursive: true, force: true })
}

let gitReads = 0
let answer = Promise.withResolvers<BootPayload>()
let receive: (event: HostEvent) => void = () => {}
const background = () => new Promise<never>(() => {})
Object.assign(globalThis, {
  window: {
    addEventListener: () => {},
    dispatchEvent: () => true,
    mako: {
      daemonStatus: background,
      heldWrites: async () => [],
      unfollowThread: async () => {},
      // One subscriber at a time, as the bridge's shared events hold one; leaving stops its events, as the preload's does.
      onEvent: (callback: typeof receive) => { receive = callback; return () => { if (receive === callback) receive = () => {} } },
      boot: () => answer.promise,
      setCwd: async () => payload.tabs[0],
      harnessProfiles: async () => [], harnessUpdates: background,
      openTab: async () => ({ ...payload.tabs[0], id: "new-tab", git: undefined }),
      gitStatus: () => { gitReads++; return background() }, updateState: background,
      lifecycleState: background, installationState: background,
      automations: background, threads: background, harnessDescriptors: background, nativeRequests: background,
    },
  },
})
const { actions, store } = await import("../src/state/session.ts")
const { hostConnectionStore } = await import("../src/state/host-connection.ts")
const { claimOpen } = await import("../src/state/screen-origin.ts")
const schedule = globalThis.setTimeout
mock.method(globalThis, "setTimeout", (callback: () => void, ms: number) => schedule(callback, ms === 45_000 ? 5 : ms))
try {
  const boot = actions.boot()
  const dispose = await boot
  assert.equal(store.get().phase, "detached")
  answer.resolve(payload)
  await tick()
  assert.equal(store.get().phase, "ready", "Late boot response must restore the conversation view")
  assert.equal(store.get().fault, undefined)
  assert.equal(hostConnectionStore.get().kind, "connected")
  dispose()

  store.set({ phase: "booting", meta: undefined })
  answer = Promise.withResolvers<BootPayload>()
  const older = answer
  const failedBoot = actions.boot()
  const disposeFailed = await failedBoot
  answer = Promise.withResolvers<BootPayload>()
  receive({ type: "host-reconnected" })
  answer.resolve(payload)
  await tick()
  assert.equal(store.get().phase, "ready", "Reconnection must clear a previous boot failure")
  assert.equal(store.get().fault, undefined)
  assert.equal(store.get().platform, "darwin")
  older.reject(new Error("Old boot failed after reconnection"))
  await tick()
  assert.equal(store.get().phase, "ready", "Stale failures must not undo successful recovery")
  disposeFailed()

  answer = Promise.withResolvers<BootPayload>()
  const stale = answer
  const staleBoot = actions.boot()
  answer = Promise.withResolvers<BootPayload>()
  const latestBoot = actions.boot()
  const latest = { ...payload, platform: "linux" as const }
  answer.resolve(latest)
  const disposeLatest = await latestBoot
  stale.resolve(payload)
  const disposeStale = await staleBoot
  assert.equal(store.get().platform, "linux", "An older successful boot must not overwrite a newer one")
  disposeStale()
  const before = gitReads
  assert.equal(await actions.openTab(claimOpen(), { cwd: root }), true)
  assert.equal(store.get().meta?.cwd, root)
  assert.equal(store.get().git, undefined, "The new composer renders while Git is pending")
  assert.equal(gitReads, before + 1, "New requests Git after adopting the tab")

  // The host says it is back, but the window's boot fails on the way: the window tries again by itself rather than
  // keeping the banner up until a reload, since nothing will say the host is back a second time.
  const until = async (predicate: () => boolean, what: string) => {
    const deadline = Date.now() + 5_000
    while (!predicate()) { assert.ok(Date.now() < deadline, what); await delay(10) }
  }
  // The stream back is the host back: a boot that takes seconds on a busy host doesn't keep the banner up that long.
  receive({ type: "host-disconnected", message: "fixture outage" })
  answer = Promise.withResolvers<BootPayload>()
  receive({ type: "host-reconnected" })
  assert.equal(hostConnectionStore.get().kind, "connected", "the banner comes down as the stream attaches, before the boot answers")
  answer.resolve(payload)
  await tick()
  receive({ type: "host-disconnected", message: "fixture outage" })
  const lost = hostConnectionStore.get()
  assert.ok(lost.kind === "disconnected" && lost.stage === "quiet", "a drop starts quiet: the title bar alone says it")
  assert.ok(lost.kind === "disconnected" && lost.message === "fixture outage" && lost.since <= Date.now(), "lost, since when it was lost")
  receive({ type: "host-disconnected", message: "fixture outage again" })
  const again = hostConnectionStore.get()
  assert.ok(again.kind === "disconnected" && again.since === lost.since, "a second word while lost keeps when it was lost")
  answer = Promise.withResolvers<BootPayload>()
  answer.promise.catch(() => {})
  answer.reject(new Error("The boot dropped on its way"))
  receive({ type: "host-reconnected" })
  await until(() => {
    const connection = hostConnectionStore.get()
    return connection.kind === "disconnected" && connection.message === "The boot dropped on its way"
  }, "the failed boot is shown")
  answer = Promise.withResolvers<BootPayload>()
  answer.resolve(payload)
  await until(() => hostConnectionStore.get().kind === "connected", "a failed reconnect is tried again until the banner clears")
  // The window's boot listens until the window goes, as the desk's does; the events above reached it.
  disposeLatest()
  console.log("Window boot: held Git cannot block startup or workspace restoration; late replies and reconnections recover; stale attempts cannot overwrite recovery; a reconnect whose boot failed is tried again")
} finally {
  mock.restoreAll()
}

// Passed: the file watcher's child (Linux's, which the first part started) is let go only after its idle 30 s, which this
// check doesn't measure; waiting it out made 2 s of checks take 62 in CI.
process.exit(0)
