import { boundTreeOf, observedDriverEvents } from "./conversations/index.js"
import { join } from "node:path"
import { hostLabel } from "./host-config.js"
import { CommandGroupLedger, endLeftCommandGroups } from "./base/command-groups.js"
import { heldPrintsWriter, VariableValues } from "./base/variable-values.js"
import { SessionIdSchema, ThreadIdSchema } from "./contracts/thread-identity.js"
import { hostLog, hostWarn } from "./base/host-log.js"
import { PinnedBuilds } from "./harnesses/index.js"
import { NativeUnknown } from "./base/native-unknown.js"
import { StreamMismatches } from "./base/stream-mismatches.js"
import { detachedSecrets } from "./base/host-secrets.js"
import { ConversationFiles, KeptServers, ProjectVariables, threadArchived } from "./workspaces/index.js"
import { ProviderChildren, readMakoProcesses } from "./base/provider-children.js"
import { commonDirOf } from "@mako/git"
import { type MachineGatewayLink, macIdleSeconds } from "./usage/index.js"
import { threadHarnesses, openHarnesses } from "./harnesses/index.js"
import { onLinux } from "./base/platform.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { openThreads } from "./threads/index.js"
import type { Control } from "./control/index.js"
import type { SimulatorAgent } from "./contracts/simulators.js"
import { accountBorrowing, BorrowedSimulators, ControlSessions, SimulatorTools } from "./control/load.js"
import { folderRepository } from "./conversations/index.js"
import { openTools } from "./tools/index.js"
import { openLinuxHostUpdates, Updates } from "./application/index.js"
import { projectFolder } from "./contracts/worktree-paths.js"
import type { CoreShell, LateParts } from "./core-parts.js"
import type { Domain } from "./base/host-domains.js"
import type { Git } from "@mako/git"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostSecretStore } from "./base/host-secrets.js"
import type { JobDemand } from "./base/host-jobs.js"
import type { ProviderHost } from "./harnesses/index.js"
import type { WebHost } from "./core-parts.js"

/** What the Thread store, harnesses, tools and updates read of the core's base. */
interface CoreThreadsParts {
  environment: HostEnvironment
  shell: CoreShell
  unknown: NativeUnknown
  mismatches: StreamMismatches
  trace: (stage: string) => void
  commandGroups: CommandGroupLedger | undefined
  fixtureDesk: boolean
  config: HostConfig
  providerHost: ProviderHost
  conversationFiles: ConversationFiles
  emit: (event: HostEvent, client?: string) => void
  atWork: JobDemand
  machineLink: () => MachineGatewayLink | null
  late: LateParts
  control: Domain<Control>
  git: Git
  web: () => WebHost | undefined
  secrets: HostSecretStore
  folderProjects: (folder: string) => Promise<string[]>
  pinnedRoot: string | undefined
  records: string
}

/**
 * What the core opens once the host is ready: agents an earlier host left reaped, the Thread store and catalog,
 * simulators and control sessions, the app's and a Linux host's updates, harnesses and tools, and the variable values
 * agents' processes get.
 */
