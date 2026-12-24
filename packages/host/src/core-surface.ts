import type { Core } from "./core.js"
import { encodeRuntimeValue } from "./contracts/runtime-value.js"
import { sessionAccessTier } from "./contracts/access.js"
import { homedir } from "node:os"
import type { RoutedCall } from "./transport/index.js"
import { heavy } from "./base/heavy-packages.js"
import { hostLog, hostWarn } from "./base/host-log.js"
import { MachineAccounts } from "./harnesses/index.js"
import type { HostChannel } from "./contracts/host-call-inputs.js"
import { readSignedFile, readWindowFile, runBaseSetup, RecipeApprovals, failedWords } from "./workspaces/index.js"
import { withHostClient } from "./base/host-client.js"
import type { MachineGatewayLink } from "./usage/index.js"
import { followMachineLink, installCloudSignIns, PreferenceStore } from "./harnesses/index.js"
import type { MachineRefresh } from "./contracts/machine-agent.js"
import { onMac } from "./base/platform.js"
import type { LifecycleWork } from "./contracts/app-lifecycle.js"
import type { Control } from "./control/index.js"
import type { SimulatorCaller, SimulatorsListed } from "./contracts/simulators.js"
import { controlVideoMedia } from "./control/load.js"
import { SHUTDOWN_HOLD_MS, SessionPublisher } from "./conversations/index.js"
import { McpSignIns } from "./tools/index.js"
import { ARTIFACTS_WORK, MachineArtifacts } from "./media/index.js"
import { machineRecords, type CoreShell } from "./core-parts.js"
import type { AgentHost, Automations, CheckoutRefreshes, ConversationFiles, MediaRenditions, OwnedFiles, WorkspaceClients, WorkspaceMovers, Workspaces } from "./workspaces/index.js"
import type { BorrowedSimulators } from "./control/load.js"
import type { CloudConversations, CloudHandOffs, Conversations, KeepAwake, ListedRepositories, MachinePeers, MachineTracker, SleepHandOff } from "./conversations/index.js"
import type { DesktopHistory, HostTelemetry, MachineWorkspace, Usage, UsageDigestUpload } from "./usage/index.js"
import type { Domain } from "./base/host-domains.js"
import type { Git } from "@mako/git"
import type { Harnesses, MachineRules, ProviderHost } from "./harnesses/index.js"
import type { HostJobs } from "./base/host-jobs.js"
import type { HostMethods } from "./transport/index.js"
import type { HostSecretStore } from "./base/host-secrets.js"
import type { LateParts } from "./core-parts.js"
import type { NativeUnknown } from "./base/native-unknown.js"
import type { ProviderChildren } from "./base/provider-children.js"
import type { StreamMismatches } from "./base/stream-mismatches.js"
import type { ThreadCatalog, Threads } from "./threads/index.js"
import type { Tools } from "./tools/index.js"
import type { TurnMedia } from "./media/index.js"
import type { WakeWatch } from "./base/wake.js"
import type { Application } from "./application/index.js"

/** A Fin's notice on its way to the account, as a cloud machine's work lists it: nothing a person stops, and never a wait. */
const NOTICE_WORK: LifecycleWork = { id: "notice:post", token: "notice:post", title: "Sending a Fin's report to the Thread that started it", provider: "", cwd: "", status: "finishing", stoppable: false }
/** When a stop still running says where it is: well before the 15 s a machine's agent or a test waits for it. */
const STOP_SLOW_MS: readonly number[] = [2_000, 10_000]

