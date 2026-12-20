import type { PeerAgent } from "./transport/index.js"
import { untilStopped } from "./base/host-stopping.js"
import type { EncodedValue } from "./contracts/runtime-value.js"
import { join } from "node:path"
import type { RoutedCall, startWebHost } from "./transport/index.js"
import { redactHeld } from "./base/variable-values.js"
import type { ThreadId } from "./contracts/thread-identity.js"
import { hostLog, hostWarn } from "./base/host-log.js"
import { fetchOwnCopies, MachineAccounts } from "./harnesses/index.js"
import type { HostChannel } from "./contracts/host-call-inputs.js"
import { declareAttributionMethods, harnessStores, openAttribution, writtenPaths } from "./attribution/index.js"
import { watchTree, watchOutsideGitDir, checkoutConversations, openWorkspaces, RecipeApprovals } from "./workspaces/index.js"
import type { ThreadRef } from "@mako/sessions"
import { unreadCounts } from "@mako/sessions/unread-index"
import { watchWake } from "./base/wake.js"
import { declareTelemetryMethods, type MachineGatewayLink } from "./usage/index.js"
import { liveToolEffects, mcpSetupFailures, liveCallBounds, AccessChoiceStore, declareAccessChoiceMethods, PreferenceStore, declarePreferenceMethods, type CloudSignInPlace, type PrefetchOutcome } from "./harnesses/index.js"
import type { CloudAccountSignIn, CloudSignIn, CloudSignInInstall, CloudWantedAccount } from "./contracts/cloud-sign-ins.js"
import type { CarriedFile, MachineRefresh, PreparedSetup } from "./contracts/machine-agent.js"
import { hostPlatform, onMac } from "./base/platform.js"
import type { LifecycleWork } from "./contracts/app-lifecycle.js"
import type { Control } from "./control/index.js"
import type { MediaHandler } from "@mako/protocol"
import { SessionPublisher } from "./conversations/index.js"
import { McpSignIns, declareMcpSignInMethods } from "./tools/index.js"
import { hostCommand } from "./base/host-command.js"
import { MachineArtifacts } from "./media/index.js"
import { localWords } from "@mako/protocol/computer-words"
import { hostRoute } from "./core-route.js"
import type { CoreShell } from "./core-parts.js"
import { openApplication } from "./core-application.js"
import { declareCoreConversationMethods } from "./core-conversation-methods.js"
import { openHistories } from "./core-histories.js"
import { openUsage } from "./core-usage.js"
import { openArrivals } from "./core-arrivals.js"
import { declareGitAndSetupMethods } from "./core-git-methods.js"
import { openControlAndFiles } from "./core-control.js"
import { openConversationTools } from "./core-conversation-tools.js"
import { openAutomations } from "./core-automations.js"
import { openHandOffs } from "./core-hand-offs.js"
import { openAgentTools } from "./core-agent-tools.js"
import { openCloudMoves } from "./core-cloud-moves.js"
import { openCoreConversations } from "./core-conversations.js"
import { openCloudConversations } from "./core-cloud-conversations.js"
import { openCarried } from "./core-carried.js"
import { openSessions } from "./core-sessions.js"
import { openAccount } from "./core-account.js"
import { openCoreThreads } from "./core-threads.js"
import { openCoreBase } from "./core-base.js"
import { advertiseThisMac } from "./core-advertiser.js"
import { coreSurface } from "./core-surface.js"

/** How long after start the held messages the last host left are first looked at for their time. */
const HELD_WAKES_AFTER_START_MS = 2_000
/** How long after the core opens the host starts loading what a first launch loads (`HostWarmer`): past a window's opening calls. */
const WARM_AFTER_READY_MS = 1_000
/**
 * How long attribution's read of the catalog stands with nothing said to move it (`cataloguedRows`): a safety net, not a
 * refresh. Rows the catalog moves are put in place, placements move it, and a folder's worktree origin is read once and
 * kept (`WorktreeOrigins.of`; only a missing folder is looked for again, and its session's next write moves its row).
 * At 30 s it was the one thing still listing the catalog whole: every 30 s, about 170 ms, on a quiet host.
 */
const CATALOGUED_FRESH_MS = 10 * 60_000

