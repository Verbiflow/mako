import type { ThreadId } from "./contracts/thread-identity.js"
import { checkoutConversations, openWorkspaces, RecipeApprovals } from "./workspaces/index.js"
import { PreferenceStore } from "./harnesses/index.js"
import { hostPlatform, onMac } from "./base/platform.js"
import { localWords } from "@mako/protocol/computer-words"
import type { CoreShell } from "./core-parts.js"
import type { KeptServers, LiveHistory, ProcessReader, ProjectVariables, RecipeAccounts, WatchedTrees } from "./workspaces/index.js"
import type { Git } from "@mako/git"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { pathInside } from "./contracts/worktree-paths.js"
import type { HostJobs } from "./base/host-jobs.js"
import type { LateParts } from "./core-parts.js"
import type { ThreadStore } from "./threads/index.js"

/** What the workspaces domain and recipe approvals read of the core. */
interface CoreWorkspacesParts {
  keptServers: KeptServers | undefined
  git: Git
  preferences: PreferenceStore
  config: HostConfig
  probes: ProcessReader
  projectVariables: ProjectVariables | undefined
  environment: HostEnvironment
  recipes: RecipeAccounts
  fixtureDesk: boolean
  store: ThreadStore | null
  jobs: HostJobs
  shell: CoreShell
  emit: (event: HostEvent, client?: string) => void
  conversationsIn: (path: string, status: (value: string) => boolean) => string[]
  late: LateParts
  watchBackend: ReturnType<WatchedTrees["over"]>
  liveHistory: LiveHistory | undefined
  watchedTrees: WatchedTrees
  trace: (stage: string) => void
}

/**
 * The workspaces domain (`openWorkspaces`): projects, checkouts, apps and their recipes, and file watches, with
 * the person's approvals of committed recipes it runs them by.
 */
export function openCoreWorkspaces({ keptServers, git, preferences, config, probes, projectVariables, environment, recipes, fixtureDesk, store, jobs, shell, emit, conversationsIn, late, watchBackend, liveHistory, watchedTrees, trace }: CoreWorkspacesParts) {
  // The person's approvals of committed recipes, kept with the account's preferences (`recipes.approved`): a cloud
  // machine reads them to run a committed recipe only as they approved it, and never writes them.
  const recipeApprovals = new RecipeApprovals(git, {
    read: () => preferences.value("recipes.approved"),
    ...config.machineAgentFd === undefined
      ? { write: async (next) => { await preferences.set("recipes.approved", next) } }
      : { refresh: () => preferences.sync() },
  })
  const workspaces = openWorkspaces({
    git,
    probes,
    ...(projectVariables && { variables: (checkout: string, thread: ThreadId) => projectVariables.prepare(checkout, thread) }),
    dataRoot: environment.dataRoot,
    recipes,
    approvals: recipeApprovals,
    // A recipe runs as its place says: a cloud machine's host is started by the machine's agent.
    where: { place: config.machineAgentFd === undefined ? "local" : "cloud", platform: onMac() ? "mac" : hostPlatform() === "linux" ? "linux" : "other" },
    readOnly: fixtureDesk,
    ...(keptServers && { keptServers }),
    store,
    jobs,
    subscribed: shell.subscribed,
    emit,
    inUse: async (path) => conversationsIn(path, (status) => status !== "closed"),
    checkoutOwner: thread => late.cloudConversations
      ? late.cloudConversations.checkoutOwner(thread, store?.markEntry(thread), store?.thread(thread)?.sessions)
      : store?.markEntry(thread),
    currentMark: (thread, held) => late.cloudConversations
      ? late.cloudConversations.retirementMark(thread, store?.markEntry(thread), store?.thread(thread)?.sessions, held)
      : store?.markEntry(thread),
    settleJournals: async () => late.conversations?.settleJournals(),
    finished: (thread) => late.conversations?.finishedThreadAt(thread),
    archived: (id) => late.archivedHere?.(id),
    scratchOwner: (thread) => {
      const quietAt = late.conversations?.scratchQuietSince(thread)
      return quietAt === undefined ? undefined : { quietAt, finishedAt: late.conversations?.finishedThreadAt(thread) }
    },
    // The account as cold Threads' worktrees reach it: only on the cloud plan, signed in on this device.
    coldAccount: () => {
      const cloud = late.cloud
      const { sendDeviceCheckpoint, deviceCheckpointBytes, readDeviceCheckpoint } = cloud ?? {}
      if (!cloud || !sendDeviceCheckpoint || !deviceCheckpointBytes || !readDeviceCheckpoint) return undefined
      return {
        unavailable: async () => {
          const blocked = await (cloud.cloudBlocked?.() ?? Promise.resolve("signed-out" as const)).catch(() => "signed-out" as const)
          return blocked === "no-cloud" ? "Cold Threads go to your Mako cloud on the cloud plan." : blocked ? localWords("This Mac isn't signed in to the Mako cloud.") : undefined
        },
        send: async (checkpoint, file) => { await sendDeviceCheckpoint(checkpoint, file) },
        heldBytes: (sha256) => deviceCheckpointBytes(sha256),
        read: (sha256, file) => readDeviceCheckpoint(sha256, file),
      }
    },
    retirementUsers: async (path, thread) => (late.conversations?.live.listed() ?? [])
      .filter(({ session }) => (session.connection === "connected" || session.connection === "starting" || session.status === "running" || session.status === "starting") && (pathInside(path, session.cwd) || (thread !== undefined && store?.journalPlacement(session.id)?.thread === thread)))
      .map(() => "an open provider"),
    working: async (path) => conversationsIn(path, (status) => status === "running"),
    workingFolders: async () => (late.conversations?.live.listed() ?? []).filter(({ session }) => session.status === "running").map(({ session }) => session.cwd),
    workingThreads: () => (late.conversations?.live.listed() ?? []).flatMap(({ session }) => {
      const thread = session.status === "running" ? store?.journalPlacement(session.id)?.thread : undefined
      return thread ? [thread] : []
    }),
    conversations: checkoutConversations({
      summaries: () => late.conversations?.live.summaries() ?? [],
      relocation: (id) => late.conversations?.live.relocation(id) ?? { kind: "never", reason: "isn't open" },
      relocate: async (id, cwd) => late.conversations?.live.relocate(id, cwd),
    }),
    cleanup: (path) => late.movers?.appTools?.cleanup(path),
    // A move's division of a checkout is read on the journal's reader: on this thread, 553 changed files held it 558 ms.
    ledger: () => {
      const attribution = late.attribution
      return attribution && {
        settled: (checkouts) => attribution.settled(checkouts),
        track: (checkout) => attribution.track(checkout),
        head: (repository) => attribution.head(repository),
        mako: (write) => attribution.mako(write),
        readBack: (checkout, budgetMs) => attribution.readBack(checkout, budgetMs),
        moved: (move) => attribution.moved(move),
        partition: (checkout, thread, options) => attribution.partitionOffLoop(checkout, thread, options),
        shares: (checkout, thread) => attribution.sharesOffLoop(checkout, thread),
      }
    },
    watch: watchBackend,
    ...liveHistory && { liveHistory },
    trees: watchedTrees,
  })
  late.done = workspaces.done
  trace("harnesses and workspaces opened")
  return { workspaces, recipeApprovals }
}
