import { skillsBlock, unloadedSkills } from "./contracts/skill-reach.js"
import { harnessOrder } from "./contracts/harness-defaults.js"
import type { GlobalInstructionFile } from "./contracts/cloud-global-instructions.js"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { VariableValues } from "./base/variable-values.js"
import { Admission } from "./base/admission.js"
import { hostLog, hostWarn, logsRoot } from "./base/host-log.js"
import { followAutoResets, OneShotRoutes, utilityLaunch, type HelperOrigin } from "./harnesses/index.js"
import { ATTRIBUTION_SETTLE_MS } from "./attribution/index.js"
import { BuildSlots, RecipeAccounts, CloudGlobalInstructions } from "./workspaces/index.js"
import { accountCall } from "./base/host-client.js"
import { ProviderChildren } from "./base/provider-children.js"
import { LentHere } from "./base/lent.js"
import type { MachineGatewayLink } from "./usage/index.js"
import { MAKO_COMPUTER_SERVER } from "./contracts/mcp-reach.js"
import { MachineRules, PreferenceStore, FinDefaultsStore, ToolDelivery, WriteHolds, harnessLabel } from "./harnesses/index.js"
import { onMac, systemName } from "./base/platform.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { doneEndsAtWork, turnCarrier } from "./threads/index.js"
import type { Control } from "./control/index.js"
import type { ApexFinCall } from "@mako/protocol/apex-cloud"
import { MachineRunner, relayedTrust } from "./control/load.js"
import { ControlResidency, ControlSessions, controlLine } from "./control/load.js"
import { FinCapacity, openConversations, CloudConversations, ReportWindow, SessionPublisher, MovesUnderWay, CheckoutRepositories, ownerHold, makoNote, type Conversations, MachinePeers, withThreadNames, belongingThreadsOf, KeptBelongingThreads } from "./conversations/index.js"
import { RulesAccount } from "./tools/index.js"
import type { ProjectFolderRecord, ProjectIdentity } from "./contracts/project-identity.js"
import { PREFERENCE_SCHEMAS } from "./contracts/preferences.js"
import { accountApexesOf, SavedOrderSchema, type CoreShell, type LateParts } from "./core-parts.js"
import type { DeviceTrustParts } from "./control/load.js"
import type { Domain } from "./base/host-domains.js"
import type { Git } from "@mako/git"
import type { Harnesses, ProviderHost } from "./harnesses/index.js"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { HostOwner } from "./create-host.js"
import type { HostTelemetry } from "./usage/index.js"
import type { Threads } from "./threads/index.js"
import type { Tools } from "./tools/index.js"
import type { Workspaces } from "./workspaces/index.js"

/** What opening the conversations reads of the core: nearly all of it, as `openConversations` is the core's centre. */
interface CoreConversationsParts {
  late: LateParts
  workspaces: Workspaces
  controlSessions: ControlSessions
  control: Domain<Control>
  environment: HostEnvironment
  providerHost: ProviderHost
  preferences: PreferenceStore
  harnesses: Harnesses
  preferenceListeners: Set<() => void>
  config: HostConfig
  checkoutRepositories: CheckoutRepositories
  children: ProviderChildren
  deviceInventory: boolean
  publicationOwner: () => string | undefined
  enrollment: () => string | undefined
  threads: Threads
  reportWindow: () => ReportWindow
  reportedRows: NonNullable<ConstructorParameters<typeof SessionPublisher>[0]["rowsOf"]>
  shell: CoreShell
  rulesRoot: () => string
  rulesEdited: (() => void) | undefined
  rulesAccount: RulesAccount | undefined
  variableValues: VariableValues
  sessions: SessionPublisher
  owner: HostOwner
  streams: string
  writeHolds: WriteHolds
  fixtureDesk: boolean
  machinePeers: MachinePeers | undefined
  machineLink: () => MachineGatewayLink | null
  machineRunner: MachineRunner | undefined
  deviceTrust: DeviceTrustParts | undefined
  finDefaults: FinDefaultsStore
  machineRules: MachineRules | undefined
  globalInstructions: CloudGlobalInstructions | undefined
  carryHome: ((files: readonly GlobalInstructionFile[]) => Promise<void>) | undefined
  finCapacity: FinCapacity
  lent: LentHere
  buildSlots: BuildSlots
  methods: HostMethods
  cloudConversations: CloudConversations | undefined
  cloudMachine: boolean
  git: Git
  telemetry: HostTelemetry
  emit: (event: HostEvent, client?: string) => void
  tools: Tools
  linkMentionedIssues: (conversationId: string) => void
  movesUnderWay: MovesUnderWay
  admission: Admission
  trace: (stage: string) => void
  conversationsOpen: (conversations: Conversations) => void
  recipes: RecipeAccounts
  followedChanged: Set<(what: "rules" | "skills", revision?: number) => void>
}

