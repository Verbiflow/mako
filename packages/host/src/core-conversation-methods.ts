import type { Git } from "@mako/git"
import type { MoveTree } from "@mako/protocol/moves"
import { recentWorktree, worktreeActivity } from "./contracts/sync-window.js"
import { join } from "node:path"
import { VariableValues } from "./base/variable-values.js"
import type { ThreadId } from "./contracts/thread-identity.js"
import { workspaceLog } from "./base/workspace-log.js"
import { hostWarn } from "./base/host-log.js"
import { ToolRefusals } from "./base/tool-refusals.js"
import { PEER_FILES_DENIED } from "./contracts/host-connection.js"
import { WorkspaceClients, ConversationFiles } from "./workspaces/index.js"
import { type MachineGatewayLink, MachineWorkspace, declareMachineSetupMethods, declareDeviceSlotMethods, declareMachineThreadsChoice } from "./usage/index.js"
import { AccessChoiceStore, FinDefaultsStore } from "./harnesses/index.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import type { Json } from "@mako/protocol"
import { agentCallTrust, machineAgentCallTrust, machineDeviceReach, type MachineRunner } from "./control/load.js"
import { declareAppearanceMethods, declareAutomationToolMethods, declareHarnessToolMethods, declareMachineToolMethods, declareSettingsMethods, declareAgentAskMethods, declareThreadActMethods, type MoveArrivalDeps, declareConversationMethods, CloudConversations, CloudHandOffs, SessionPublisher, declareThreadMoveMethods, type Conversations, SlotFolders, type SlotFolder, DeviceArrivals, JournalBackups } from "./conversations/index.js"
import { declareSkillToolMethods, declareMcpToolMethods, declareHookToolMethods, declareConfigProposalMethods } from "./tools/index.js"
import { ConversationMedia, TurnMedia } from "./media/index.js"
import { accountApexesOf, machineRecords, type LateParts } from "./core-parts.js"
import type { CarriedNotes, WorkspaceMovers, Workspaces } from "./workspaces/index.js"
import type { DeviceTrustParts } from "./control/load.js"
import type { Harnesses } from "./harnesses/index.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { HostTelemetry } from "./usage/index.js"
import type { ThreadCatalog, ThreadLifecycle, Threads } from "./threads/index.js"
import type { Attribution } from "./attribution/index.js"

/** The slot's folder from the agent's word: where the clone is, and the folder moves name for it, when it said one. */
function slotFolderOf(made: { path: string; asked?: string } | undefined): SlotFolder | undefined {
  return made?.asked === undefined ? undefined : { asked: made.asked, path: made.path }
}

/** What the conversation methods and the agents' tool methods read of the core. */
interface ConversationMethodsParts {
  methods: HostMethods
  toolRefusals: ToolRefusals
  late: LateParts
  cloudConversations: CloudConversations | undefined
  deviceInventory: boolean
  peerHistory: NonNullable<Parameters<typeof declareConversationMethods>[1]["peerHistory"]>
  journalBackups: JournalBackups | null
  deviceTrust: DeviceTrustParts | undefined
  cloudHandOffs: CloudHandOffs | undefined
  git: Git
  sessions: SessionPublisher
  variableValues: VariableValues
  turnMedia: TurnMedia
  conversationMedia: ConversationMedia
  opened: Conversations
  harnesses: Harnesses
  threads: Threads
  workspaces: Workspaces
  workspaceMovers: WorkspaceMovers
  lifecycle: ThreadLifecycle
  telemetry: HostTelemetry
  conversationFiles: ConversationFiles
  workspace: () => Promise<string>
  emit: (event: HostEvent, client?: string) => void
  accessChoices: AccessChoiceStore
  finDefaults: FinDefaultsStore
  deviceArrivals: DeviceArrivals | undefined
  arrival: MoveArrivalDeps | undefined
  machineWorkspace: MachineWorkspace
  machineLink: () => MachineGatewayLink | null
  /** On a cloud machine: the key its calls are signed with; it reads the account's devices on the machine's credential too. */
  machineRunner: MachineRunner | undefined
  workspaceClients: WorkspaceClients
  live: Conversations["live"]
  catalog: ThreadCatalog
  environment: HostEnvironment
  threadOutside: (thread: ThreadId) => { path: string; access: "write" | "read"; secret: boolean; }[]
  threadHistory: (thread: ThreadId) => ReturnType<Attribution["threadHistory"]> | undefined
  threadTree: (thread: ThreadId) => MoveTree | undefined
  threadNotes: (thread: ThreadId) => CarriedNotes | undefined
}

