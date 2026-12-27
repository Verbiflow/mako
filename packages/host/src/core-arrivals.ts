import { homedir } from "node:os"
import type { GlobalInstructionFile } from "./contracts/cloud-global-instructions.js"
import { join } from "node:path"
import { readPlaceHarnesses, resumesFromWindows } from "./harnesses/index.js"
import { cloneRepository, WorkspaceClients, RecipeApprovals } from "./workspaces/index.js"
import { type MachineGatewayLink, MachineWorkspace } from "./usage/index.js"
import { PreferenceStore } from "./harnesses/index.js"
import { type MoveArrivalDeps, openArriving, CloudConversations, folderRepository, namedUuid, installedReading, type Conversations, sameClone, DeviceArrivals } from "./conversations/index.js"
import { localWords } from "@mako/protocol/computer-words"
import { machineRecords, type CoreShell, type LateParts } from "./core-parts.js"
import type { DeviceTrustParts } from "./control/load.js"
import type { Git } from "@mako/git"
import type { Harnesses } from "./harnesses/index.js"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { ThreadCatalog, Threads } from "./threads/index.js"
import type { Workspaces } from "./workspaces/index.js"

/** What a Thread arriving here from another place reads of the core. */
interface ArrivalsParts {
  config: HostConfig
  git: Git
  machineLink: () => MachineGatewayLink | null
  workspaceClients: WorkspaceClients
  machineWorkspace: MachineWorkspace
  preferences: PreferenceStore
  catalog: ThreadCatalog
  harnesses: Harnesses
  live: Conversations["live"]
  threads: Threads
  late: LateParts
  shell: CoreShell
  opened: Conversations
  environment: HostEnvironment
  carryHome: ((files: readonly GlobalInstructionFile[]) => Promise<void>) | undefined
  fixtureDesk: boolean
  deviceTrust: DeviceTrustParts | undefined
  records: string
  refreshMcp: () => Promise<void>
  workspaces: Workspaces
  recipeApprovals: RecipeApprovals
  methods: HostMethods
  cloudConversations: CloudConversations | undefined
  /** The account this device is signed in to, which owns a Thread that arrives having been that account's. */
  publicationOwner: () => string | undefined
}

/**
 * Threads that arrive here from another place: a cloud machine's arrival from a device and a lost machine's restore
 * (`arrival`), and on a person's own device its arrivals from the cloud or another device (`DeviceArrivals`).
 */