/** The domains every window uses, built together, and what the socket asks of them. */
export interface Core {
  route(channel: HostChannel, args: unknown[]): Promise<RoutedCall>
  presentHistory<Result>(value: Result): Result
  /** What a window on this Mac reads: a signed file, or a path in its open workspace (`readWindowFile`). */
  file(request: Request, client?: string): Promise<Response>
  /** What the gateway's link reads: only a file whose signed URL this host issued (`readSignedFile`). */
  signedFile(request: Request): Promise<Response>
  disconnected(client: string): void
  /** The conversations whose harness processes are among `pids`, with the access each runs on (`peerRefusal`). */
  peerAgents(pids: readonly number[]): PeerAgent[]
  /** The conversation a Session of this host's runs in. */
  conversationOfSession(session: string): string | undefined
  /** Whether a Session runs here and its Thread isn't archived: a proof of one that doesn't proves nothing. */
  sessionLive(session: string): boolean
  desktop: NonNullable<Parameters<typeof startWebHost>[7]>
  /** Builds browser and computer use and declares its methods: the control domain's load, once (`CoreShell.control`). */
  openControl(): Promise<Control>
  /** A window's call to control whose answer is known before control loads (`HostMethodsOptions.knownUnloaded`). */
  knownWithoutControl(channel: HostChannel, args: unknown[]): EncodedValue | undefined
  /**
   * On a cloud machine: the sign-ins its agent was given, written where each harness reads them, and the accounts its
   * Thread is pinned to as the agent was given them by name (`MachineAccounts`). `wanted` hears what those accounts are.
   */
  installCloudSignIns(signIns: readonly CloudSignIn[], place: CloudSignInPlace, accounts?: readonly CloudAccountSignIn[], wanted?: (accounts: CloudWantedAccount[]) => void): Promise<CloudSignInInstall[]>
  /** On a cloud machine: loads what every start loads, before its image's snapshot; answers what it loaded. */
  warm(): Promise<string[]>
  /** On a cloud machine: the folder its agent prepared, where every client's tabs open. */
  openMachineWorkspace(path: string, folder?: string): Promise<void>
  /** On a cloud machine: why its agent couldn't make the Thread's folder, for whatever needs it to say. */
  machineWorkspaceFailed(problem: string, reason: string): void
  /** On a cloud machine: the project's carried files its agent placed in the checkout, with the variables each defines. */
  machineCarriedFiles(files: readonly CarriedFile[]): void
  /** On a cloud machine: the live video of its previews its Threads' clients watch. */
  media: MediaHandler
  /**
   * On a cloud machine: the gateway it works through, as its agent linked it. Its records are kept in step with its
   * Thread's there (`ThreadCatalog.syncRecords`), and its project's recipe with the account's (`RecipeAccounts`).
   */
  machineLinked(link: MachineGatewayLink | null): Promise<void>
  /**
   * On a cloud machine made to replace a lost one: its Thread's save of an earlier generation restored, before its
   * runtime connects (`restoreSave`); undefined when there was nothing to restore.
   */
  restoreMachineSave(link: MachineGatewayLink, generation: number): Promise<{ from: number; ms: number } | undefined>
  /** On a cloud machine: its tracker's saves, told whether anything works and asked for the save a turn's end waits for. */
  machineSaves: { working(busy: boolean): void; settle(why: string): Promise<void> } | undefined
  /** On a cloud machine: its recordings and artifacts, held to their caps. */
  machineArtifacts: MachineArtifacts | undefined
  /** On a project base's builder: what a start in `path` does first, done before its snapshot, with the recipe's setup. */
  prepareFolder(path: string, setup?: { version?: number; recipe?: unknown }): Promise<PreparedSetup | undefined>
  /** On a cloud machine: the recipe's refresh in its workspace, as it opens and as the machine wakes. */
  refreshMachine(path: string, why: string): Promise<MachineRefresh | undefined>
  /** On a cloud machine as it boots: what `harness`'s start runs first, run ahead (`startPrefetch`). */
  prefetchStart(harness: string): Promise<PrefetchOutcome | undefined>
  /** Then, once its sign-in is installed: what its start asks its service first (`startPrefetch.signedIn`). */
  prefetchSignedIn(harness: string): Promise<{ ms: number } | undefined>
  /** Work that holds a profile host up: turns, native runs, transfers. */
  activeWork(): boolean
  /** An agent using the desk browser, which also holds a profile host up. */
  deskBrowsing(): boolean
  /** That work, item by item, as the lifecycle lists it: what keeps a cloud machine running. */
  work(): LifecycleWork[]
  /** What tells the account's list of this host's Sessions, and relays a watched conversation to another device. */
  sessions: SessionPublisher
  lifecycleBlocked(): boolean
  /** Everything the core holds, released in order, with the socket. */
  stop(): Promise<void>
}