export async function openCoreThreads({ environment, shell, unknown, mismatches, trace, commandGroups, fixtureDesk, config, providerHost, conversationFiles, emit, atWork, machineLink, late, control, git, web, secrets, folderProjects, pinnedRoot, records }: CoreThreadsParts) {
  const children = new ProviderChildren(environment.dataRoot)
  // A liveness check of one of this host's own running children is answered from its record, with no process listing.
  shell.stopping.spawnedAt = (pid) => children.observedStart(pid)
  // What decoders and spawners report is this host's from here until it stops.
  const unfollow = [unknown.follow(), mismatches.follow(), children.follow(),
    // An agent that reports anything may have started something: what it started is noted while it can be traced to it.
    observedDriverEvents.subscribe(() => shell.stopping.groups?.note())]
  // Agents an earlier host left running are ended before this one starts any.
  await children.reap().catch((error) => {
    hostWarn("children", "reap failed", { error: error instanceof Error ? error.message : String(error) })
  })
  trace("earlier agents reaped")
  // Before the sweep below looks: what an earlier host kept isn't ended by it.
  const keptServers = fixtureDesk ? undefined : new KeptServers({
    root: join(environment.userRoot, "kept-servers"),
    archived: (thread) => {
      const id = ThreadIdSchema.safeParse(thread)
      return id.success && threads.store !== null && threadArchived(threads.store, late.archivedHere, id.data)
    },
  })
  if (shell.stopping.groups) shell.stopping.groups.servers = keptServers
  if (commandGroups) commandGroups.servers = keptServers
  if (commandGroups) endLeftCommandGroups(commandGroups, shell.jobs)
  const threads = openThreads({
    environment,
    readOnly: fixtureDesk,
    ledger: {
      pid: process.pid,
      startedAt: Math.round(performance.timeOrigin),
      label: hostLabel(config),
      socket: config.socket,
      launch: {
        dataRoot: environment.dataRoot, executable: config.executable,
        args: environment.packaged ? [] : [environment.appRoot], cwd: process.cwd(), profile: environment.profile,
        liveAssetsTouch: true,
      },
    },
    harnesses: threadHarnesses(providerHost),
    readFile: (cwd, path, dataDir, purpose) => conversationFiles.read(cwd, path, dataDir, purpose),
    emit,
    jobs: shell.jobs,
    subscribed: shell.subscribed,
    atWork,
  })
  const { catalog, store } = threads
  trace("threads opened")
  /** The key of the public API run whose tree a conversation's Thread is in; undefined for the person's own Threads. */
  const apiRunOfConversation = (conversationId: string) => {
    const opened = threads.store
    const thread = opened?.journalPlacement(conversationId)?.thread
    return opened && thread ? boundTreeOf(opened, thread) : undefined
  }
  /** The binding a conversation's Thread has through its tree, kept on the Thread itself: it goes with it anywhere now. */
  const pinApiRun = (conversationId: string) => {
    const bound = apiRunOfConversation(conversationId)
    const thread = threads.store?.journalPlacement(conversationId)?.thread
    if (bound && thread) threads.store?.keepApiRun(thread, bound)
    return bound
  }
  // On a cloud Thread's machine its simulators are a Mac of the person's, borrowed under a session lease through the
  // machine's own routes to the account's broker.
  const borrowedSimulators = config.machineAgentFd === undefined
    ? undefined
    : new BorrowedSimulators({ port: accountBorrowing(machineLink, undefined, shell.stopping.signal), shots: join(environment.dataRoot, "simulators", "borrowed") })
  /** A Session's Thread, conversation, title and project folder, which simulators' claims and consent read. */
  const simulatorAgent = (session: string): SimulatorAgent | undefined => {
    const parsed = SessionIdSchema.safeParse(session)
    const placed = parsed.success && store ? store.sessionPlacement(parsed.data) : undefined
    if (!store || !placed) return undefined
    const conversation = store.conversationsOf(placed.session).at(-1)
    const live = conversation ? late.conversations?.live.session(conversation) : undefined
    if (!live) return undefined
    const title = store.thread(placed.thread)?.title ?? live.title
    const project = projectFolder(store.worktrees(), live.cwd)
    return { thread: placed.thread, session: placed.session, folder: live.cwd, ...(project && { project }), ...(conversation && { conversation }), ...(title && { title }) }
  }
  // What an agent's launch takes of control, held here so a launch loads none of it: each agent's Local Control
  // session, which listens from its launch and starts a worker at its first computer or browser call, reaching the
  // driver through control then; and the simulator tools its `mako` server may offer. Control takes both as its own
  // when it loads.
  // On a cloud machine every session's driver comes at its agent's first computer use, through its machine agent,
  // which starts the machine's desktop then and holds it to the Thread's Desktop switch (`Control.wantNative`).
  const cloudMachine = config.machineAgentFd !== undefined
  const controlSessions = new ControlSessions(
    async (bindingId, signal) => (cloudMachine ? undefined : (await control.load("an agent's first computer or browser call")).grantDriver(bindingId, signal)),
    undefined,
    undefined,
    (bindingId) => control.current()?.revokeDriver(bindingId),
    cloudMachine ? async (bindingId, signal) => (await control.load("an agent's first computer use")).wantNative(bindingId, signal) : undefined
  )
  const simulatorTools = new SimulatorTools(simulatorAgent, borrowedSimulators !== undefined)
  // A Linux machine whose launcher runs its host from a layout updates itself, and installs once its turns end.
  const linuxUpdates = fixtureDesk || config.machineAgentFd !== undefined ? undefined : openLinuxHostUpdates(environment.appRoot, {
    changed: () => late.updates?.desktopChanged(),
    installWhenIdle: async () => {
      const lifecycle = late.lifecycle
      const operation = lifecycle?.snapshot().operation
      if (!lifecycle || (operation && operation.kind !== "idle" && operation.kind !== "error")) return
      await lifecycle.command({ kind: "wait", action: "install" })
      hostLog("updates", "the host's update installs once its turns end")
    },
  })
  const appUpdates = new Updates({
    environment,
    git,
    emit,
    ...(linuxUpdates && { linux: linuxUpdates }),
    // An automatic install waits while the person is at the Mac.
    idleSeconds: macIdleSeconds,
    prefetch: async (next) => {
      await late.pinnedBuilds?.prefetch(next)
    },
    // Whose each uncommitted file of the update's source is: the person sees another Thread's half-done work before building it.
    writers: (paths) => {
      const threadTitle = (id: string) => {
        const parsed = ThreadIdSchema.safeParse(id)
        return (parsed.success ? store?.thread(parsed.data)?.title : undefined) || "an untitled Thread"
      }
      const found = late.attribution?.rewindWriters(paths, 0)
      if (!found) return undefined
      return Object.fromEntries(Object.entries(found).map(([path, writers]) => [path, writers.flatMap((writer) =>
        writer.kind === "thread" ? [threadTitle(writer.thread)] : writer.kind === "person" ? ["you"] : [])]))
    },
    desktop: {
      // The desktop app's own updater: there is one only while a desktop is attached, which loads control.
      state: () => control.current()?.desktop.update(),
      check: async () => (await control.load("the desktop's update check")).desktop.ask("update-check", {}),
      install: async () => (await control.load("the desktop's update")).desktop.ask("update-install", {}).then(() => {}),
    },
  })
  late.updates = appUpdates
  // Every host's record of the agents it starts, found through the session ledger, this host's own root always.
  const makoProcesses = () => readMakoProcesses([environment.dataRoot, ...threads.memory?.hostDataRoots() ?? []])
  const harnesses = openHarnesses({ host: providerHost, appRoot: environment.appRoot, userRoot: environment.userRoot, catalog, live: () => late.conversations?.live, emit, jobs: shell.jobs, subscribed: shell.subscribed, windowStream: (client) => web()?.windowStream(client), makoProcesses, foreground: shell.foreground })
  const tools = openTools(harnesses.tools, environment.dataRoot, () => shell.foreground.idle(), environment.userRoot, commonDirOf, (fixtureDesk ? detachedSecrets() : secrets).secrets, folderProjects)
  const pinnedBuilds = pinnedRoot === undefined || fixtureDesk ? undefined : new PinnedBuilds({ root: pinnedRoot, deviceDownloads: !cloudMachine && pinnedRoot === join(environment.userRoot, "harness-builds"), progress: (progress) => harnesses.updates.progressed(progress) })
  if (pinnedBuilds) harnesses.updates.useBuilds(pinnedBuilds)
  late.pinnedBuilds = pinnedBuilds
  const conversationsIn = (path: string, status: (value: string) => boolean) => (late.conversations?.live.listed() ?? [])
    .filter(({ session }) => status(session.status) && (session.cwd === path || session.cwd.startsWith(`${path}/`)))
    .map(({ session }) => `“${session.title || "Untitled conversation"}”`)
  const watchedOrAtWork = shell.jobs.demand("a client is subscribed or agents work here")
  const followNeeded = () => watchedOrAtWork.set(shell.subscribed.on || atWork.on)
  shell.subscribed.onChange(followNeeded)
  atWork.onChange(followNeeded)
  followNeeded()
  // A project's environment variables in the account: Settings lists, writes and deletes them, and a Thread here of a
  // project the person turned on here gets their values for its processes, in memory. Only a person's own Mac; a cloud
  // machine's host reads its agent's placed values only to hide them in what it records.
  const variableValues = new VariableValues(heldPrintsWriter(records, environment.dataRoot))
  // What it writes beside its records (streams, unknown records, its log) masks them too, not only what it captures.
  shell.stopping.maskVersion = () => variableValues.maskVersion()
  shell.stopping.masked = (text) => variableValues.redaction()?.maskText(text) ?? text
  const projectVariables = fixtureDesk || config.machineAgentFd !== undefined
    ? undefined
    : new ProjectVariables({
        git,
        values: variableValues,
        account: () => ProjectVariables.deviceAccount(late.cloud),
        repositoryOf: async (folder) => (await folderRepository(git, folder)).url,
      })
  if (config.machineAgentFd !== undefined && onLinux()) variableValues.followPlaced()
  return { keptServers, projectVariables, store, watchedOrAtWork, conversationsIn, harnesses, catalog, threads, tools, children, variableValues, controlSessions, cloudMachine, apiRunOfConversation, pinApiRun, simulatorTools, simulatorAgent, borrowedSimulators, appUpdates, pinnedBuilds, linuxUpdates, unfollow }
}