export function openArrivals({ config, git, machineLink, workspaceClients, machineWorkspace, preferences, catalog, harnesses, live, threads, late, shell, opened, environment, carryHome, fixtureDesk, deviceTrust, records, refreshMcp, workspaces, recipeApprovals, methods, cloudConversations, publicationOwner }: ArrivalsParts) {
  /** On a cloud machine: what a Thread arriving from a device needs (`mako:move-arrive`), and a lost machine's restore. */
  const arrival: MoveArrivalDeps | undefined = config.machineAgentFd === undefined ? undefined : {
    git,
    records: () => machineRecords(machineLink()),
    workspace: () => workspaceClients.homePath(),
    workspaceProblem: () => machineWorkspace.problem,
    workspaceSettled: () => machineWorkspace.settled(),
    refreshMcp: () => preferences.syncForMove(),
    // On a slot, a lost machine's save names the clone of the slot that ran it.
    ...(process.env.MAKO_MACHINE_SLOT === "1" && { savedFolder: (folder: string) => sameClone(folder, workspaceClients.homePath()) }),
    receive: (link, sessions, installed) => catalog.receiveRecords(link, sessions, installed, { keepOutdated: true }),
    stage: (link, sessions) => catalog.stageRecords(link, sessions),
    installed: (harness) => installedReading(harnesses.updates.restoreRuntime(harness)),
    learnSpan: (harness, span) => harnesses.updates.learnSpan(harness, span),
    open: (session) => openArriving(live, (harness, folder, tuning) => harnesses.profiles.resolveLaunch(harness, folder, tuning), session),
    take: (handoff, adopt) => {
      const store = threads.store
      if (!store) throw new Error("This machine's Thread store isn't open.")
      store.takeArrival({ operationId: namedUuid(`mako move\0${handoff.move}\0arrive`), handoff, adopt, actor: store.person() })
    },
    // The launch settings a session's start resolves (a harness's model catalog, which OpenCode reads by starting a
    // whole server): read now, in the folder, with the session's own settings, so the hand-over's start finds them.
    warm: async (harness, folder, tuning) => {
      await harnesses.profiles.resolveLaunch(harness, folder, tuning)
    },
    takeFin: (edge) => {
      const kept = threads.store?.keepEdge(edge)
      if (!kept || kept.child !== edge.child || kept.parent !== edge.parent || kept.op !== edge.op || kept.parentSession !== edge.parentSession ||
          kept.closedAt !== undefined || kept.remote?.device !== edge.remote?.device || kept.remote?.access !== edge.remote?.access)
        throw new Error("The moving Fin conflicts with a Thread already on this machine.")
    },
    signedIn: (harness) => late.machineSignIns?.some((install) => install.harness === harness && install.status === "installed"),
    fromWindows: () => harnesses.host.liveDrivers.list().filter(resumesFromWindows).map((driver) => driver.provider),
    refreshCarried: async () => shell.refreshMachineCarried?.(),
    label: (harness) => opened.harnessLabel(harness),
    scratch: join(environment.dataRoot, "moves"),
    ahead: new Map(),
    launching: new Map(),
    carryHistory: async (history) => {
      const attribution = late.attribution
      if (!attribution) return false
      await attribution.carryThreadHistory(history)
      return true
    },
    carryTree: (tree, parent) => late.conversations?.agents?.adoptTree(tree, parent) ?? 0,
    carryNotes: (thread, notes) => late.conversations?.apexes?.adoptNotes(thread, notes),
    ...(carryHome && { carryHome }),
    clone: (repository) => cloneRepository(git, repository),
  }
  /**
   * On a person's device: a Thread arriving from another of the account's devices (docs/device-network.md), as a cloud
   * machine takes one, its bytes read from that device's originals and its answer kept in this device's store.
   */
  const deviceArrivalsAhead = new Map<string, Promise<void>>()
  const deviceArrivalsLaunching = new Map<string, Promise<void>>()
  const deviceArrivals = config.machineAgentFd !== undefined || fixtureDesk ? undefined : new DeviceArrivals({
    folder: join(environment.dataRoot, "moves", "devices"),
    departures: join(environment.dataRoot, "cloud", "moves"),
    repositoryOf: async (path) => (await folderRepository(git, path)).url,
    ...(deviceTrust && { finAccess: { load: async () => { await deviceTrust.access.setting() }, allowed: () => deviceTrust.access.elsewhere() } }),
    git,
    threads: () => threads.store ?? undefined,
    owner: publicationOwner,
    files: {
      recordsRoot: records,
      account: () => late.cloud,
      explicit: (remotes, allowed) => late.conversations?.checkouts.explicit(remotes, allowed),
      authorize: async (from, thread, digest, proof) => {
        if (!deviceTrust || !(await deviceTrust.access.setting()).elsewhere) throw new Error("This device isn't accepting moves.")
        for (const signed of [proof?.auth, proof?.hybrid]) {
          if (signed && (signed.cert.issuer.kind !== "device" || signed.cert.issuer.device !== from)) throw new Error("The move signature belongs to another device.")
        }
        const result = await deviceTrust.trust.check({
          via: "desktop:" + from, thread, action: "mako:move-bytes", label: "Move this Thread", needs: "files", carried: proof, digest: async () => digest,
        })
        if (!result.run || result.refusal === "grant-revoked") throw new Error("This device refused the move. Check device access.")
        return result.trust === "granted" || result.trust === "issued" ? result.grant : undefined
      },
      allowed: async grant => {
        if (!deviceTrust || !(await deviceTrust.access.setting()).elsewhere) return false
        if (!grant) return await deviceTrust.access.protection() !== "enforce"
        await deviceTrust.trust.open()
        return deviceTrust.trust.operationAllowed(grant)
      },
    },
    arrival: async ({ from, folder, take, local }) => {
      const cloud = late.cloud
      if (!cloud) throw new Error(localWords("This Mac isn't signed in to Mako."))
      const link = local?.link ?? await cloud.deviceOriginals(from)
      const name = (await cloud.deviceName?.()) ?? "this device"
      return {
        git,
        records: () => link,
        workspace: () => folder,
        workspaceProblem: () => undefined,
        workspaceSettled: async () => ({ path: folder }),
        refreshMcp,
        receive: (records, sessions, installed) => catalog.receiveRecords(records, sessions, installed, { keepOutdated: true }),
        stage: (records, sessions) => catalog.stageRecords(records, sessions),
        installed: (harness) => installedReading(harnesses.updates.restoreRuntime(harness)),
        learnSpan: (harness, span) => harnesses.updates.learnSpan(harness, span),
        open: (session) => openArriving(live, (harness, folder, tuning) => harnesses.profiles.resolveLaunch(harness, folder, tuning, { fromDevice: true }), session),
        take,
        warm: async (harness, at, tuning) => {
          await harnesses.profiles.resolveLaunch(harness, at, tuning, { fromDevice: true })
        },
        signedIn: () => undefined,
        label: (harness) => opened.harnessLabel(harness),
        place: `on ${name}`,
        scratch: join(environment.dataRoot, "moves"),
        ahead: deviceArrivalsAhead,
        launching: deviceArrivalsLaunching,
        carryHistory: async (history) => {
          const attribution = late.attribution
          if (!attribution) return false
          await attribution.carryThreadHistory(history)
          return true
        },
        carryTree: (tree, parent) => late.conversations?.agents?.adoptTree(tree, parent) ?? 0,
        carryNotes: (thread, notes) => late.conversations?.apexes?.adoptNotes(thread, notes),
        clone: (repository) => cloneRepository(git, repository),
      }
    },
    // The one checkout finder this device has (`Conversations.checkouts`): a Thread started here and a Fin placed here
    // ask it too, so a project asked for by two at once is cloned once.
    checkout: (remote, access, peer) => {
      const checkouts = late.conversations?.checkouts
      if (!checkouts) throw new Error("This device's conversations haven't opened yet.")
      return checkouts.find(remote, access, peer)
    },
    projectFiles: (root) => {
      const worktrees = workspaces.worktrees
      if (!worktrees) throw new Error("Worktrees need the Thread store, which didn't open.")
      return worktrees.borrowing.forArrival(root, workspaces.recipes, recipeApprovals)
    },
    arrivalFolder: (repoRoot, name) => {
      const worktrees = workspaces.worktrees
      if (!worktrees) throw new Error("Worktrees need the Thread store, which didn't open.")
      return worktrees.arrivalFolder(repoRoot, name)
    },
    projectCheckout: (name, members, access, peer) => {
      const checkouts = late.conversations?.checkouts
      if (!checkouts) throw new Error("This device's conversations haven't opened yet.")
      return checkouts.findProject(name, members, access, peer)
    },
    // By the rule `mako:place-harnesses` says it to the device that weighs the move, so a harness it was told is ready
    // here is taken, and one it was told isn't refuses before that device releases anything.
    harness: async (harness) => {
      const driver = harnesses.host.liveDrivers.get(harness)
      const placed = (await readPlaceHarnesses(harnesses, config.machineAgentFd === undefined)).harnesses.find((each) => each.harness === harness)
      const installed = placed?.installed ?? driver?.available(homedir()) ?? false
      return {
        label: opened.harnessLabel(harness),
        installed,
        ready: placed?.ready ?? installed,
        defaultReady: harnesses.host.accountCapabilities.get(harness)?.mode !== "selectable" ||
          !!placed?.accounts.some((account) => account.name === "default" && !account.signedOut),
        resumesElsewhere: driver?.resume?.kind === "native" && driver.resume.elsewhere !== undefined,
      }
    },
    defaultReady: async (harness) => harnesses.host.accountCapabilities.get(harness)?.mode !== "selectable" ||
      harnesses.accounts.deviceAccountReady(harness, "default"),
    received: (conversation, request) => {
      const snapshot = live.snapshot(conversation)
      return !!snapshot && (snapshot.requests.some(row => row.id === request) ||
        snapshot.control?.transfers.some(transfer => transfer.input.id === request) === true)
    },
    invoke: async (channel, args, client) => void await methods.invoke(channel, args, client ?? "move"),
    arrived: async (conversations) => cloudConversations?.arrived(conversations),
    name: async () => (await late.cloud?.deviceName?.()) ?? "this device",
  })
  return { arrival, deviceArrivals }
}