/** Each step of the core's opening as it ends, with how long it took since the last (`steps`), logged once it's open. */
function stepTimer() {
  const steps: string[] = []
  let at = performance.now()
  const step = (stage: string) => {
    if (process.env.MAKO_RUNTIME_TRACE === "1") console.info("[mako-runtime]", stage)
    const now = performance.now()
    steps.push(`${stage} ${Math.round(now - at)}`)
    at = now
  }
  return { step, steps }
}

/**
 * Threads, Conversations and the domains they're built with, in dependency
 * order, with their methods declared. It loads once the socket listens.
 */
export async function openCore(shell: CoreShell): Promise<Core> {
  const { step: trace, steps: coreSteps } = stepTimer()
  const { config, owner, methods, jobs, secrets } = shell
  const { environment, fixtureDesk } = config
  const { crashes } = owner
  /** On a cloud machine, the gateway it's linked through; a laptop has none and reaches the account as itself. */
  let gatewayLink: MachineGatewayLink | null = null
  const machineLink = () => gatewayLink
  const linkMachine = (link: MachineGatewayLink | null) => { gatewayLink = link }
  const { unknown, mismatches, commandGroups, providerHost, conversationFiles, emit, atWork, late, control, git, web, folderProjects, pinnedRoot, records, probes, recipes, watchReadings, watchBackend, liveHistory, watchedTrees, fileEvents, views, streams, accountProject, viewHints, accountProjects, deviceTrust, ownCapabilities, renditions, owned, machine, watchChild, staged, conversationsOpened, workspaceClients, writeHolds, machinePeers, machineRunner, linkMentionedIssues, admission, conversationsOpen, folderProject, toolRefusals, withHost, ready, machineWorkspace, workspace } = openCoreBase({ shell, machineLink, trace })
  const { projectVariables, store, watchedOrAtWork, conversationsIn, harnesses, catalog, threads, tools, children, variableValues, controlSessions, cloudMachine, apiRunOfConversation, pinApiRun, simulatorTools, simulatorAgent, borrowedSimulators, appUpdates, pinnedBuilds, linuxUpdates, unfollow } = await openCoreThreads({ environment, shell, unknown, mismatches, trace, commandGroups, fixtureDesk, config, providerHost, conversationFiles, emit, atWork, machineLink, late, control, git, web, secrets, folderProjects, pinnedRoot, records })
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
    store,
    jobs,
    subscribed: shell.subscribed,
    turnsNear: watchedOrAtWork,
    emit,
    inUse: async (path) => conversationsIn(path, (status) => status !== "closed"),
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
      .filter(({ session }) => (session.connection === "connected" || session.connection === "starting" || session.status === "running" || session.status === "starting") && (session.cwd === path || session.cwd.startsWith(`${path}/`) || (thread !== undefined && store?.journalPlacement(session.id)?.thread === thread)))
      .map(() => "an open provider"),
    working: async (path) => conversationsIn(path, (status) => status === "running"),
    workingFolders: async () => (late.conversations?.live.listed() ?? []).filter(({ session }) => session.status === "running").map(({ session }) => session.cwd),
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
    watchReadings,
    watch: watchBackend,
    ...liveHistory && { liveHistory },
    trees: watchedTrees,
    daemonRestarts: fileEvents,
  })
  trace("harnesses and workspaces opened")
  late.fileHistory = workspaces.fileHistory
  late.checkpointHistory = workspaces.checkpointHistory
  // Who changed what in every checkout a Thread works in. It catches up on its own, after the host is up.
  const unfollowEffects = fixtureDesk ? undefined : liveToolEffects.subscribe((reported) => {
    late.attribution?.effects(reported.conversation, reported.call)
    // The same report says which files the call wrote: two Threads of one Shiver writing the same one is their Apex's to hear.
    late.conversations?.agents?.wrote(reported.conversation, reported.call)
    // A call that may have written: the Thread's checkpoint follows a few seconds later, when it's kept ready.
    if (reported.call.status !== "refused" && reported.call.effects.some((effect) => effect.kind !== "read")) {
      late.readiness?.wrote(reported.conversation)
      late.checkpoints?.wrote(reported.conversation)
    }
    // And the worktree it wrote in has its uncommitted files counted again for the rail, once the writes settle.
    if (reported.call.status !== "refused") workspaces.worktrees?.wrote(writtenPaths(reported.call.effects, reported.cwd))
  })
  const unfollowBounds = fixtureDesk ? undefined : liveCallBounds.subscribe((bounds) => late.attribution?.bounds(bounds))
  // MCP servers a harness couldn't start, each with the one thing that fixes it (the harness's own sign-in where it has
  // one, else Settings › Integrations), for the rail and Settings › Integrations. A conversation no longer draws them.
  const mcpSignIns = new McpSignIns({
    login: (harness, server) => harnesses.tools.mcpSources.get(harness)?.login?.(server),
    run: async (harness, args) => {
      const command = harnesses.tools.mcpSources.get(harness)?.command(process.env)
      if (!command) throw new Error(`${harness} has no command to sign an MCP server in`)
      // The harness opens the person's browser and waits for its answer; five minutes is long enough to sign in.
      await hostCommand(command, args, { timeout: 5 * 60_000 })
    },
    emit: (reading) => emit({ type: "mcp-sign-ins", reading }),
  })
  const unfollowMcpSetup = fixtureDesk ? undefined : mcpSetupFailures.subscribe((failure) => mcpSignIns.reported(failure))
  declareMcpSignInMethods(methods, mcpSignIns)
  // The catalog as attribution reads it, at every record and every footprint: placed whole once, then kept until the
  // catalog says something moved or a placement in the Thread store did (`placementVersion`; the store's `version`
  // moves on every write, which threw it away at each), and at most `CATALOGUED_FRESH_MS`, for what moves without
  // either (a worktree's origin). Placed again at each read, it was a tenth of the host's allocation.
  let catalogued: { rows: ThreadRef[]; stores: readonly string[] | undefined; version: string | undefined; at: number } | undefined
  // A row the catalog says moved is placed again alone and put in its place: a Fin writing its transcript moves its row
  // many times a minute, and each threw the whole list away. Activity isn't in the rows; anything else lists anew.
  if (!fixtureDesk) catalog.subscribe((event) => {
    if (!catalogued || event.type === "thread-activity") return
    if (event.type !== "thread-ref") {
      catalogued = undefined
      return
    }
    const held = catalogued
    const fresh = catalog.thread({ path: event.ref.path })
    const at = held.rows.findIndex((row) => row.path === event.ref.path)
    if (fresh && at >= 0) held.rows = held.rows.map((row, index) => index === at ? fresh : row)
    else if (fresh) {
      held.rows = [...held.rows, fresh]
      held.stores = undefined
    } else if (at >= 0) {
      held.rows = held.rows.filter((_, index) => index !== at)
      held.stores = undefined
    }
  })
  const cataloguedRows = () => {
    if (!catalogued || catalogued.version !== store?.placementVersion() || Date.now() - catalogued.at > CATALOGUED_FRESH_MS) {
      const rows = catalog.list()
      // Read after the list: what placing it remembered for the first time is in the version it's kept under.
      catalogued = { rows, stores: undefined, version: store?.placementVersion(), at: Date.now() }
    }
    return catalogued
  }
  if (!fixtureDesk) void openAttribution({
    dataRoot: environment.dataRoot,
    userRoot: environment.userRoot,
    defaultDataRoot: environment.defaultDataRoot,
    label: environment.profile ? `${environment.appName} (${environment.profile})` : environment.appName,
    git,
    watch: (root, changed, gone, dropped) => watchTree(git, watchBackend, root, changed, gone, dropped),
    history: workspaces.fileHistory,
    deliveryLagMs: () => watchReadings.lagMs(),
    watchGitDir: (folder, moved) => watchOutsideGitDir(folder, moved, watchBackend),
    jobs,
    stores: () => {
      const held = cataloguedRows()
      return held.stores ??= harnessStores(held.rows.map((ref) => ref.path))
    },
    children: catalog.childSource,
    catalogued: () => cataloguedRows().rows,
    running: () => catalog.activity(),
    placement: (conversation) => store?.journalPlacement(conversation),
    session: (conversation) => {
      const live = late.conversations?.live
      const session = live?.session(conversation)
      return session && { cwd: session.cwd, harness: session.harness, record: (live?.held(conversation) ?? live?.snapshot(conversation))?.threadPath ?? undefined }
    },
  }).then((attribution) => {
    if (shell.closing()) void attribution.close()
    else {
      late.attribution = attribution
      late.conversations?.live.journalOpened()
    }
  }, (error: Error) => hostWarn("attribution", "the journal could not open; changes aren't attributed this run", { error: error.message }))
  const wake = watchWake(shell.jobs, (source) => {
    hostLog("host", "woke", { source })
    fileEvents.woke()
    late.cloud?.wake()
    late.sessions?.showsChanged()
    late.uploadsLook?.()
    late.cloudConversations?.wake()
    late.awayNotes?.back("wake")
    late.conversations?.agents?.woke()
  }, { needs: [shell.subscribed, atWork] })
  // Before any harness launches: whether the machine slept while nothing watched (a Fin placed here from another device
  // while the app was closed), so the wake's work, the shared sign-ins' refresh first, runs before the harness starts;
  // then the sign-ins' own wait, once there are shared sign-ins to wait for.
  // On a cloud machine, an account a launch is pinned to is the sign-in the machine was given by that name.
  const machineAccounts = config.machineAgentFd === undefined ? undefined : new MachineAccounts()
  if (machineAccounts) providerHost.accounts.onMachine(machineAccounts)
  providerHost.accounts.gateLaunches(async () => {
    wake.check()
    await late.signInsInStep?.()
    // And what the last host left, in place first (`Conversations.resumed`): the account a Fin's binding was moved to,
    // the turns its exit cut short, its Fins' paused messages. The core opens without waiting for it. A host stopping
    // meanwhile launches nothing: a launch held here as it stopped kept its stop waiting for the resume, 60 s and more.
    const resumed = late.conversations?.resumed
    if (resumed) await untilStopped(resumed, shell.stopping.signal)
  })
  const telemetry = await declareTelemetryMethods(methods, {
    environment,
    crashes,
    unknown,
    mismatches,
    unread: () => unreadCounts({ views, records }).groups,
    fixture: fixtureDesk,
    token: () => late.cloud?.token() ?? Promise.resolve(undefined),
    account: () => late.cloud?.id() ?? Promise.resolve(undefined),
    attended: () => (web()?.clients().length ?? 0) > 0,
    inventory: async () => ({
      // What is held, never a discovery: the heartbeat once started six CLIs to count them.
      harnesses: (await harnesses.profiles.snapshots()).filter((profile) => profile.available).map((profile) => profile.id),
      runtimes: harnesses.updates.snapshot(),
      threads: catalog.list().length,
    }),
  })
  trace("telemetry declared")
  const { sessions, syncReadings, reportWindow, uploads, checkoutRepositories, deviceInventory, publicationOwner, enrollment, reportedRows, movesUnderWay, publication, historyIndex, UPLOADS_RETRY_MS, UPLOADS_RECONCILE_MS, syncAreas, repositories } = openSessions({ methods, views, records, unknown, streams, catalog, git, late, shell, watchedOrAtWork, workspaces, fixtureDesk, config, environment, threads, accountProject, viewHints, providerHost, atWork })
  // The person's access choice per harness, which a start from any surface reads: their account's, kept here too for
  // a start without the network, and alone on a Mac that isn't signed in. A cloud machine acts for no person's account.
  const accessChoices = new AccessChoiceStore({
    file: join(environment.userRoot, "access-choices.json"),
    modes: (harness) => providerHost.liveDrivers.get(harness)?.modes,
    account: async () => {
      const cloud = late.cloud
      if (config.machineAgentFd !== undefined || !cloud?.accessChoices || !cloud.chooseAccess) return undefined
      const id = await cloud.id().catch(() => undefined)
      if (!id) return undefined
      const { accessChoices: read, chooseAccess: write } = cloud
      return {
        read: async () => {
          const answer = await read()
          return answer ? { account: id, ...answer } : undefined
        },
        write: async (choices, fill) => {
          const answer = await write(choices, fill)
          return answer ? { account: id, ...answer } : undefined
        },
      }
    },
    announce: (choices) => emit({ type: "access-choices", choices }),
    log: (message, fields) => hostLog("access", message, fields),
  })
  declareAccessChoiceMethods(methods, accessChoices)
  // The preferences that follow the person's account (theme, Fin settings, harness order): the account's, kept here
  // too so this Mac works without the network, and alone on a Mac that isn't signed in. What reads one (the Fin
  // settings, the harness order) hears every change.
  const preferenceListeners = new Set<() => void>()
  const preferences = new PreferenceStore({
    file: join(environment.userRoot, "preferences.json"),
    announce: (values) => {
      emit({ type: "preferences", values })
      for (const listener of preferenceListeners) {
        try {
          listener()
        } catch {
          // A failed mirror must never interrupt sign-out or leave another listener on the old account.
          hostWarn("preferences", "a local preference listener couldn't apply the change")
        }
      }
    },
    log: (message, fields) => hostLog("preferences", message, fields),
  })
  declarePreferenceMethods(methods, preferences)
  const { placeHome, rulesRoot, rulesEdited, rulesAccount, finDefaults, machineRules, finCapacity, lent, buildSlots, followedChanged, refreshMcp, followSkills } = await openAccount({ config, machineLink, accountProject, late, preferences, environment, tools, shell, preferenceListeners, accountProjects, providerHost, children, fixtureDesk, control, methods, threads, emit, deviceTrust, ownCapabilities, accessChoices, sessions, renditions, owned, secrets, machine, telemetry, harnesses, catalog, trace })
  const { carriedFiles, globalInstructions, carryHome, checkoutRefreshes } = openCarried({ fixtureDesk, config, environment, git, late, workspaces, recipeApprovals, methods, watchChild, placeHome, projectVariables, recipes })
  const { cloudConversations, checkpointsFile, cloudBoards } = openCloudConversations({ git, late, environment, fixtureDesk, config, emit, variableValues, deviceTrust, staged, providerHost, syncReadings, telemetry, shell, web, conversationsOpened, carriedFiles, globalInstructions, workspaceClients, threads, catalog, reportWindow, methods, harnesses, uploads })
  const { opened, oneShotRoutes, helperOrigin } = await openCoreConversations({ late, workspaces, controlSessions, control, environment, providerHost, preferences, harnesses, preferenceListeners, config, checkoutRepositories, children, deviceInventory, publicationOwner, enrollment, threads, reportWindow, reportedRows, shell, rulesRoot, rulesEdited, rulesAccount, variableValues, sessions, owner, streams, writeHolds, fixtureDesk, machinePeers, machineLink, machineRunner, deviceTrust, finDefaults, machineRules, globalInstructions, carryHome, finCapacity, lent, buildSlots, methods, cloudConversations, cloudMachine, git, telemetry, emit, tools, linkMentionedIssues, movesUnderWay, admission, trace, conversationsOpen, recipes, followedChanged })
  const { live, runs, native } = opened
  advertiseThisMac({ config, fixtureDesk, control, secrets, workspaces, harnesses, providerHost, late, finCapacity, opened, ownCapabilities, jobs, atWork })
  // A message held until a time (a usage limit's reset) sends itself within a tick of it, across restarts.
  // Held messages' times: one timer, armed for the soonest (`LiveConversations.armWakes`), once the host has started.
  // What waited on the last host's own reading of a session is read again at once (`readAgainAfterRestart`).
  setTimeout(() => {
    live.armWakes()
    void live.readAgainAfterRestart()
  }, HELD_WAKES_AFTER_START_MS).unref()
  const { cloudMoves, cloudReturns, cloudContinues, returnOn, devicesLink, returnTarget, heldConversations } = openCloudMoves({ cloudConversations, late, harnesses, environment, git, threads, emit, shell, methods, providerHost, live, variableValues, workspaces, globalInstructions, catalog, records, deviceTrust, movesUnderWay, carriedFiles, refreshMcp, checkpointsFile, config, fixtureDesk })
  const { automationsFolder, automationStore, variableAsks } = openAgentTools({ late, live, projectVariables, config, fixtureDesk, git, threads, cloudConversations, workspaces, apiRunOfConversation, cloudMoves, cloudReturns, cloudContinues, returnOn, devicesLink, methods, pinApiRun, providerHost, environment, emit, machine, shell, tools, preferences, followSkills, secrets, harnesses, workspaceClients })
  const { cloudArchives, deviceWake, cloudHandOffs, handOffUnavailable, keepAwake, sleepHandOff } = openHandOffs({ cloudConversations, environment, late, emit, cloudReturns, live, threads, cloudMoves, wake, git, catalog, shell, atWork, checkpointsFile, sessions, lent, config, fixtureDesk, devicesLink, methods })
  const { reportOpenedPull, workspaceAutomations, pullChecks, automationCloud, automationThreads } = openAutomations({ config, fixtureDesk, automationsFolder, automationStore, live, methods, late, environment, shell, emit, workspaceClients, workspaces, rulesRoot, threads, cloudConversations, providerHost, preferences, harnesses, finDefaults, apiRunOfConversation, telemetry, git, machineLink, accountProject })
  trace("journals ready")
  const { mcpProxy, workspaceMovers, turnMedia, lifecycle, archiveInCloud, machineArtifacts } = await openConversationTools({ methods, deviceInventory, publicationOwner, threads, live, native, runs, workspaces, emit, control, late, cloudArchives, cloudReturns, cloudConversations, viewHints, watchBackend, web, git, buildSlots, variableValues, environment, recipes, store, harnesses, shell, config, reportOpenedPull, projectVariables, variableAsks, machineLink, sessions, opened, deviceTrust, devicesLink, folderProject, cloudMachine, apiRunOfConversation, tools, fixtureDesk, controlSessions, automationStore, simulatorTools, providerHost, writeHolds, toolRefusals })
  trace("conversation tools ready")
  const { files, openControlNow } = openControlAndFiles({ config, controlSessions, simulatorTools, mcpProxy, cloudMachine, fixtureDesk, deviceTrust, secrets, deviceWake, shell, machine, emit, late, simulatorAgent, borrowedSimulators, machineLink, machineRunner, threads, live, apiRunOfConversation, workspaces, cloudConversations, methods, environment, workspaceMovers, workspaceAutomations, withHost, web, ready, machineWorkspace })
  declareAttributionMethods(methods, () => late.attribution)
  declareGitAndSetupMethods({ methods, turnMedia, environment, workspaces, threads, pullChecks, withHost, git, secrets, shell, late, preferences, store, fixtureDesk, live, catalog, oneShotRoutes, helperOrigin, emit, harnesses, workspace, cloudMachine, carriedFiles, providerHost, cloudConversations })
  const { journalBackups, warmLaunch, usageDigest, usage } = openUsage({ providerHost, finDefaults, environment, late, shell, methods, tools, control, workspace, machine, fixtureDesk, preferences, config, machineLink, preferenceListeners, emit, harnesses, workspaces, catalog, store, enrollment, deviceInventory, publicationOwner, threads, publication, records, appUpdates, watchReadings, pinnedBuilds })
  const { arrival, deviceArrivals } = openArrivals({ config, git, machineLink, workspaceClients, machineWorkspace, preferences, catalog, harnesses, live, threads, late, shell, opened, environment, carryHome, fixtureDesk, deviceTrust, records, refreshMcp, workspaces, recipeApprovals, methods, cloudConversations })
  /** The Thread's files outside its folder that this machine's journal ties to it, with strong evidence: what a carry takes. */
  const threadOutside = (thread: ThreadId) => late.attribution?.outside(thread).filter((entry) => entry.evidence === "strong").map(({ path, access, secret }) => ({ path, access, secret })) ?? []
  const threadHistory = (thread: ThreadId) => late.attribution?.threadHistory(thread)
  const threadTree = (thread: ThreadId) => redactHeld(late.conversations?.agents?.carriedTree(thread), variableValues.redaction())
  /** The Thread's notes files on this machine, which go back with it. */
  const threadNotes = (thread: ThreadId) => redactHeld(late.conversations?.apexes?.carriedNotes(thread), variableValues.redaction())
  const { peerHistory, conversationMedia, desktopHistory, machineTracker, unwatchSaves } = openHistories({ arrival, threads, git, environment, shell, machineLink, workspaceClients, live, catalog, variableValues, threadOutside, threadHistory, threadTree, threadNotes, late, turnMedia, opened, methods, config, enrollment, publicationOwner, publication, historyIndex, movesUnderWay, reportWindow, deviceInventory, cloudConversations, accountProject, sessions, UPLOADS_RETRY_MS, UPLOADS_RECONCILE_MS, emit, devicesLink })
  declareCoreConversationMethods({ methods, toolRefusals, late, cloudConversations, deviceInventory, peerHistory, journalBackups, deviceTrust, cloudHandOffs, git, sessions, variableValues, turnMedia, conversationMedia, opened, harnesses, threads, workspaces, workspaceMovers, lifecycle, telemetry, conversationFiles, workspace, emit, accessChoices, finDefaults, deviceArrivals, arrival, machineWorkspace, machineLink, workspaceClients, live, catalog, environment, threadOutside, threadHistory, threadTree, threadNotes })
  const { application, builds } = openApplication({ methods, owner, late, devicesLink, deviceTrust, syncAreas, shell, live, native, runs, admission, appUpdates, wake, cloudHandOffs, handOffUnavailable, emit, web, crashes, config, fixtureDesk, environment, opened, sessions, watchBackend })
  appUpdates.start()
  linuxUpdates?.start((name, everyMs, run, firstAfterMs) => shell.jobs.every(name, everyMs, run, { firstAfterMs }))
  trace("updates ready")
  // The last host's readings paint first; this host's own run a few seconds
  // behind startup, and hourly for the public versions.
  await harnesses.updates.load()
  trace("harness versions read")
  // A machine reads its harnesses' versions as it warms (`warm`), before its image's snapshot: the next reading is due
  // in an hour, not seconds into a copy's first start.
  if (!fixtureDesk) harnesses.updates.start(shell.jobs, config.machineAgentFd !== undefined ? { firstAfterMs: 60 * 60_000 } : {})
  // Mako's copy of each harness the person already uses (theirs is installed, or Mako ran an older copy here), put in
  // place once startup has settled, one at a time; and copies no Mako here runs any more, gone.
  if (pinnedBuilds) shell.jobs.every("harness-builds", 6 * 60 * 60_000, () => fetchOwnCopies(pinnedBuilds, harnesses.updates), { firstAfterMs: 20_000 })
  void workspaceAutomations.start().catch((error: Error) => hostWarn("automations", "automations couldn't start", { error: error.message }))
  void telemetry.started(shell.jobs, performance.now())

  // One pre-drain phase for every owner that can wait on a process, a peer or the network.
  // Local stores stay open until both these cancellations and the calls using them have settled.
  const outside = {
    "provider connection checks": async () => { await Promise.all(providerHost.connections.list().map((connection) => connection.stop?.())) },
    "account sign-ins": () => harnesses.logins.stop(),
    "native starts": () => runs.stop(),
    "profile discovery": () => harnesses.profiles.stop(),
    "provider discovery": () => providerHost.discovery.stop(),
    "live conversations": () => opened.stop(),
    "Git commands": () => git.close(),
    "application updates": () => application.dispose(),
    "cloud continuations": () => cloudContinues?.close(),
    "cloud calls": () => late.cloud?.stop(),
    "builds": () => { for (const build of builds) build.close() },
    // Control closes the sessions with the rest of what it runs; never loaded, they are closed here.
    "browser and computer calls": async () => {
      const opened = await control.started()?.catch(() => undefined)
      if (opened) return opened.stop()
      await controlSessions.close()
    },
    "file calls": () => files.stop(),
    "workspace automations": () => {
      workspaceAutomations.stop()
      automationCloud?.stop()
      automationThreads?.close()
    },
    "harness updates": () => harnesses.updates.stop(),
    "catalog calls": () => catalog.stop(),
    "thread titles": () => late.titles?.close(),
  } satisfies Record<string, () => void | Promise<void>>
  for (const [name, cancel] of Object.entries(outside)) shell.stopping.register(name, cancel)
  // A moment after the host answers its first clients, so a window's opening calls aren't behind a package's load.
  setTimeout(() => warmLaunch("the host is ready"), WARM_AFTER_READY_MS).unref()
  trace("methods declared")
  hostLog("domains", "core steps", { steps: coreSteps.join(", ") })

  const route = hostRoute({ staged, withHost, workspaceClients, cloudConversations, late, cloudBoards, cloudArchives, cloudReturns, lifecycle, archiveInCloud, threads, returnTarget, returnOn, cloudMoves, cloudContinues, keepAwake, cloudHandOffs, web, heldConversations, opened })

  const core = coreSurface({ route, opened, withHost, renditions, owned, children, live, apiRunOfConversation, threads, late, workspaceMovers, desktopHistory, cloudConversations, workspaceClients, control, openControlNow, borrowedSimulators, harnesses, tools, machineAccounts, providerHost, shell, workspaces, git, recipeApprovals, checkoutRefreshes, linkMachine, usageDigest, machinePeers, preferences, machineLink, machineRules, catalog, machineTracker, machineArtifacts, machineWorkspace, workspaceAutomations, application, sessions, cloudHandOffs, jobs, unwatchSaves, methods, wake, repositories, sleepHandOff, keepAwake, telemetry, usage, unfollowEffects, unfollowBounds, unfollowMcpSetup, mcpSignIns, secrets, conversationFiles, turnMedia, unfollow, unknown, mismatches })
  return core
}