/**
 * The conversation methods every window calls (`declareConversationMethods`), with what each reads of the core, and
 * the methods behind agents' Mako tools, each of which reads its tool from the late parts once it's made.
 */
export function declareCoreConversationMethods({ methods, toolRefusals, late, cloudConversations, deviceInventory, peerHistory, journalBackups, deviceTrust, cloudHandOffs, git, sessions, variableValues, turnMedia, conversationMedia, opened, harnesses, threads, workspaces, workspaceMovers, lifecycle, telemetry, conversationFiles, workspace, emit, accessChoices, finDefaults, deviceArrivals, arrival, machineWorkspace, machineLink, machineRunner, workspaceClients, live, catalog, environment, threadOutside, threadHistory, threadTree, threadNotes }: ConversationMethodsParts) {
  declareConversationMethods(methods, {
    toolRefusals,
    ...late.projectSync && { projectSync: late.projectSync },
    ...cloudConversations && { savedWorktree: request => cloudConversations.readSavedWorktree(request) },
    ...deviceInventory && { peerHistory },
    ...journalBackups && { journalRestore: (id: string) => journalBackups.restore(id) },
    workspacePermission: async (device, thread, digest, proof, snapshot) => {
      const denied = PEER_FILES_DENIED
      if (!deviceTrust || !(await deviceTrust.access.setting()).elsewhere) throw new Error(denied)
      for (const signed of [proof?.auth, proof?.hybrid]) {
        if (signed && (signed.cert.issuer.kind !== "device" || signed.cert.issuer.device !== device)) throw new Error(denied)
      }
      const result = await deviceTrust.trust.check({
        via: "desktop:" + device, thread, action: "mako:peer-workspace", label: "Read this Thread’s files",
        needs: "files", carried: proof, digest: async () => digest, existingOnly: !!snapshot,
      })
      if (!result.run || result.refusal === "grant-revoked") throw new Error(denied)
      const caller = (proof?.hybrid ?? proof?.auth)?.cert.issuer
      if (caller?.kind !== "device") throw new Error(denied)
      const grant = result.trust === "granted" || result.trust === "issued" ? result.grant : undefined
      if (snapshot) {
        const { request: { source, folder }, grant: id, branch, activity } = snapshot
        if (result.trust !== "granted" || !grant || grant.id !== id || grant.account !== source.account ||
            grant.device !== source.device || grant.scope.kind !== "thread" || grant.scope.thread !== thread) throw new Error(denied)
        const enabled = await cloudConversations?.worktreePermission(snapshot.request)
        const allowed = async () => {
          if (!enabled?.() || await cloudHandOffs?.checkpointsOff(folder)) {
            workspaceLog(git).note("worktree-snapshot", "source", "skipped", enabled ? "opt-out" : "unavailable")
            return false
          }
          if (!deviceTrust.trust.deviceToolCaller(device, caller.key, thread)) return false
          const now = Date.now()
          return recentWorktree(activity, now) && deviceTrust.access.elsewhere() &&
            deviceTrust.trust.operationAllowed(grant) && sessions.listed()?.some(row =>
              row.session === source.session && row.worktree?.branch === branch && worktreeActivity(row) === activity) === true
        }
        return Object.assign(allowed, { holds: (bytes: Buffer) => (variableValues.redaction()?.mask(bytes) ?? bytes) !== bytes })
      }
      return async () => (await deviceTrust.access.setting()).elsewhere &&
        (grant ? deviceTrust.trust.operationAllowed(grant) : await deviceTrust.access.protection() !== "enforce") &&
        deviceTrust.trust.pairedCaller(device, caller.key)
    },
    heldRedaction: () => variableValues.redaction(),
    // An Apex on another of the person's devices on its Fins here: held to this device's grant first. A cloud machine
    // keeps no grants: it holds the call to its account's own list of its desktops instead (`machineAgentCallTrust`).
    ...(deviceTrust ? {
      agentCallTrust: (via: string, channel: string, args: Json[]) => agentCallTrust(deviceTrust, via, channel, args, (apex) => {
        const named = accountApexesOf(late.cloudConversations).find((each) => each.thread === apex)?.name
        return named ? `Apex ${named}` : "a Thread on another of your devices"
      }),
    } : machineRunner && {
      agentCallTrust: machineAgentCallTrust(async () => (await machineDeviceReach(machineLink, machineRunner).devices()).devices),
    }),
    shownFile: (conversation, path) => turnMedia.shownFile(conversation, path),
    keptMedia: (conversation, real) => conversationMedia.kept(conversation, real),
    conversations: opened,
    profiles: harnesses.profiles,
    ownCopyReady: (harness) => harnesses.updates.ready(harness),
    threads,
    workspaces,
    movers: workspaceMovers,
    lifecycle,
    telemetry,
    files: conversationFiles,
    invoke: (channel, args, client, history, correlationId) => methods.invoke(channel, args, client, history, correlationId),
    workspace,
    emit,
    accessMode: (harness) => accessChoices.mode(harness),
    used: (harness, settings) => {
      try {
        finDefaults.use(harness, settings)
      } catch (error) {
        hostWarn("agents", "the model the person used couldn't be kept for their Fins", { harness, error: error instanceof Error ? error.message : String(error) })
      }
    },
    ...(deviceArrivals && { deviceArrivals }),
    ...(arrival && {
      arrival,
      // A slot on a person's own machine (its agent says so as it starts the host): moves name the device's folder,
      // and its clone is the slot's own.
      ...(process.env.MAKO_MACHINE_SLOT === "1" && {
        slotFolders: new SlotFolders(
          () => slotFolderOf(machineWorkspace.made),
          async () => {
            const settled = await machineWorkspace.settled()
            return "path" in settled ? slotFolderOf(settled) : undefined
          },
          (harness) => {
            const resume = harnesses.host.liveDrivers.get(harness)?.resume
            return resume?.kind === "native" && resume.elsewhere !== undefined
          },
        ),
      }),
      departure: {
        git,
        records: () => machineRecords(machineLink()),
        workspace: () => workspaceClients.homePath(),
        workspaceProblem: () => machineWorkspace.problem,
        blockers: (thread) => live.moves.settledBlockers(thread),
        threads: () => threads.store ?? undefined,
        moves: live.moves,
        native: (conversationId) => {
          const session = live.snapshot(conversationId)?.session
          return session?.harness && session.nativeId && session.nativePath ? { harness: session.harness, nativeId: session.nativeId, path: session.nativePath } : undefined
        },
        send: (link, paths) => catalog.sendRecords(link, paths),
        scratch: join(environment.dataRoot, "moves"),
        outside: threadOutside,
        history: threadHistory,
        tree: threadTree,
        notes: threadNotes,
      },
    }),
  })
  // A hand-over from another device that a stopped host left under way goes on where it stood.
  void deviceArrivals?.resume().catch((error: Error) => hostWarn("moves", "hand-overs from other devices couldn't be taken up again", { error: error.message }))
  declareThreadMoveMethods(methods, () => late.threadMoves)
  declareThreadActMethods(methods, () => late.threadActs)
  declareSettingsMethods(methods, () => late.settingsTool)
  declareAppearanceMethods(methods, () => late.appearanceTool)
  declareHarnessToolMethods(methods, () => late.harnessTool)
  declareMachineToolMethods(methods, () => late.machineTool)
  declareMachineSetupMethods(methods, () => late.machineSetups)
  declareDeviceSlotMethods(methods, () => late.deviceSlots, () => late.advertiser?.again())
  // Settings › Devices' "Run cloud Threads here", for another of the person's machines, said to its host; declared on
  // every host, answered where it reaches the person's other devices.
  declareMachineThreadsChoice(methods, () => late.machineThreadsLink && ((device, channel, args) => late.machineThreadsLink!.call({ kind: "device", device, name: device }, channel, args)))
  declareAutomationToolMethods(methods, () => late.automationTool)
  declareSkillToolMethods(methods, () => late.skillTool)
  declareHookToolMethods(methods, () => late.hookTool)
  declareMcpToolMethods(methods, () => late.mcpTool)
  declareConfigProposalMethods(methods, () => late.proposalCards)
  declareAgentAskMethods(methods, () => late.agentAsks)
}
