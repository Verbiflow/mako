import type { LoginPath } from "./base/login-path.js"
import type { BuildLane } from "./conversations/index.js"
import { decodeRuntimeValue } from "./contracts/runtime-value.js"
import { sessionAccessTier } from "./contracts/access.js"
import { controlArtifactsRoot, controlRecordingsRoot } from "@mako/control/program/artifacts"
import { homedir } from "node:os"
import { join } from "node:path"
import type { HostJobs, JobDemand } from "./base/host-jobs.js"
import { redactHeld, VariableValues } from "./base/variable-values.js"
import type { ArchiveCommand, CloudArchiveOutcome } from "./contracts/thread-lifecycle.js"
import { hostWarn } from "./base/host-log.js"
import { ToolRefusals } from "./base/tool-refusals.js"
import type { PullRequest } from "./contracts/git-workspace-search.js"
import { WatchedTrees, AutomationStore, openWorkspaceMovers, declareRemoteAppMethods, ViewHints, BuildSlots, RecipeAccounts, ProjectVariables, type VariableAsking } from "./workspaces/index.js"
import type { MachineGatewayLink } from "./usage/index.js"
import { CallNotes, conversationGateAnswer, PendingNotes, WriteHolds } from "./harnesses/index.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { declareThreadMethods, IssueLinks, ISSUE_WATCH_EVERY_MS, type ThreadStore } from "./threads/index.js"
import type { Control } from "./control/index.js"
import { ControlSessions, SimulatorTools } from "./control/load.js"
import { machinePeerLink, projectPeerLink, ProjectPeers, registerProjectPeers, CloudArchives, CloudConversations, CloudReturns, SessionPublisher, registerThreadHistoryTools, threadHistoryTools, registerAgentTools, KeylessCalls, AgentAnswerSchema, callThreadOf, ThreadMoveAnswerSchema, registerThreadTools, type Conversations, placeLink, machineLand } from "./conversations/index.js"
import { startConversationMcp, McpProxy, type MakoTools } from "./tools/index.js"
import { AccountLandLeases, declareDiffCommentMethods, GitHubRateLimitError, githubApi, githubIssueSource, LandLeases, machinePullRequestsAs, readIssue, registerIssueTools } from "./git/index.js"
import { MachineArtifacts, machineArtifactPlaces, registerShowTool, TurnMedia } from "./media/index.js"
import type { CoreShell, LateParts } from "./core-parts.js"
import type { DeviceTrustParts } from "./control/load.js"
import type { Domain } from "./base/host-domains.js"
import type { Git } from "@mako/git"
import type { Harnesses, ProviderHost } from "./harnesses/index.js"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { Threads } from "./threads/index.js"
import type { Tools } from "./tools/index.js"
import type { WebHost } from "./core-parts.js"
import type { Workspaces } from "./workspaces/index.js"

/**
 * Threads linked to GitHub issues, and the watch that marks one Done as its issues close (`IssueLinks`). Each issue
 * is read in the home folder, where `gh` uses the signed-in login, as a conditional REST GET (`readIssue`); a rate
 * limit holds the issue until GitHub says. The job needs a window watching and a link to watch.
 */
function openIssueLinks(store: ThreadStore, jobs: HostJobs, subscribed: JobDemand, emit: (event: HostEvent) => void): IssueLinks {
  const linked = jobs.demand("a Thread is linked to a GitHub issue")
  const links = new IssueLinks({
    store,
    read: async (repository, number) => {
      try {
        return (await readIssue(githubApi, homedir(), repository, number))?.reading ?? null
      } catch (error) {
        if (error instanceof GitHubRateLimitError) return { limitedUntil: error.retryAt }
        throw error
      }
    },
    emit,
    watching: (on) => linked.set(on),
    now: Date.now,
  })
  jobs.every("linked GitHub issues", ISSUE_WATCH_EVERY_MS / 4, () => links.tick(), { needs: [subscribed, linked] })
  links.refresh()
  return links
}

