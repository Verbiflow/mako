import type { BuildGate } from "./contracts/build-gate.js"
import { recipesOverHttp } from "@mako/protocol/recipes-http"
import { z } from "zod"
import { githubRepositoryUrl } from "./contracts/cloud-threads.js"
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { heavy } from "./base/heavy-packages.js"
import { CommandGroupLedger, ProviderGroups } from "./base/command-groups.js"
import { stagedAttachmentsFolder } from "./base/host-environment.js"
import { processKeychain } from "./base/keychain.js"
import { Admission } from "./base/admission.js"
import { hostLog, hostWarn, logsRoot } from "./base/host-log.js"
import { ToolRefusals } from "./base/tool-refusals.js"
import { HARNESS_BUILDS_VARIABLE, noteTurnEnd, pinnedBuildsRoot } from "./harnesses/index.js"
import { cloudUrl } from "./base/build-identity.js"
import { NativeUnknown } from "./base/native-unknown.js"
import { StreamMismatches } from "./base/stream-mismatches.js"
import { childProcessReader, SharedWatcherChild, MediaRenditions, OwnedFiles, WorkspaceClients, WatchedTrees, childBackend, probeDelivery, administratorPrompt, declareFileEventsMethods, FileEventsServiceWatch, readFseventsd, WatchReadings, watchTree, watchOutsideGitDir, ConversationFiles, ArtifactPreviews, ViewHints, declareViewHints, RecipeAccounts, type HostPool, type AgentHost } from "./workspaces/index.js"
import { LiveHistory } from "./workspaces/index.js"
import { hostClient } from "./base/host-client.js"
import { commonDirOf } from "@mako/git"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { makoRecords, streamsRoot } from "@mako/sessions/record-streams"
import { makoViews } from "@mako/sessions"
import { busySinceLastAsk } from "./base/machine-load.js"
import { type MachineGatewayLink, MachineWorkspace, spendWatch } from "./usage/index.js"
import { createHarnessHost, WriteHolds, type ProjectTrust } from "./harnesses/index.js"
import { presentMachine, processMachine } from "./base/machine.js"
import { onMac, onWindows } from "./base/platform.js"
import { readLoginPath } from "./base/login-path.js"
import { MachineRunner, openDeviceTrust, declareDeviceTrustMethods } from "./control/load.js"
import { OwnerFiles, type Conversations, placeLink, MachinePeers } from "./conversations/index.js"
import { hostGit } from "./git/index.js"
import { loginShell } from "./base/login-shell.js"
import { projectKeyOf } from "./contracts/project-identity.js"
import type { CoreShell, LateParts } from "./core-parts.js"
import { eventFanOut } from "./core-events.js"

/** A proof's Apex call's answer, as the device it reached gave it (`mako:device-trust-proof-call`). */
const ProofAnswer = z.json()

/** The base is made from the host's shell alone, with the step timer and the cloud machine's gateway link. */
interface CoreBaseParts {
  shell: CoreShell
  machineLink: () => MachineGatewayLink | null
  trace: (stage: string) => void
}

/**
 * What the core stands on before the host is ready: the records and views, the harness host, the account's projects,
 * device trust and a cloud machine's peers and runner, recipes, spend, the event fan-out to windows (`emit`), file
 * watches and file events, and the workspace clients a window's first tab opens.
 */