/** What the core's surface reads: nearly every part the host asks of its core after start. */
interface CoreSurfaceParts {
  route: (channel: HostChannel, args: unknown[]) => Promise<RoutedCall>
  opened: Conversations
  withHost: <T>(run: (host: AgentHost) => T | Promise<T>) => Promise<T>
  renditions: MediaRenditions
  owned: OwnedFiles
  children: ProviderChildren
  live: Conversations["live"]
  apiRunOfConversation: (conversationId: string) => { key: string; name: string; places: string[]; handed?: string | undefined; } | undefined
  threads: Threads
  late: LateParts
  workspaceMovers: WorkspaceMovers
  desktopHistory: DesktopHistory
  cloudConversations: CloudConversations | undefined
  workspaceClients: WorkspaceClients
  control: Domain<Control>
  openControlNow: () => Promise<Control>
  borrowedSimulators: BorrowedSimulators | undefined
  harnesses: Harnesses
  tools: Tools
  machineAccounts: MachineAccounts | undefined
  providerHost: ProviderHost
  shell: CoreShell
  workspaces: Workspaces
  git: Git
  recipeApprovals: RecipeApprovals
  checkoutRefreshes: CheckoutRefreshes
  linkMachine: (link: MachineGatewayLink | null) => void
  usageDigest: UsageDigestUpload
  machinePeers: MachinePeers | undefined
  preferences: PreferenceStore
  machineLink: () => MachineGatewayLink | null
  machineRules: MachineRules | undefined
  catalog: ThreadCatalog
  machineTracker: MachineTracker | undefined
  machineArtifacts: MachineArtifacts | undefined
  machineWorkspace: MachineWorkspace
  workspaceAutomations: Automations
  application: Application
  sessions: SessionPublisher
  cloudHandOffs: CloudHandOffs | undefined
  jobs: HostJobs
  unwatchSaves: (() => void) | undefined
  methods: HostMethods
  wake: WakeWatch
  repositories: ListedRepositories
  sleepHandOff: SleepHandOff | undefined
  keepAwake: KeepAwake | undefined
  telemetry: HostTelemetry
  usage: Usage
  unfollowEffects: (() => void) | undefined
  unfollowBounds: (() => void) | undefined
  unfollowBuilds: () => void
  unfollowMcpSetup: (() => void) | undefined
  mcpSignIns: McpSignIns
  secrets: HostSecretStore
  conversationFiles: ConversationFiles
  turnMedia: TurnMedia
  unfollow: (() => void)[]
  unknown: NativeUnknown
  mismatches: StreamMismatches
}

/**
 * The core as the host reaches it (`Core`): the router, windows' files and history, peers and sessions, control,
 * a cloud machine's link, saves and workspace, the work that holds a quit, and the stop that closes every part in turn.
 * The gateway link's cell stays in openCore; `linkMachine` sets it.
 */