/** What the Thread methods, workspace movers and conversations' tools read of the core. */
interface ConversationToolsParts {
  methods: HostMethods
  deviceInventory: boolean
  publicationOwner: () => string | undefined
  threads: Threads
  live: Conversations["live"]
  native: Conversations["native"]
  runs: Conversations["runs"]
  workspaces: Workspaces
  emit: (event: HostEvent, client?: string) => void
  control: Domain<Control>
  late: LateParts
  cloudArchives: CloudArchives | undefined
  cloudReturns: CloudReturns | undefined
  cloudConversations: CloudConversations | undefined
  viewHints: ViewHints
  watchBackend: ReturnType<WatchedTrees["over"]>
  web: () => WebHost | undefined
  git: Git
  buildSlots: BuildSlots
  variableValues: VariableValues
  environment: HostEnvironment
  recipes: RecipeAccounts
  store: ThreadStore | null
  harnesses: Harnesses
  shell: CoreShell
  config: HostConfig
  reportOpenedPull: (conversationId: string, pull: PullRequest, root: string) => Promise<void>
  projectVariables: ProjectVariables | undefined
  variableAsks: VariableAsking | undefined
  machineLink: () => MachineGatewayLink | null
  sessions: SessionPublisher
  opened: Conversations
  deviceTrust: DeviceTrustParts | undefined
  devicesLink: ReturnType<typeof placeLink>
  folderProject: (folder: string) => Promise<string>
  cloudMachine: boolean
  apiRunOfConversation: (conversationId: string) => { key: string; name: string; places: string[]; handed?: string | undefined; } | undefined
  tools: Tools
  fixtureDesk: boolean
  controlSessions: ControlSessions
  automationStore: AutomationStore
  simulatorTools: SimulatorTools
  providerHost: ProviderHost
  writeHolds: WriteHolds
  toolRefusals: ToolRefusals
  /** The person's login shell's PATH, read beside the core's load, where the host's stdio servers look for commands. */
  loginPath: LoginPath | undefined
  /** The build lane a build call's gate waits at for memory to have room. */
  buildLane: BuildLane
}

/**
 * What conversations work with once their journals are ready: the Thread lifecycle's methods and archives across
 * places, the workspace movers and remote apps, `thread_history`'s tools, turn media and a cloud machine's artifacts,
 * the MCP proxy and issue links, and the MCP servers each conversation's agent reaches Mako through.
 */