/**
 * Opens the conversations (`openConversations`) with what each of their parts reads of the core, and hooks them to
 * what tells them of a change: harness accounts' room and resets, the account's runtime, recipes and followed rules.
 * It also makes the control residency, one-shot routes and helper origins the conversations' deps name.
 */
export async function openCoreConversations({ late, workspaces, controlSessions, control, environment, providerHost, preferences, harnesses, preferenceListeners, config, checkoutRepositories, children, deviceInventory, publicationOwner, enrollment, threads, reportWindow, reportedRows, shell, rulesRoot, rulesEdited, rulesAccount, variableValues, sessions, owner, streams, writeHolds, fixtureDesk, machinePeers, machineLink, machineRunner, deviceTrust, finDefaults, machineRules, globalInstructions, carryHome, finCapacity, lent, buildSlots, methods, cloudConversations, cloudMachine, git, telemetry, emit, tools, linkMentionedIssues, movesUnderWay, admission, trace, conversationsOpen, recipes, followedChanged }: CoreConversationsParts) {
  const workspaceSettled = () => late.conversations?.live.workspaceSettled()
  const belongingList = new KeptBelongingThreads()
  workspaces.refresh.settled = workspaceSettled
  const movePending = (id: string) => late.movers?.moves.pending(id)
  const residency = new ControlResidency({
    sessions: controlSessions,
    failed: id => providerHost.liveDrivers.toolDelivery.get(id)?.record(MAKO_COMPUTER_SERVER, "unavailable"),
    grants: () => late.agentServers,
    // Minted when a session is first used, by control's service, which loads then.
    browserAtFirstUse: async () => {
      await control.load("an agent's first computer or browser call")
      if (!late.controlService) throw new Error("Local Control's service isn't listening")
      return late.controlService
    },
    browser: () => late.controlService,
    journal: (conversationId) => join(logsRoot(environment.dataRoot), "local-control", `${conversationId}.jsonl`),
    notice: (message) => hostWarn("control", "a control session's notice", { message }),
  })
  // Where a Thread's title and next-prompt suggestion are asked: its own harness on its own account, another harness
  // the person is signed into, then their API connection (`OneShotRoutes`, docs/access-and-steering.md).
  const oneShotRoutes = new OneShotRoutes({
    oneShots: providerHost.oneShots,
    order: () => harnessOrder(SavedOrderSchema.parse(preferences.value("harnessOrder")), providerHost.profiles.list().map((loader) => loader.provider)),
    signedIn: (harness) => harnesses.profiles.held(harness) !== undefined,
    catalog: (harness) => harnesses.profiles.held(harness)?.models ?? [],
    launch: utilityLaunch(providerHost.accounts),
    connection: async (onUsage) => {
      const resolved = await late.utility?.resolve("commit", undefined, onUsage).catch(() => undefined)
      return resolved?.kind === "ready" ? resolved.model : undefined
    },
  })
  /** The harness and account a conversation runs on, which its helper calls go to first. */
  const helperOrigin = (conversation: string): HelperOrigin | undefined => {
    const session = late.conversations?.live.session(conversation)
    if (!session) return undefined
    const account = session.executionContext?.account
    return { harness: session.harness, ...(account?.kind === "configured" && account.managed && { account: account.name }) }
  }
  // A project folder's identity is the account's once a device records it, so another device holding some of its
  // repositories, or this one after it gains another, keeps it (`settleProjectFolder`). A cloud machine only reads them.
  const recordProjectFolder = async (identity: ProjectIdentity, record: ProjectFolderRecord, named: ReadonlySet<ProjectIdentity>) => {
    if (isDeepStrictEqual(preferences.value("projects.folders")?.[identity], record)) return
    const { fittedProjectFolders } = await import("./contracts/project-folders.js")
    const held = preferences.value("projects.folders") ?? {}
    const fitted = fittedProjectFolders({ ...held, [identity]: record }, named)
    const next = fitted && PREFERENCE_SCHEMAS["projects.folders"].safeParse(fitted).data
    // Unrecorded, the folder is named as before. Never the person's edit, so never said to them (`UNSAID_PREFERENCES`).
    if (!next) return hostLog("project-identities", "a project folder couldn't be recorded", { outcome: "skipped", reason: fitted ? "unreadable" : "full" })
    preferences.change("projects.folders", next)
  }
  preferenceListeners.add(() => late.conversations?.projectIdentities.recordsChanged())
  const opened = await openConversations({
    recordedProjectFolders: {
      read: () => preferences.value("projects.folders") ?? {},
      ...config.machineAgentFd === undefined && { record: (identity, record, named) => void recordProjectFolder(identity, record, named) },
    },
    knownCheckout: folder => checkoutRepositories.hasCheckout(folder),
    ownProcessesClosed: (id, withinMs) => children.closed(id, withinMs),
    ...deviceInventory && { publicationOwner },
    // Rebuild the selected row after profile and attachment reads. A project can outlive the Session that named it.
    checkWebStart: async (source, cwd, beside) => {
      const changed = "The checkout changed. Choose the project again before starting a conversation."
      const enrolled = enrollment()
      if (beside) {
        if (!workspaces.worktrees) throw new Error(changed)
        await workspaces.worktrees.checkSessionFolder(source.session, cwd)
      }
      if (deviceInventory) {
        if (!enrolled || !source.device || source.device !== await late.cloud?.deviceId() ||
            enrolled !== enrollment() || source.account !== late.cloud?.accountId?.()) throw new Error("Reconnect to the project’s device.")
      } else if (source.device || !beside || config.machineAgentFd === undefined) throw new Error(changed)
      const paths = new Set<string>()
      if (!threads.store?.journalPlacement(source.conversation)) {
        const native = reportWindow().rows.find((ref) => ref.sessionId === source.session)
        if (!native) throw new Error(changed)
        paths.add(native.path)
      }
      const row = reportedRows(new Set([source.conversation]), paths)?.rows.find((each) => each.session === source.session)
      if (!row || row.move || row.state === "moving" || row.thread !== source.thread || row.conversation !== source.conversation ||
          row.generation !== source.generation || row.folder !== source.folder || row.worktree?.branch !== source.branch ||
          (beside ? row.folder : row.project?.folder) !== cwd) throw new Error(changed)
    },
    sessionProof: (session) => shell.sessionProofs?.prove(session),
    rulesRoot,
    memoryDevice: () => config.machineAgentFd === undefined ? late.cloud?.rules?.scope()?.device : undefined,
    memoryDevices: async () => {
      const before = enrollment()
      if (!before || config.machineAgentFd !== undefined) return undefined
      const listed = await late.cloud?.devices?.()
      return listed && listed.current === late.cloud?.rules?.scope()?.device && before === enrollment() ? listed.devices : undefined
    },
    rulesEdited: () => rulesEdited?.(),
    rulesStaying: () => rulesAccount?.staying() ?? [],
    ruleProposals: () => late.ruleProposals,
    memoryMerges: () => late.memoryMerges,
    heldRedaction: () => variableValues.redaction(),
    harnessProcesses: () => children.processes(),
    history: () => late.history,
    // Routing asks the person's utility model, which opens with Git's methods below: until then, nothing to offer.
    routing: {
      model: async (onUsage) => {
        const resolved = await late.utility?.resolve("commit", undefined, onUsage).catch(() => undefined)
        return resolved?.kind === "ready" ? resolved.model : undefined
      },
      record: (run) => late.recordHelperRun?.(run),
    },
    // Next-prompt suggestions read the person's switch and utility model as routing does: until they open, none is
    // made, and a harness that suggests by itself isn't asked to.
    suggestions: {
      enabled: async () => (await late.utility?.suggestsPrompts().catch(() => false)) === true,
      model: (onUsage, conversation) => oneShotRoutes.model(onUsage, helperOrigin(conversation)),
      record: (run) => late.recordHelperRun?.(run),
    },
    // What a Thread's Apex is judged from: the list as it last went to the account, or made now on a Mac with none.
    belongingThreads: () => {
      const listed = late.sessions?.listed()
      return listed ? belongingList.of(listed, () => late.sessions?.named() ?? []) : belongingThreadsOf(withThreadNames(sessions.inventory() ?? [], (harness) => harnessLabel(providerHost, harness)))
    },
    elsewhere: (id) => late.cloudConversations?.has(id) ?? false,
    landing: {
      deliver: async (request, authorized) => {
        if (!late.movers) throw new Error("This host is still starting.")
        return late.movers.pulls.deliver(request, authorized)
      },
      land: async (pull, head, method) => {
        if (!late.movers) throw new Error("This host is still starting.")
        return late.movers.pulls.land(pull, head, method)
      },
      unqueue: async (pull) => late.movers?.pulls.unqueue(pull) ?? "unknown",
    },
    pullBases: {
      get bases() {
        if (!late.movers) throw new Error("This host is still starting.")
        return late.movers.pulls.bases
      },
      checkoutOf: async (pull) => {
        if (!late.movers) throw new Error("This host is still starting.")
        return late.movers.pulls.checkoutOf(pull)
      },
    },
    watchCheck: (conversation, tier, onEnd, signal, item) => late.movers?.appTools?.watchCheck(conversation, tier, onEnd, signal, item) ?? Promise.reject(new Error("Watch unavailable")),
    watchDeviceAsk: (conversation, device, ask, onEnd, signal) => late.remoteControl?.watchAsk(conversation, device, ask, onEnd, signal) ?? Promise.reject(new Error("Watch unavailable")),
    checksUnderWay: (conversation) => late.movers?.appTools?.checksUnderWay(conversation) ?? Promise.resolve([]),
    deviceWork: (conversation) => late.remoteControl?.left(conversation) ?? [],
    // Loaded for a wait on a device's command alone: a host that starts with one armed follows it again.
    ...(!fixtureDesk && {
      deviceCall: async (conversation, device, command, signal) => {
        await control.load("a wait on another device's command")
        if (!late.remoteControl) throw new Error("This host doesn't reach your other devices.")
        return late.remoteControl.call(conversation, device, command, signal)
      },
    }),
    commandAsk: {
      raise: (conversation, want) => {
        const gate = late.agentAsks
        if (!gate) throw new Error("This host can't ask for a command yet.")
        // The newest is the one its Thread waits for: an older one allowed later would run what nothing asks for now.
        if (!gate.open(conversation).some((open) => isDeepStrictEqual(open.want, want))) gate.retire(conversation, "command")
        return gate.ask(conversation, want).id
      },
      retire: (conversation) => late.agentAsks?.retire(conversation, "command"),
    },
    ...(owner.start && { start: owner.start }),
    stopping: () => shell.closing(),
    streams,
    writeHolds,
    // A person's own device reaches their others through the account; a fixture desk reaches none.
    ...(!fixtureDesk && {
      account: () => late.cloud,
      projectListing: (session) => late.cloudConversations?.projectListing(session),
      projectRecipient: (conversation) => late.cloudConversations?.projectRecipient(conversation),
    }),
    // The person's Apexes on every device and in the cloud, as the account lists them, for mail between them. A cloud
    // machine has no list: it reads them from the account on its credential (`MachinePeers`).
    ...(!fixtureDesk && (machinePeers
      ? { accountApexes: () => machinePeers.list(), readAccountApexes: () => machinePeers.read() }
      : { accountApexes: () => accountApexesOf(late.cloudConversations) })),
    // An Apex's own automations that stopped: its turn's note says which, and why.
    pausedAutomations: (apex) => late.automations?.pausedFor(apex) ?? [],
    // A cloud machine has no device's sign-in: a Fin on it posts its notices to the account on the machine's credential.
    ...(config.machineAgentFd !== undefined && { machineNotices: machineLink }),
    ...(machineRunner && { machineRunner }),
    // A cloud Apex's relayed call on its Fin here: held to the grant this device gave that Apex, and written down.
    ...(deviceTrust && { relayedTrust: (call: ApexFinCall, label: string) => relayedTrust(deviceTrust, call, label, accountCall() ?? call.caller.thread) }),
    // This device's own calls on its Fins elsewhere, signed under the grant that device gave.
    ...(deviceTrust && {
      treeConsent: { load: async () => { await deviceTrust.access.setting() }, allowed: () => deviceTrust.access.elsewhere() },
      deviceSigner: (device: string, call: { thread: string; apex?: string; action: string; digest: string }) => deviceTrust.trust.callerAuth(device, call),
    }),
    // Only a proof's isolated host opens cloud Fins (`HostConfig.cloudFinProof`); every other host refuses `place: cloud`.
    ...(!fixtureDesk && config.cloudFinProof && { cloudFinProof: () => late.cloud }),
    finDefaults,
    autoResetEnabled: () => preferences.value("limits.autoReset") !== false,
    prices: () => preferences.value("usage.prices"),
    ...(machineRules && { accountRules: (folder: string) => machineRules.of(folder) }),
    ...(globalInstructions && { globalInstructions: () => globalInstructions.carried() }),
    ...(carryHome && { carryHome }),
    finCapacity,
    lent: () => lent.count(),
    builds: () => buildSlots.reading(),
    invoke: (channel, args, client, history, correlationId) => methods.invoke(channel, args, client, history, correlationId),
    // A new conversation is on the account's list before its harness has started: its row alone is made.
    opened: (id) => late.sessions?.conversationMoved(id),
    // Back from away, a conversation begun before then runs nothing until the account says its Session is still this
    // Mac's; one whose continue this Mac joins runs nothing until the join ends.
    ownerCheck: ownerHold({ account: () => cloudConversations, moves: () => late.cloudMoves, session: (conversationId) => threads.store?.journalPlacement(conversationId)?.session, away: (session) => late.awayNotes?.holds(session) }),
    // A cloud machine's harnesses run on the account's sign-ins: nobody is there to sign one in.
    unattended: config.machineAgentFd !== undefined,
    dispatchHost: () => ({
      kind: !cloudMachine ? "device" : process.env.MAKO_MACHINE_SLOT === "1" ? "slot" : "cloud",
      system: systemName(),
      signedIn: cloudMachine ? undefined : late.cloud?.currentDevice?.(),
    }),
    environment,
    git,
    threads,
    harnesses,
    workspaces,
    telemetry,
    emit,
    foreground: shell.foreground,
    work: shell.work,
    jobs: shell.jobs,
    mcpSnapshot: (cwd, starting) => tools.mcp.discover(cwd, starting),
    ...(shell.journals && { journals: shell.journals }),
    // A launch takes its session and its servers without control. On a Mac the simulator tools its `mako` server
    // offers follow the setup line, which control reads: it loads first there, as it has by then anyway.
    tools: async (bindingId, conversationId) => {
      // The line is read as control loads, and has been long before most launches: one that comes first waits for it.
      if (onMac()) await (await control.load("an agent's launch")).simulatorSetup.read().catch(() => undefined)
      const tools = await residency.tools(bindingId, conversationId)
      providerHost.liveDrivers.toolDelivery.set(bindingId, new ToolDelivery(tools))
      return tools
    },
    slotHeld: (bindingId) => providerHost.liveDrivers.toolDelivery.get(bindingId)?.slot,
    controlInstructions: makoNote({
      cloudMachine: config.machineAgentFd !== undefined,
      launchedWith: (conversationId) => {
        const launched = workspaces.environments?.launchedWith(conversationId)
        if (launched) void workspaces.processes?.touch(launched.app).catch(() => {})
        if (launched?.thread) workspaces.keptServers?.touch(launched.thread)
        return launched
      },
      delivery: (bindingId) => providerHost.liveDrivers.toolDelivery.get(bindingId),
      controlLine: (bindingId) => {
        const session = controlSessions.get(bindingId)
        return session && controlLine(session)
      },
      ownSlot: (conversationId, bindingId) => {
        const harness = late.conversations?.live.session(conversationId)?.harness
        const slot = harness === undefined ? undefined : harnesses.host.liveDrivers.get(harness)?.makoInstructions
        return harness === undefined ? undefined : slot !== undefined && slot.holds?.(bindingId) !== false
      },
      layer: (conversationId) => {
        const harness = late.conversations?.live.session(conversationId)?.harness
        return harness === undefined ? undefined : harnesses.host.liveDrivers.get(harness)?.layer
      },
      projectFiles: async (conversationId, bindingId) => {
        const session = late.conversations?.live.session(conversationId)
        return session && (await harnesses.host.liveDrivers.projectFiles(session.harness, session.cwd, bindingId))?.block
      },
      // Read from what's kept (`SkillSnapshots`): a prompt reads no skill folder while nothing was written.
      skills: async (conversationId) => {
        const session = late.conversations?.live.session(conversationId)
        if (!session) return undefined
        const thread = threads.store?.journalPlacement(conversationId)?.thread
        const data = thread && workspaces.threadData?.path(thread)
        const [snapshot, own] = await Promise.all([tools.skillSnapshots.folder(session.cwd), data ? tools.skillSnapshots.thread(data) : []])
        return skillsBlock(unloadedSkills(snapshot, own, session.harness))
      },
      projectNotice: conversation => late.projectNotice?.(conversation),
      notices: async (conversationId, signal) => {
        const returned = await late.cloudReturns?.notices(conversationId, signal) ?? []
        signal.throwIfAborted()
        // The Thread's own storage line, once, for the Thread that wrote the files (`ThreadFootprints.notices`).
        const thread = threads.store?.journalPlacement(conversationId)?.thread
        const storage = thread ? await workspaces.footprints?.notices(thread) ?? [] : []
        return [...(workspaces.worktrees?.notices(conversationId) ?? []), ...returned, ...storage]
      },
    }),
    revokeTools: (bindingId, conversationId) => {
      providerHost.liveDrivers.toolDelivery.delete(bindingId)
      return residency.revoke(bindingId, conversationId)
    },
    rewindWriters: (paths, since) => late.attribution?.rewindWriters(paths, since),
    suspendTools: (bindingId, conversationId) => {
      providerHost.liveDrivers.toolDelivery.delete(bindingId)
      return residency.suspend(bindingId, conversationId)
    },
    settled: (id) => {
      // First, so what reads the working Threads next sees this conversation as its batch left it.
      late.working?.observe(id)
      late.readiness?.settled(id)
      late.movers?.moves.settled(id)
      late.movers?.leaves.settled(id)
      late.threadMoves?.settled(id)
    },
    // What a turn left in its worktree is read again for the rail, as its own event rather than a window's poll.
    // A turn's start reaches the account at once: a continue while this Mac is off goes on with it (`CloudCheckpoints.started`).
    turnStarted: (id) => {
      late.checkpoints?.started(id)
      // Its prompt is searchable as the turn runs, not only once it ends.
      late.threadIndex?.journalChanged(id)
      linkMentionedIssues(id)
      // A Thread's first turn is titled from its first message as it runs, not after it.
      late.titles?.turnStarted(id)
      // Work that starts in a Done Thread ends its Done; the message its turn carries says whose work it is.
      doneEndsAtWork({ store: threads.store, emit }, threads.store?.journalPlacement(id)?.thread, turnCarrier(late.conversations?.live.held(id)?.requests))
    },
    // So does a steer into a turn running: the person's, or an agent's, is work too.
    steered: (id, steer) => doneEndsAtWork({ store: threads.store, emit }, threads.store?.journalPlacement(id)?.thread, steer),
    turnEnded: (id, cwd) => {
      // Read again as it ends, for a message the turn's start didn't hold yet; one read before isn't read twice.
      linkMentionedIssues(id)
      // A run's Thread ended its turn: its run settles with what it said.
      void late.automations?.turnEnded(id)
      late.checkpoints?.ended(id)
      late.runArtifacts?.turnEnded(id)
      late.titles?.turnEnded(id)
      late.threadIndex?.journalChanged(id)
      workspaces.worktrees?.turnEnded(cwd)
      workspaces.retention?.changed()
      workspaces.scratch?.changed()
      workspaces.threadData?.changed()
    },
    // Its row in the account's list says whether it works: said as its work moves, checkpoint and close included.
    workMoved: (id) => late.sessions?.conversationMoved(id),
    movePending,
    toolsListed: (id) => late.agentServers?.listed(id),
    workspaceBusy: (id, cwd) => {
      const thread = threads.store?.journalPlacement(id)?.thread
      return Boolean((thread && movesUnderWay.of(thread)) || movePending(id) !== undefined || workspaces.refresh.running(cwd))
    },
    archived: (id) => late.archivedHere?.(id) ?? false,
    // Each turn's changes, counted by the attribution journal once it opens.
    turnLedger: () => {
      const attribution = late.attribution
      return attribution && {
        placement: (conversation) => threads.store?.journalPlacement(conversation),
        // A turn's count waits only for what was heard: never for checkouts rescanned whole after lost events.
        flushed: (checkout) => attribution.heard(checkout ? [checkout] : []),
        countTurn: (thread, turn, state) => attribution.countTurn(thread, turn, state),
        settledThrough: (at) => attribution.settledThrough(at),
        settledAfter: (at, withinMs) => attribution.settledAfter(at, withinMs),
        counted: (summary, session) => attribution.counted(summary, session),
        turnsChangedAfter: (thread, after) => attribution.turnsChangedAfter(thread, after),
        settleMs: ATTRIBUTION_SETTLE_MS,
      }
    },
    // A turn's review and its undo, from the same journal.
    turnReview: () => {
      const attribution = late.attribution
      return attribution && {
        placement: (conversation) => threads.store?.journalPlacement(conversation),
        settled: () => attribution.settled(),
        blob: (ref) => attribution.blob(ref),
        turnWriters: (thread, turn, file, shown) => attribution.turnWriters(thread, turn, file, shown),
        turnOnly: (thread, turn, file) => attribution.turnOnly(thread, turn, file),
        undoPlan: (thread, scope, checkout) => attribution.undoPlan(thread, scope, checkout),
        running: (checkout) => attribution.running(checkout),
        mako: (write) => attribution.mako(write),
      }
    },
    admission,
  })
  trace("conversations opened")
  late.conversations = opened
  if (workspaces.done && threads.store) {
    const replay = () => {
      const local = threads.store?.doneRequests() ?? []
      void workspaces.done?.heard(local)
    }
    if (cloudConversations) cloudConversations.replayDone = replay
    void opened.resumed.then(replay).catch(() => { /* A later opening reads outstanding requests. */ })
  }
  conversationsOpen(opened)
  cloudConversations?.registerWorktreeProjects(git, opened.projectLinks)
  // An account's limit has room again (a reading shows it, or a turn ran on it): what waits on it goes now, not at its reset.
  providerHost.accounts.cooldowns.onRoom((harness, account, model) => opened.live.roomBack(harness, account, model))
  // A limit that would hold work for hours spends the account's reset by itself, while the person leaves that on.
  followAutoResets(providerHost.accounts, {
    enabled: () => preferences.value("limits.autoReset") !== false,
    used: ({ harness, account, reset, until }) => emit({ type: "account-auto-reset", harness, name: account, reset, until }),
  })
  // Mako's bot as the account's gateway names it, which agents' commits credit (`commit-attribution.ts`); a Mac signed
  // out, or a gateway that can't say, keeps the one the host knows.
  void late.cloud?.githubAuthorship?.().then((read) => { if (read?.bot) opened.commitAttribution.identify(read.bot) }, () => undefined)
  // Reachable again (its runtime's link is back), this device asks the places holding its Fins how they stand, which
  // tells them it hears: the notices they kept for it come now, not at their next retry.
  late.cloud?.onRuntimeLinked?.(() => opened.agents?.knock())
  // A project's recipe mirror is brought up to date on the account's word that it changed, not every few seconds a read asks.
  late.cloud?.onRecipesChanged?.((repository) => recipes.heard(repository))
  late.cloud?.onFollowedChanged?.((what, revision) => {
    for (const listener of followedChanged) listener(what, revision)
  })
  return { opened, oneShotRoutes, helperOrigin }
}