export function coreSurface({ route, opened, withHost, renditions, owned, children, live, apiRunOfConversation, threads, late, workspaceMovers, desktopHistory, cloudConversations, workspaceClients, control, openControlNow, borrowedSimulators, harnesses, tools, machineAccounts, providerHost, shell, workspaces, git, recipeApprovals, checkoutRefreshes, linkMachine, usageDigest, machinePeers, preferences, machineLink, machineRules, catalog, machineTracker, machineArtifacts, machineWorkspace, workspaceAutomations, application, sessions, cloudHandOffs, jobs, unwatchSaves, methods, wake, repositories, sleepHandOff, keepAwake, telemetry, usage, unfollowEffects, unfollowBounds, unfollowBuilds, unfollowMcpSetup, mcpSignIns, secrets, conversationFiles, turnMedia, unfollow, unknown, mismatches }: CoreSurfaceParts): Core {
  // A renewed credential is the same machine: its preferences keep their account, so a move's check under way goes on.
  const machinePreferencesLinked = followMachineLink(preferences, machineLink)
  return {
    route,
    presentHistory: (value) => opened.history.present(value),
    file: (request, client = "web") => withHostClient(client, () => readWindowFile(request, withHost, renditions, owned)),
    signedFile: (request) => withHostClient("gateway:files", () => readSignedFile(request, renditions, owned)),
    peerAgents: (pids) => {
      const lineage = new Set(pids)
      return children.processes().flatMap((child) => {
        if (!lineage.has(child.pid)) return []
        const session = live.session(child.owner)
        // A harness process of a conversation this host runs, at its access; one it can't read is held to asking.
        const bound = apiRunOfConversation(child.owner)
        return session ? [{ conversation: child.owner, access: sessionAccessTier(session) ?? "ask", ...(bound && { apiRun: bound.name }) }] : []
      })
    },
    anyLimitedAgent: () => children.processes().some((child) => {
      const session = live.session(child.owner)
      return session !== undefined && ((sessionAccessTier(session) ?? "ask") !== "full" || apiRunOfConversation(child.owner) !== undefined)
    }),
    conversationOfSession: (session) => threads.store?.conversationsOf(session).at(-1),
    sessionLive: (session) => {
      const conversation = threads.store?.conversationsOf(session).at(-1)
      return conversation !== undefined && late.archivedHere?.(conversation) !== true
    },
    disconnected: (client) => {
      workspaceMovers.outputHints?.reconcile()
      desktopHistory.disconnect(client)
      cloudConversations?.disconnected(client)
      void workspaceClients.release(client)
    },
    // The desktop app attaching is a use of control, whose channel answers it: the request waits for the load.
    desktop: (request, response) => {
      void control.load("the desktop app attached").then((opened) => opened.desktop.attach(request, response), () => {
        response.writeHead(503, { connection: "close" }).end()
      })
    },
    openControl: openControlNow,
    // Every window asks which simulators there are as it opens, to offer its Simulator panel or not. Only a Mac runs
    // any, and only a cloud Thread's machine borrows one: anywhere else there are none for the person, which a window
    // hears without control loading to say so. An agent's own asking, and another device's, go to control.
    knownWithoutControl: (channel, args) => {
      if (channel !== "mako:simulators-list" || onMac() || borrowedSimulators) return undefined
      // SAFETY: the dispatcher parsed this call's arguments with `mako:simulators-list`'s schema before asking.
      const [caller] = args as [SimulatorCaller]
      if (caller.kind !== "person" || caller.via) return undefined
      return encodeRuntimeValue({ hosts: [], simulators: [], consent: "allowed" } satisfies SimulatorsListed)
    },
    /**
     * On a cloud machine, before it says it's ready: every heavy package a start loads, and each harness's version,
     * which runs its binary. A snapshot taken after, as the machine image's is, wakes with all of it loaded: modules
     * in the host's memory, binaries in the page cache. A copy's start loaded them cold, a second or more each.
     */
    warm: async () => {
      const loads = Object.entries(heavy).filter(([key]) => key !== "keyring").map(([, lazy]) => lazy.load("warm the machine").then(() => lazy.name))
      const loaded = (await Promise.allSettled(loads)).flatMap((result) => (result.status === "fulfilled" ? [result.value] : []))
      await harnesses.updates.refresh().catch(() => undefined)
      // And every harness's MCP servers, two listed by running their CLIs. Not the harnesses' binaries whole: a copy
      // restores memory as it's touched, and one harness's handshake on a copy of an image that held every binary took
      // 1.4 to 3.0 s, against 0.4 to 2.6 s on one that didn't (2026-10-20).
      await tools.mcp.discover(homedir()).catch(() => undefined)
      return [...loaded, "harness versions", "MCP servers"]
    },
    installCloudSignIns: async (signIns, place, accounts, wanted) => {
      if (wanted) machineAccounts?.connect(wanted)
      const placed = machineAccounts ? machineAccounts.given(signIns, accounts) : signIns
      const installed = await installCloudSignIns(providerHost.accountCapabilities, placed, place)
      machineAccounts?.installed(installed)
      late.machineSignIns = installed
      // What each harness can run as just changed: Settings and new Threads read it again, once no start is waiting.
      // A start reads its own harness's profile under its new sign-in itself. On a machine, sign-ins come as it
      // enrols, just before its first start, and every harness's discovery at once doubled that start (2026-10-20).
      void shell.foreground.idle().then(() => harnesses.profiles.all(true)).catch(() => undefined)
      // Work a harness held on a sign-out goes on with what the account just gave: a machine can't renew an access token
      // the account's refresher retired, and waiting for the person to press Resume was "log in again" (2026-11-30).
      for (const install of installed)
        if (install.status === "installed") void late.conversations?.live.signInsRenewed(install.harness).catch((error: Error) => hostWarn("machine", "held work didn't go on with the account's sign-in", { harness: install.harness, error: error.message }))
      return installed
    },
    prefetchStart: async (harness) => {
      // Beside the harness's own: what every start loads into the host first, Mako's MCP servers.
      void late.agentServers?.warm().catch((error: Error) => hostWarn("machine", "Mako's MCP servers weren't warmed", { error: error.message }))
      return harnesses.host.liveDrivers.runAhead(harness, (await harnesses.tools.account(harness)).env, homedir())
    },
    prefetchSignedIn: async (harness) => harnesses.host.liveDrivers.signedInAhead(harness, (await harnesses.tools.account(harness)).env),
    /**
     * Every harness's MCP servers as a start in `path` reads them. Codex and Grok list theirs by running their CLIs,
     * 1.5 to 3.5 s on a copy (2026-10-20); a copy of a base made after this finds the listing in its host's memory,
     * and its user root's file (`mcpListingsPath`), kept while nothing either CLI reads has changed.
     */
    prepareFolder: async (path, setup) => {
      await tools.mcp.discover(path)
      // Asked for (protocol 13), the setup's base steps, so every Thread started from the snapshot finds them done.
      if (!setup) return undefined
      const processes = workspaces.processes
      const asked: Parameters<typeof runBaseSetup>[0] = { git, path, env: process.env, approvals: recipeApprovals }
      if (setup.version !== undefined && setup.recipe !== undefined) asked.given = { version: setup.version, recipe: setup.recipe }
      if (processes) asked.done = { read: async (checkout) => (await processes.prepared(checkout)).done, save: (checkout, done) => processes.savePrepared(checkout, { done }) }
      return runBaseSetup(asked)
    },
    refreshMachine: async (path, why) => {
      const run = await checkoutRefreshes.run(path, why)
      if (!run) return undefined
      const refreshed: MachineRefresh = { at: new Date(run.at).toISOString(), why, ok: run.ok, ms: run.ms }
      const failed = failedWords(run)
      if (failed) refreshed.failed = failed
      return refreshed
    },
    machineLinked: async (link) => {
      linkMachine(link)
      if (link) usageDigest.linked()
      // Linked, or its credential renewed: the notices a Fin here kept for its Apex go now, not at their next retry.
      if (link) late.conversations?.agents?.accountLinked()
      if (link) machinePeers?.linked()
      machinePreferencesLinked()
      if (link) machineRules?.linked()
      await catalog.syncRecords(machineRecords(link) ?? null)
    },
    machineResumed: () => preferences.resumed(),
    restoreMachineSave: async (link, generation) => machineTracker?.restore(link, generation),
    machineSaves: machineTracker && {
      working: (busy) => machineTracker?.saves.working(busy),
      settle: (why) => machineTracker?.saves.settle(why) ?? Promise.resolve(),
    },
    machineArtifacts,
    machineWorkspaceFailed: (problem, reason) => machineWorkspace.failed(problem, reason),
    machineCarriedFiles: (files) => {
      late.machineCarried = files
    },
    openMachineWorkspace: async (path, folder) => {
      // The person's rules for the project, read before its Thread's first turn.
      void machineRules?.read(path)
      await workspaceClients.home(path)
      await workspaceAutomations.opened(path)
      machineWorkspace.opened(path, folder)
    },
    media: controlVideoMedia(() => control.current()?.previews),
    activeWork: () => application.lifecycle.snapshot().work.length > 0,
    deskBrowsing: () => control.current()?.deskBrowsing() ?? false,
    // A Fin's notice on its way to the account is work too, though no turn runs: its machine isn't paused mid-post.
    // So is a turn's artifacts going up: the machine pauses only once they're kept (`RunArtifacts`).
    work: () => [...application.lifecycle.snapshot().work, ...(late.conversations?.agents?.posting() ? [NOTICE_WORK] : []), ...(late.runArtifacts?.copying() ? [ARTIFACTS_WORK] : [])],
    sessions,
    lifecycleBlocked: () => application.lifecycle.blocked,
    async stop() {
      // A stop that runs long says where it is and what it waits on, so a host killed for it leaves the reason logged.
      let step = "waiting for a handoff under way"
      // A shutdown's handoff goes on as the system stops the host: what it still sends to the cloud, its hold at most.
      await cloudHandOffs?.underWay(Date.now() + SHUTDOWN_HOLD_MS)
      step = "closing the record of changes"
      /** What the stop's drain still waits on, by name, for the line a slow one writes. */
      const waiting = new Set<string>()
      const named = <T>(name: string, work: Promise<T>) => {
        waiting.add(name)
        return work.finally(() => waiting.delete(name))
      }
      const slow = STOP_SLOW_MS.map((ms) => setTimeout(() => hostWarn("lifecycle", "stopping is slow", {
        ms, step, on: shell.work.openWork?.().join(", ") || "no named work",
        ...waiting.size && { waiting: [...waiting].join(", ") },
        ...shell.stopping.stillStopping().length && { cancelling: shell.stopping.stillStopping().join(", ") },
      }), ms))
      try {
        jobs.stop()
        // Settings scans are among the calls we drain. Cancel them before waiting for those calls.
        workspaces.retention?.close()
        machineTracker?.saves.stop()
        unwatchSaves?.()
        const callsDrained = methods.close()
        const outsideDrained = shell.stopping.stop()
        void outsideDrained.catch(() => {})
        wake.stop()
        repositories.stop()
        sleepHandOff?.stop()
        keepAwake?.stop()
        step = "waiting for the calls under way and the providers' drains"
        const drained = await Promise.allSettled([named("calls under way", callsDrained), named("outside work", outsideDrained), named("telemetry", telemetry.close()), named("usage", (usageDigest.close(), usage.close()))])
        // Turn-end marks, effects and bounds still arrive while outside work and host calls drain.
        unfollowEffects?.()
        unfollowBounds?.()
        unfollowBuilds()
        unfollowMcpSetup?.()
        mcpSignIns.close()
        step = "closing the record of changes"
        await late.attribution?.close().catch((error: Error) => hostWarn("attribution", "the journal did not close cleanly", { error: error.message }))
        const failedDrains = drained.flatMap(result => result.status === "rejected" ? [result.reason] : [])
        if (failedDrains.length) throw new AggregateError(failedDrains, "Host calls or outside work did not drain cleanly", { cause: failedDrains[0] })
        // Deliver their stopping answers before the socket's generic reconnect farewell.
        await new Promise<void>((resolve) => setImmediate(resolve))
        shell.closeSocket()
        step = "closing the conversations"
        sessions.close()
        const cloudKept = cloudConversations?.dispose()
        late.agentServers?.close()
        threads.close()
        await workspaces.close()
        await secrets.close?.()
        conversationFiles.close()
        turnMedia.close()
        void workspaceClients.dispose()
        // What an owner left running ends with the host rather than outliving it; children that exited while stopping
        // have left the registry by now.
        step = "ending what providers left running"
        await children.end()
        await shell.stopping.groups?.settled()
        for (const stop of unfollow) stop()
        step = "writing what it kept"
        await Promise.all([unknown.flush(), mismatches.flush(), cloudKept])
      } finally {
        sessions.close()
        for (const timer of slow) clearTimeout(timer)
      }
      hostLog("lifecycle", "stopped")
    },
  }
}