export async function openConversationTools({ methods, deviceInventory, publicationOwner, threads, live, native, runs, workspaces, emit, control, late, cloudArchives, cloudReturns, cloudConversations, viewHints, watchBackend, web, git, buildSlots, variableValues, environment, recipes, store, harnesses, shell, config, reportOpenedPull, projectVariables, variableAsks, machineLink, sessions, opened, deviceTrust, devicesLink, folderProject, cloudMachine, apiRunOfConversation, tools, fixtureDesk, controlSessions, automationStore, simulatorTools, providerHost, writeHolds, toolRefusals, loginPath, buildLane }: ConversationToolsParts) {
  const lifecycle = declareThreadMethods(methods, {
    automationStore,
    ...deviceInventory && { publicationOwner },
    threads,
    live,
    native,
    nativeStops: { token: (path) => runs.stopToken(path), abort: (path, token) => runs.abort(path, token) },
    homes: workspaces.environments,
    emit,
    archivedThread: ({ conversationId, sessionId }) => {
      control.current()?.simulators.releaseThread({ ...(conversationId && { conversation: conversationId }), ...(sessionId && { session: sessionId }) })
      if (conversationId) void late.conversations?.agents?.archived(conversationId)
      workspaces.retention?.changed()
      workspaces.scratch?.changed()
      workspaces.threadData?.changed()
    },
    regenerateTitle: async (thread) => {
      if (!late.titles) throw new Error("This Mako doesn't generate titles: its Thread store is read-only here.")
      return late.titles.regenerate(thread)
    },
  })
  late.archivedHere = (conversationId) => lifecycle.archived({ kind: "live", id: conversationId })
  /** Archives a cloud Thread, or brings an archived one back here, as its window asked. */
  const archiveInCloud = async (cloudThread: string, command: ArchiveCommand): Promise<CloudArchiveOutcome> => {
    if (!cloudArchives || !cloudReturns || !cloudConversations) throw new Error("This host doesn't archive cloud Threads")
    const archived = cloudConversations.archiveOf(cloudThread)
    if (command.archived) return archived ? { kind: "archived", thread: cloudThread } : cloudArchives.archive(cloudThread, command.id, command.anyway === true)
    if (!archived) return { kind: "restored", thread: cloudThread }
    emit({ type: "cloud-archive-step", step: { thread: cloudThread, kind: "bringing" } })
    const back = await cloudReturns.restore(archived)
    return back.kind === "back" ? { kind: "restored", thread: cloudThread } : { kind: "refused", thread: cloudThread, reason: back.reason }
  }
  const workspaceMovers = openWorkspaceMovers({
    appChanged: () => viewHints.changed("apps"),
    outputChanged: fields => viewHints.changed("output", fields),
    watch: watchBackend,
    windowStream: (client) => web()?.windowStream(client),
    git,
    buildSlots,
    leaseOf: (id) => late.conversations?.agents?.leaseOf(id),
    pullRequestCredit: (body) => late.conversations?.commitAttribution.credit(body) ?? body,
    hidden: (text) => redactHeld(text, variableValues.redaction()),
    dataRoot: environment.dataRoot,
    workspaces,
    // On a cloud machine a named secret is met by its environment or by a file the account's store gave the checkout.
    hasSecret: (name) => process.env[name] !== undefined || (late.machineCarried ?? []).some((file) => file.names.includes(name)),
    recipes,
    live,
    store,
    lifecycle,
    launch: (harness, cwd, tuning) => harnesses.profiles.resolveLaunch(harness, cwd, tuning),
    movedPaths: async (thread, from, to) => late.attribution?.movedPaths(thread, from, to),
    checkWaitMs: (harness) => harnesses.tools.mcpSources.get(harness)?.callWaitMs,
    jobs: shell.jobs,
    person: shell.machineGitHubPerson,
    pullRequestsAs: config.machineAgentFd === undefined ? undefined : () => machinePullRequestsAs(),
    // Each pull request a Thread opens is reported to the person's account, from wherever it runs, so Fix failing checks
    // watches it on every device and in the cloud: this device's watch reports it, a cloud machine with its credential.
    // A Fin's is kept current with its base by this host, which has the Fin's checkout.
    pullOpened: (conversationId, pull, root) => {
      void reportOpenedPull(conversationId, pull, root).catch((error: Error) => hostWarn("automations", "an opened pull request couldn't be reported to the account", { error: error.message }))
      void late.conversations?.agents?.upkeep.opened(conversationId, pull, root).catch((error: Error) => hostWarn("agents", "a Fin's pull request couldn't be kept current", { error: error.message }))
    },
    variables: { projects: projectVariables, asks: variableAsks, onMachine: config.machineAgentFd !== undefined },
    // One lander at a time on a base across the account, on a machine's credential or this device's sign-in; this
    // host's own lease where the account holds none.
    land: new AccountLandLeases({
      local: new LandLeases(),
      account: () => {
        if (config.machineAgentFd !== undefined) return machineLand(machineLink)
        const cloud = late.cloud
        const ask = cloud?.landLease
        return cloud && ask && { open: () => cloud.holdsLandLeases?.() === true, ask: (asked) => ask.call(cloud, asked) }
      },
    }),
    emit,
    warn: (message, facts) => hostWarn("workspace", message, facts),
  })
  declareDiffCommentMethods(methods, workspaceMovers.diffComments)
  declareRemoteAppMethods(methods, {
    apps: workspaceMovers.appTools?.desk,
    sampler: workspaceMovers.sampler,
    cwd: (id) => live.session(id)?.cwd,
    position: () => viewHints.position("apps"),
    confirm: (conversation) => sessions.appReady(conversation),
  })
  if (workspaceMovers.outputHints) shell.stopping.register("app output watches", () => workspaceMovers.outputHints!.close())
  late.movers = workspaceMovers
  // Once its Fins are taken up: an agent whose move a stopped host left hears where it is, and goes on.
  void opened.resumed.then(() => {
    if (shell.stopping.signal.aborted) return
    workspaceMovers.moves.resume()
    late.threadMoves?.resume()
  })
  const history = threadHistoryTools({
    saved: async (id, harness) => late.desktopHistory?.reference(id, harness),
    project: {
      projectKey: folderProject,
      memories: (session, conversation) => opened.apexes?.projectMemories(session, conversation),
      local: (id, input) => opened.history.read(id, input, async () => live.loaded(id) ? live.windowSnapshot(id) : null, () => live.coldView(id, { releasing: true })),
      origin: (folder) => threads.origins.projectFolder(folder),
      lastMoved: (id) => live.lastMoved(id),
      hide: (text) => redactHeld(text, variableValues.redaction()),
      ...(cloudConversations && deviceTrust && { places: {
        cloud: () => late.cloud,
        listed: () => late.accountArchived && { ...late.accountArchived, rows: cloudConversations.listedRows() },
        link: devicesLink,
        projectKey: folderProject,
        paired: (device, key, caller, apex) => !!deviceTrust.trust.deviceToolCaller(device, key, caller, apex),
      } }),
    },
    conversations: () => live.summaries(),
    snapshot: (id) => live.historySnapshot(id),
    resident: (id) => live.loaded(id),
    cold: (id) => live.coldSearch(id),
    store: () => threads.store,
    archived: (id) => late.archivedHere?.(id) ?? false,
    threadIndex: async (query) => late.threadIndex?.search(query),
    catalog: threads.catalog,
    dispatchCaller: (caller) => {
      if (cloudMachine || apiRunOfConversation(caller) || !late.cloud?.accountHeard?.() || late.archivedHere?.(caller)) return
      const current = late.cloud.currentDevice?.()
      const placed = threads.store?.journalPlacement(caller)
      const execution = placed && threads.store?.execution(placed.session)
      if (current && placed && execution?.state === "here")
        return { ...current, thread: placed.thread, session: placed.session, generation: execution.generation }
    },
    bundle: { live: (conversation) => live.transcriptBundle(conversation), native: (path) => threads.catalog.transcriptArtifact(path) },
  })
  late.history = history
  const mediaRoot = join(environment.dataRoot, "media")
  const turnMedia = new TurnMedia(mediaRoot)
  const machineArtifacts = config.machineAgentFd === undefined ? undefined : new MachineArtifacts({
    places: machineArtifactPlaces({ artifacts: controlArtifactsRoot(), recordings: controlRecordingsRoot(), media: mediaRoot }),
  })
  machineArtifacts?.schedule(shell.jobs)
  // Each routing note once per conversation, for the harnesses whose hooks post to the conversation server.
  const callNotes = new CallNotes()
  const pendingNotes = new PendingNotes()
  // The servers on Mako's list (and a Thread's own) reach harnesses through this endpoint; it's also where an MCP
  // server's sign-in redirects back to (`McpOAuth`).
  const mcpProxy = tools.mcpList && new McpProxy({
    list: tools.mcpList,
    listings: tools.stdioListings,
    failures: tools.mcpFailures,
    cwd: (conversationId) => live.session(conversationId)?.cwd,
    threadList: (conversationId) => {
      const thread = threads.store?.journalPlacement(conversationId)?.thread
      return thread && workspaces.threadData ? late.threadServers?.of(thread) : undefined
    },
    ...(late.mcpOAuth && { oauth: late.mcpOAuth }),
    signInNeeded: (conversationId, server, own) => late.mcpTool?.signInNeeded(conversationId, server, own),
    onMachine: config.machineAgentFd !== undefined,
    // The stdio servers the host starts find their commands where a harness's launch would.
    ...(loginPath && { path: async () => {
      await loginPath.fresh()
      return loginPath.merge(process.env.PATH)
    } }),
  })
  late.mcpProxy = mcpProxy
  // A fixture desk's store is read-only and its Threads aren't the person's: it links none, and watches none.
  const issueLinks = threads.store && !fixtureDesk ? openIssueLinks(threads.store, shell.jobs, shell.subscribed, emit) : undefined
  late.issueLinks = issueLinks
  const keys = new KeylessCalls()
  /** The simulator tools' way to the host for a conversation's server: its caller through the turn, or its grant's. */
  const simulatorDoor = (conversationId: () => string, conversation: string | undefined): Parameters<typeof simulatorTools.register>[1] => ({
    invoke: async (channel, args) => decodeRuntimeValue(await methods.invoke(channel, args)),
    caller: () => {
      const session = threads.store?.journalPlacement(conversationId())?.session
      return session ? { kind: "agent", session } : undefined
    },
    granted: () => {
      const session = conversation === undefined ? undefined : threads.store?.journalPlacement(conversation)?.session
      return session ? { kind: "agent", session } : undefined
    },
  })
  const machineContact = config.project?.peers?.machineContact
  const project = !fixtureDesk && (!cloudMachine || machineContact) ? config.project : undefined
  const side = cloudMachine ? "cloud" : "desktop"
  const peers = project?.peers
  const mailbox = peers && new ProjectPeers(join(environment.dataRoot, "project-mail.sqlite"))
  if (mailbox) shell.stopping.register("project mail", () => mailbox.close())
  function peerGrant(conversation: string, listing = false) {
    if (!project || !peers || shell.stopping.signal.aborted ||
        apiRunOfConversation(conversation) || late.archivedHere?.(conversation) ||
        (!listing && sessionAccessTier(live.session(conversation)) !== "full")) return
    const contact = machineContact?.grant
    const runtime = cloudMachine && contact ? machineLink() : undefined
    const owner = runtime && contact ? JSON.stringify([new URL(runtime.gatewayUrl).origin, contact.account]) : publicationOwner()
    if (contact && (peers.placements || !("owner" in project.scope) || peers.enrollment !== contact.enrollment ||
        project.projectId !== contact.project || Date.now() >= contact.expires ||
        (cloudMachine ? runtime?.machine !== contact.cloud.machine : late.cloud?.projectAccount?.()?.device !== contact.desktop.device))) return
    if ("owner" in project.scope ? !owner || owner !== project.scope.owner : owner !== undefined) return
    const store = threads.store
    const placed = store?.journalPlacement(conversation)
    if (!placed || !peers.includes(placed.thread)) return
    if (contact) {
      const pin = contact[side]
      if (pin.thread !== placed.thread || pin.session !== placed.session ||
          !sessions.inventory()?.some(row => row.session === pin.session && row.thread === pin.thread && !row.move &&
            row.generation === pin.generation && row.project?.identity === contact.project)) return
    }
    if (peers.placements && peers.placements().find(p => p.thread === placed.thread)?.session !== placed.session) return
    const execution = store?.execution(placed.session)
    if (execution && execution.state !== "here") return
    return { threadId: placed.thread, projectId: project.projectId, account: JSON.stringify([owner]), enrollment: peers.enrollment }
  }
  const read = (thread: string) => opened.projectCoordination.read(thread)
  const canContact = (from: string, to: string) => !!peers && peers.includes(from) && peers.includes(to) && peers.canContact(from, to)
  const machineLinkForPeers = mailbox && machineContact && !peers?.placements ? machinePeerLink(mailbox, {
    side,
    local: contact => {
      const from = contact[contact.sender].thread
      const to = contact[contact.sender === "desktop" ? "cloud" : "desktop"].thread
      const row = sessions.inventory()?.find(item => item.session === contact[side].session)
      return row && canContact(from, to) ? peerGrant(row.conversation) : undefined
    },
    post: async (path, ask, current) => {
      if (cloudMachine) {
        const runtime = machineLink()
        if (!runtime || runtime.machine !== ask.contact.cloud.machine || !current()) throw new Error("access")
        const reply = await fetch(new URL(path, runtime.gatewayUrl), {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(25_000),
          headers: { authorization: "Bearer " + runtime.credential, "content-type": "application/json" },
          body: JSON.stringify(ask),
        })
        if (runtime !== machineLink()) throw new Error("access")
        return reply
      }
      const account = late.cloud?.projectAccount?.()
      if (!account) throw new Error("access")
      return account.machineContact(path, ask, current)
    },
  }, machineContact.grant) : undefined
  if (machineLinkForPeers) machineContact?.bind(machineLinkForPeers.listen)
  const link = machineLinkForPeers ?? (mailbox && peers?.placements && !machineContact && project && "owner" in project.scope && deviceTrust
    ? projectPeerLink(methods, mailbox, {
      account: () => late.cloud?.projectAccount?.(),
      trust: deviceTrust.trust,
      placements: () => peers.placements?.() ?? [],
      read, canContact,
      local: pin => {
        const row = sessions.inventory()?.find(item => item.session === pin.session && item.thread === pin.thread &&
          item.generation === pin.generation && item.project?.identity === project.projectId && !item.move)
        if (row && threads.store?.journalPlacement(row.conversation)?.session === pin.session) return peerGrant(row.conversation)
        return undefined
      },
    }) : undefined)
  late.agentServers = await startConversationMcp(live, (bindingId, operation, signal, steps) => controlSessions.request(bindingId, operation, signal, steps), [
    ...workspaceMovers.agentTools,
    ...(issueLinks ? [(server, conversationId, conversation) => registerIssueTools(server, {
      threadOf: (id) => threads.store?.journalPlacement(id)?.thread,
      cwd: (id) => live.session(id)?.cwd,
      repository: (cwd) => githubIssueSource().repository(cwd),
      read: async (cwd, repository, number) => (await readIssue(githubApi, cwd, repository, number))?.reading ?? null,
      link: (thread, issue) => issueLinks.link(thread, issue),
      unlink: (thread, repository, number) => issueLinks.unlink(thread, repository, number),
    }, conversationId, conversation === undefined ? undefined : late.conversations?.agents?.toolRole(conversation))] satisfies MakoTools[] : []),
    (server, authorized, conversation) => {
      if (!mailbox || !peers || !conversation || ((peers.placements || machineContact) && !link)) return
      // Providers may list tools before the first turn. Only a call needs the active binding.
      const grant = peerGrant(conversation, true)
      if (!grant) return
      registerProjectPeers(server, mailbox, {
        caller: () => peerGrant(authorized()),
        read, canContact, link,
      }, grant)
    },
    (server, conversationId) => registerThreadHistoryTools(server, history, conversationId),
    (server, conversationId) => registerShowTool(server, { media: turnMedia, cwd: (id) => live.session(id)?.cwd, thread: (id) => threads.store?.journalPlacement(id)?.thread }, conversationId),
    // A top-level Thread isn't listed agents_report, which it could never call (`ROLE_HIDES`).
    (server, conversationId, conversation, pages) => registerAgentTools(server, {
      pages,
      invoke: async (channel, args) => AgentAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args))),
      caller: () => {
        const session = threads.store?.journalPlacement(conversationId())?.session
        return session ? { kind: "agent", session } : { kind: "person" }
      },
      filled: () => ({ cwd: live.session(conversationId())?.cwd }),
      keys,
    }, conversation === undefined ? undefined : late.conversations?.agents?.toolRole(conversation)),
    // Always as the Thread's agent: a conversation without a Session is refused, never taken for the person.
    (server, conversationId, conversation) => registerThreadTools(server, {
      invoke: async (channel, args) => ThreadMoveAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args))),
      caller: () => ({ kind: "agent", session: threads.store?.journalPlacement(conversationId())?.session ?? "" }),
    }, conversation === undefined ? undefined : late.conversations?.agents?.toolRole(conversation), conversation !== undefined && automationStore.runsOf(conversation).length > 0),
    (server, conversationId, conversation) => simulatorTools.register(server, simulatorDoor(conversationId, conversation)),
  ], async (conversationId, event, body, binding, waitMs) => {
    const cwd = live.session(conversationId)?.cwd
    if (!cwd) return event === "hook" ? undefined : {}
    const thread = callThreadOf(threads.store ?? undefined, conversationId, cwd, workspaces.environments?.launchedWith(conversationId), buildSlots.reading(), late.conversations?.agents?.startRetries(conversationId))
    // The harness's tools that start agents, where it decides each call: refused on this Thread, whatever its role.
    const harness = live.session(conversationId)?.harness
    const driver = harness === undefined ? undefined : harnesses.host.liveDrivers.get(harness)
    const declared = driver?.nativeRouting
    if (thread.shell && driver?.windowsShell) thread.shell = driver.windowsShell
    const spawns = declared?.kind === "per-call" ? declared.spawns : undefined
    // A call that goes and may write waits for its turn's checkpoint to hold the workspace, where the turn holds writes.
    // A hook that names its event (agy's) also gets a note for the model's next request, and a Fin's turn about to end
    // with no report is sent back once to make one.
    const delivery = providerHost.liveDrivers.toolDelivery.get(binding)
    return conversationGateAnswer(event, body, { thread: delivery?.calls(thread) ?? thread, conversation: conversationId, binding, notes: callNotes, pending: pendingNotes, holds: writeHolds, finStop: () => late.conversations?.agents?.finStop(conversationId), keptNotes: late.conversations?.agents?.keptNotes(conversationId, binding), ...spawns && { spawns }, builds: { gate: buildLane, waitMs } })
  }, (conversationId, steps) => emit({ type: "tool-steps", conversationId, steps }), (conversationId) => workspaces.environments?.launchedWith(conversationId)?.scratchDir,
  mcpProxy, { heard: (call) => toolRefusals.heard(call), harnessOf: (conversationId) => live.session(conversationId)?.harness },
  // Everything the registrars above read as they register (`RegisteredFrom`): equal inputs list equal tools.
  (conversation, authorized) => JSON.stringify([
    late.conversations?.agents?.toolRole(conversation) ?? null,
    automationStore.runsOf(conversation).length > 0,
    // registerPullRequestTools: full access read through the turn, false before one.
    (() => {
      try {
        authorized()
      } catch {
        return false
      }
      return sessionAccessTier(live.session(conversation)) === "full"
    })(),
    peers && peerGrant(conversation, true),
    simulatorTools.lists(simulatorDoor(authorized, conversation)),
  ]))
  return { mcpProxy, workspaceMovers, turnMedia, lifecycle, archiveInCloud, machineArtifacts }
}