export function openCoreBase({ shell, machineLink, trace }: CoreBaseParts) {
  const { config, owner: { crashes }, methods, secrets } = shell
  const { environment, fixtureDesk } = config
  // Mako's own harness builds (`docs/pinned-harness-builds.md`), which every host of the person shares under the user
  // root; named in the environment before any harness is looked for, so every resolver, worker and child finds the same
  // copies. An isolated host (a test's, a proof's) runs them only where it's told where they are (`MAKO_HARNESS_BUILDS`,
  // as a proof, the Linux images and their install do), and otherwise the installs it finds, as tests expect; `none`
  // says so outright.
  const pinnedRoot = pinnedBuildsRoot() ?? (environment.isolated || process.env[HARNESS_BUILDS_VARIABLE] === "none" ? undefined : join(environment.userRoot, "harness-builds"))
  if (pinnedRoot) process.env[HARNESS_BUILDS_VARIABLE] = pinnedRoot
  const web = () => shell.web()
  // Browser and computer use loads at its first use (`openControlNow`, below): what follows reaches it through its
  // domain, loading it where the call is a use of it and reading it only if loaded where it isn't.
  const control = shell.control
  // Every probe that only reads the machine (`ps`, `lsof`, `sysctl`) runs in this one child from here on (`hostProbe`),
  // so none spawns on the loop; it starts at the first ask and reads the apps' processes too. The watches share the
  // child (`watchChild`): one process for both.
  const watcherChild = new SharedWatcherChild()
  const probes = childProcessReader(watcherChild)
  shell.stopping.probes = probes
  const git = hostGit(config.gitTrace ?? false)
  const admission = new Admission()
  const machine = processMachine()
  // The record store, and every stream a driver writes into it, are the user root's: an isolated host keeps its own.
  const records = makoRecords(environment.userRoot)
  const views = makoViews(environment.userRoot)
  const streams = streamsRoot(records)
  // A turn's checkpoint holds its agent's writes, where the harness waits for Mako before each tool; one for the host.
  const writeHolds = new WriteHolds()
  // What providers start in groups of their own ends with them, and is kept so the next host ends what one left when
  // this one dies (`ProviderGroups`).
  const commandGroups = fixtureDesk ? undefined : new CommandGroupLedger(environment.dataRoot)
  shell.stopping.groups = new ProviderGroups(commandGroups && { ledger: commandGroups })
  const late: LateParts = {}
  // The person's trust in a project for a harness, kept in their account by repository (`ProjectTrust`): what keeps and
  // reads it is made below, with the account's rules (`late.projectTrust`).
  const projectTrust: ProjectTrust = {
    cloud: config.machineAgentFd !== undefined,
    trusted: async (folder, harness) => late.projectTrust?.trusted(folder, harness),
    keep: (folder, harness) => late.projectTrust?.keep(folder, harness),
  }
  const buildGate: BuildGate = {
    enter: async (conversation, command, budgetMs, signal) => late.builds?.enter(conversation, command, budgetMs, signal) ?? { kind: "room", waitedMs: 0 },
    ended: (conversation, command) => late.builds?.ended(conversation, command),
  }
  const providerHost = createHarnessHost({
    dataRoot: environment.dataRoot,
    userRoot: environment.userRoot,
    appRoot: environment.appRoot,
    secrets,
    stores: new NativeStores(fixtureDesk),
    openUrl: (url) => presentMachine(machine).openUrl(url),
    work: shell.work,
    streams,
    writeHolds,
    builds: buildGate,
    ...!fixtureDesk && { projectTrust },
  })
  // Agents' commands find what the person's terminal finds: every launch starts from the login shell's PATH, read
  // beside the core's load. A cloud machine's image sets its own; Windows' apps have the person's from the registry.
  const loginPath = config.machineAgentFd === undefined && !onWindows() && !fixtureDesk ? readLoginPath(loginShell) : undefined
  if (loginPath) providerHost.accounts.launchOnLoginPath(loginPath)
  const unknown = new NativeUnknown(logsRoot(environment.dataRoot))
  const mismatches = new StreamMismatches(logsRoot(environment.dataRoot), streams)
  const toolRefusals = new ToolRefusals(logsRoot(environment.dataRoot))
  let conversationsOpen!: (conversations: Conversations) => void
  const conversationsOpened = new Promise<Conversations>((resolve) => { conversationsOpen = resolve })
  /**
   * The account's key for a folder's project, the identity the rail groups by (`ProjectIdentities`), for everything the
   * account keeps by project: MCP servers, rules, automations, the history index and Thread places. Asked before the
   * conversations are open, it waits for them rather than reading Git another way.
   */
  async function accountProject(folder: string) {
    return projectKeyOf(await (late.conversations ?? await conversationsOpened).projectIdentities.identity(folder))
  }
  /**
   * Every key of the account's that reaches a folder's project: its key (`accountProject`) first, then the one its
   * repository had before it filed under a project folder of several (`ProjectIdentities.keys`), so what the account
   * keeps under that one still reaches it.
   */
  async function accountProjects(folder: string) {
    return (await (late.conversations ?? await conversationsOpened).projectIdentities.keys(folder)).flatMap((key) => projectKeyOf(key) ?? [])
  }
  /** A folder's project as Thread places name it: its key, else its repository's common folder here. */
  const folderProject = async (folder: string) => await accountProject(folder) ?? commonDirOf(resolve(folder))
  /** The same for the MCP list, with the keys that reach it too (`accountProjects`). */
  const folderProjects = async (folder: string) => {
    const keys = await accountProjects(folder)
    return keys.length ? keys : [commonDirOf(resolve(folder))]
  }
  /**
   * What this host says of itself in every frame on its runtime link, beside what it lends: that it runs cloud Threads
   * in its slots, and whether its person has that on (`DeviceSlots.capability`). Said on each link as it enrols too,
   * or a device back on a new link takes no Thread until its next hourly word.
   */
  const ownCapabilities = () => (late.deviceSlots ? [late.deviceSlots.capability()] : [])
  /** On a cloud machine: the account's Apexes, read on its credential, since it has no list of its own. */
  const machinePeers = config.machineAgentFd === undefined ? undefined : new MachinePeers(machineLink)
  /**
   * Device grants (`@mako/protocol/device-trust`): this device's key, the person's key list, and every call from
   * elsewhere checked under the person's protection mode before it runs. A cloud machine is no device of the person's
   * and a fixture desk has no account: neither has them.
   */
  const deviceTrust = config.machineAgentFd === undefined && !fixtureDesk ? openDeviceTrust({
    userRoot: environment.userRoot,
    appRoot: environment.appRoot,
    packaged: environment.packaged,
    // A host isolated in a scratch home (a test's, a proof's) keeps its key in a file of its own, never the login keychain.
    keychain: process.env.MAKO_SECRET_KEY_FILE ? undefined : processKeychain(() => heavy.keyring.load("keychain")),
    account: () => late.cloud,
    prompt: (prompt) => {
      const desktop = control.current()?.desktop
      return desktop?.answers("device-grant-request") ? desktop.ask("device-grant-request", prompt).catch(() => undefined) : Promise.resolve(undefined)
    },
    changed: () => {
      emit({ type: "device-trust-changed" })
      late.cloudConversations?.refreshWorktrees()
      late.projectSync?.recent.signerChanged()
    },
  }) : undefined
  /** On a cloud machine: the key its calls to the person's devices are signed with, and its Thread's grants (`MachineRunner`). */
  const machineRunner = config.machineAgentFd === undefined ? undefined : new MachineRunner(machineLink)
  /** On a cloud machine: the Thread's folder its agent makes, asked for again by a move or a start that finds it unmade. */
  const machineWorkspace = new MachineWorkspace(() => shell.retryMachineWorkspace?.() ?? false, undefined, (path) => existsSync(join(path, ".git")))
  /**
   * The account's authority for a project's recipe versions: a machine's Thread's repository, under its credential;
   * on a laptop, the checkout's GitHub repository, as its signed-in device. None for a project the account can't
   * know (no GitHub origin) or a laptop signed out: its recipe stays this computer's alone.
   */
  const recipes = new RecipeAccounts(async (checkout) => {
    const linked = machineLink()
    if (linked) {
      const base = new URL(`/v1/machines/${encodeURIComponent(linked.machine)}/recipes`, linked.gatewayUrl).toString()
      return recipesOverHttp({ id: base, base, authorization: () => `Bearer ${linked.credential}` })
    }
    const cloud = late.cloud
    const gateway = cloudUrl(environment)
    if (!cloud || !gateway || !(await cloud.token())) return undefined
    const repository = githubRepositoryUrl(await git.output(checkout, ["remote", "get-url", "origin"]).catch(() => ""))
    if (!repository) return undefined
    const base = new URL("/v1/recipes", gateway).toString()
    return recipesOverHttp({ id: `${base}?repository=${repository}`, base, repository, authorization: async () => `Bearer ${(await cloud.token()) ?? ""}` })
  }, { log: (message, fields) => hostLog("recipes", message, fields) })

  const spent = spendWatch(
    (id) => late.conversations?.live.session(id)?.harness,
    (harness, throttle, later) => providerHost.accounts.usage.spent(harness, throttle, later),
    (harness, refused, end) => {
      void providerHost.accounts.limitOffer(harness, refused)
        .then((offer) => { if (offer) emit({ type: "account-limit", offer }) })
        .catch((error) => hostWarn("accounts", "limit offer failed", { harness, error: error instanceof Error ? error.message : String(error) }))
      // The account's cooldown, for every Thread on it: a refusal on its limit steps it, a turn that ran ends it.
      const session = late.conversations?.live.session(end.conversation)
      const launched = session?.executionContext?.account
      if (launched?.kind === "configured") void noteTurnEnd(providerHost.accounts, harness, launched.name, session?.settings?.model, end)
    },
    (event) => emit(event),
  )
  const emit = eventFanOut({ shell, web, spent, late })
  const viewHints = new ViewHints(emit)
  declareViewHints(methods, viewHints)
  const previews = new ArtifactPreviews(() => providerHost.artifactPreviews.list())
  const watchReadings = new WatchReadings((message, fields) => hostLog("watch", message, fields))
  // Every tree watch goes through one backend, which says what each hears to whoever follows files without watching.
  const watchedTrees = new WatchedTrees()
  const watchChild = childBackend(watcherChild, watchReadings)
  // Where the system keeps no journal of file changes (no FSEvents), turns' checkpoints follow on from what the live
  // watches heard (`LiveHistory`), which hears every watch in the child for what may have dropped an event.
  const liveHistory = onMac() ? undefined : new LiveHistory(git, new WatchReadings((message, fields) => hostLog("checkpoints", message, fields)))
  const watchBackend = watchedTrees.over(liveHistory ? liveHistory.over(watchChild) : watchChild)
  // A window's first answer (`mako:boot`) waits for its first tab's watch, which waited for this child to start once the
  // core had loaded: it starts now, beside the core's load. A host no window opens lets it go in half a minute.
  if (config.machineAgentFd === undefined) watchChild.warm()
  const conversationFiles = new ConversationFiles(git, previews, (root, changed, gone, dropped) => watchTree(git, watchBackend, root, changed, gone, dropped),
    (folder, changed) => watchOutsideGitDir(folder, changed, watchBackend))
  // On while an agent works here (a turn, an approval or question waiting, background work) or this Mac serves another
  // place's: what keeps the Mac awake, readies Threads to move and hands them off on sleep looks only then.
  // The person's messages that name issues link their Thread to them as the turn they started runs (`IssueLinks`).
  const linkMentionedIssues = (conversationId: string) => {
    const held = late.issueLinks && late.conversations?.live.held(conversationId)
    if (held) late.issueLinks?.requests(conversationId, held.requests)
  }
  const atWork = shell.jobs.demand("agents work here")
  const fileEvents = new FileEventsServiceWatch({
    mac: onMac(),
    readDaemon: readFseventsd,
    privileged: administratorPrompt,
    probe: () => probeDelivery(),
    pollingLags: () => watchReadings.pollingLags(),
    recover: () => {
      watchBackend.recover()
      late.fileHistory?.recover?.()
      late.checkpointHistory?.recover?.()
    },
    activity: () => ({ ...watchReadings.totals(), turnsRunning: (late.conversations?.live.summaries() ?? []).filter(({ session }) => session.status === "running").length }),
    emit: (service) => emit({ type: "file-events-service", service }),
    log: (message, fields) => hostLog("watch", message, fields),
    historyFile: join(environment.dataRoot, "file-events", "fseventsd.jsonl"),
    evidenceRoot: crashes.directory,
    history: () => late.fileHistory,
    uid: process.getuid?.() ?? -1,
    machineBusy: busySinceLastAsk(),
    noticeFile: join(environment.dataRoot, "file-events", "notice.json"),
  })
  watchReadings.follow(fileEvents)
  // Its health matters while file changes are being followed for someone: a window, the CLI, or agents at work.
  if (onMac()) shell.jobs.every("read fseventsd's health", 60_000, () => fileEvents.tick(), { firstAfterMs: 5_000, needs: [shell.subscribed, atWork] })
  declareFileEventsMethods(methods, fileEvents)
  // A proof's host also makes an Apex's call on another device through the account, signed as an Apex's is.
  const proofLink = deviceTrust && !environment.packaged && process.env.MAKO_DEVICE_TRUST_PROOF === "1"
    ? placeLink(() => late.cloud, (device, call) => deviceTrust.trust.callerAuth(device, call))
    : undefined
  declareDeviceTrustMethods(methods, () => deviceTrust?.trust, proofLink && (async (device, channel, apex) => {
    const self = (await late.cloud?.deviceId()) ?? ""
    const answer = await proofLink.call({ kind: "device", device, name: device }, channel, [{ kind: "apex", device: self, thread: apex, session: apex, access: "full" }, channel === "mako:agents-list" ? { scope: "children" } : { child: apex }])
    return ProofAnswer.parse(answer ?? null)
  }))
  const staged = stagedAttachmentsFolder(environment.userRoot)
  const workspaceClients = new WorkspaceClients(emit, { git, previews, watch: watchBackend, attachments: staged })
  /** Start the first tab once, however many callers race for it. */
  const ready = (): Promise<HostPool> => workspaceClients.ready(hostClient())
  /**
   * Run against the tab in front.
   *
   * Every command from the UI is aimed at the conversation on screen — that is
   * the only one with a composer pointed at it — so tab routing does not need to
   * reach the handlers. Background tabs keep streaming; they just take no orders.
   */
  const withHost = async <T>(run: (host: AgentHost) => T | Promise<T>): Promise<T> => run((await ready()).active)
  const renditions = new MediaRenditions({ folder: join(environment.dataRoot, "thumbnails") })
  // Pictures and pages a cloud Thread, another device or another host here read: fetched from it, kept here.
  const ownerFiles = new OwnerFiles({ gateway: () => late.cloud?.gateway(), token: async () => late.cloud?.token() })
  const owned = new OwnedFiles({ folder: join(environment.dataRoot, "owned-files"), fetch: (owner, url, init) => ownerFiles.fetch(owner, url, init) })
  const workspace = async () => (await ready()).active.workspace

  trace("host ready")
  return { loginPath, unknown, mismatches, commandGroups, providerHost, conversationFiles, emit, atWork, late, control, git, web, folderProjects, pinnedRoot, records, probes, recipes, watchReadings, watchBackend, liveHistory, watchedTrees, fileEvents, views, streams, accountProject, viewHints, accountProjects, deviceTrust, ownCapabilities, renditions, owned, machine, watchChild, staged, conversationsOpened, workspaceClients, writeHolds, machinePeers, machineRunner, linkMentionedIssues, admission, conversationsOpen, folderProject, toolRefusals, withHost, ready, machineWorkspace, workspace }
}
