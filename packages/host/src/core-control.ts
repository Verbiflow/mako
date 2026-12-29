import { apiRunUnreachable } from "@mako/protocol/device-runs"
import { sessionAccessTier } from "./contracts/access.js"
import { Automations, declareWorkspaceMethods, type HostPool, type AgentHost } from "./workspaces/index.js"
import { type MachineGatewayLink, MachineWorkspace, DeviceWake } from "./usage/index.js"
import { machineOffer } from "./base/machine.js"
import { nodePlatform, onLinux } from "./base/platform.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import type { Control } from "./control/index.js"
import type { SimulatorAgent } from "./contracts/simulators.js"
import type { JsonObject } from "./contracts/json.js"
import { MachineRunner, remoteCallDigest, type AccountDevice, type RemoteCaller } from "./control/load.js"
import { BorrowedSimulators, ControlSessions, SimulatorTools, controlLoad, machineDeviceReach, Vault, type RemoteControlDeps } from "./control/load.js"
import { CloudConversations, type Conversations, placeLink } from "./conversations/index.js"
import { McpProxy } from "./tools/index.js"
import { localWords } from "@mako/protocol/computer-words"
import type { CoreShell, LateParts } from "./core-parts.js"
import type { DeviceTrustParts } from "./control/load.js"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { HostSecretStore } from "./base/host-secrets.js"
import type { MachineCapability } from "./base/machine.js"
import type { Threads } from "./threads/index.js"
import type { WebHost } from "./core-parts.js"
import type { WorkspaceMovers, Workspaces } from "./workspaces/index.js"

/** What browser and computer control's load and the workspace methods read of the core. */
interface ControlParts {
  config: HostConfig
  controlSessions: ControlSessions
  simulatorTools: SimulatorTools
  mcpProxy: McpProxy | undefined
  cloudMachine: boolean
  fixtureDesk: boolean
  deviceTrust: DeviceTrustParts | undefined
  secrets: HostSecretStore
  deviceWake: DeviceWake | undefined
  shell: CoreShell
  machine: MachineCapability
  emit: (event: HostEvent, client?: string) => void
  late: LateParts
  simulatorAgent: (session: string) => SimulatorAgent | undefined
  borrowedSimulators: BorrowedSimulators | undefined
  machineLink: () => MachineGatewayLink | null
  machineRunner: MachineRunner | undefined
  threads: Threads
  live: Conversations["live"]
  apiRunOfConversation: (conversationId: string) => { key: string; name: string; places: string[]; handed?: string | undefined; } | undefined
  workspaces: Workspaces
  cloudConversations: CloudConversations | undefined
  methods: HostMethods
  environment: HostEnvironment
  workspaceMovers: WorkspaceMovers
  workspaceAutomations: Automations
  withHost: <T>(run: (host: AgentHost) => T | Promise<T>) => Promise<T>
  web: () => WebHost | undefined
  ready: () => Promise<HostPool>
  machineWorkspace: MachineWorkspace
}

/**
 * Browser and computer control, loaded at its first use (`openControlNow`) with what it reaches of the core then, and
 * the workspace methods a window's files and checkouts go through.
 */
export function openControlAndFiles({ config, controlSessions, simulatorTools, mcpProxy, cloudMachine, fixtureDesk, deviceTrust, secrets, deviceWake, shell, machine, emit, late, simulatorAgent, borrowedSimulators, machineLink, machineRunner, threads, live, apiRunOfConversation, workspaces, cloudConversations, methods, environment, workspaceMovers, workspaceAutomations, withHost, web, ready, machineWorkspace }: ControlParts) {
  /**
   * The control domain's load: the modules a turn at a time, as the core's own load (`CORE_IMPORTS`), then control
   * built, its service listening for agents' browser access, and its methods declared. Control starts reading the
   * simulators' setup as it's built; the load doesn't wait for that, which on a Mac asks Xcode and can take half a
   * minute, with the desktop app's attaching waiting on the load.
   */
  const openControlNow = async (): Promise<Control> => {
    for (const load of controlLoad) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      await load()
    }
    const { openControl, declareControlMethods, RemoteControl } = await import("./control/index.js")
    const opened = openControl({ ...config, sessions: controlSessions, simulatorTools,
      ...(mcpProxy && !cloudMachine && !fixtureDesk && { deviceMcp: mcpProxy.deviceTools() }),
      ...(deviceTrust && { deviceTrust, deviceAnswers: secrets.deviceAnswers }), ...(deviceWake && { wakePeer: async (device: string) => void await deviceWake.send(device) }), ...(cloudMachine && shell.machineDesktop && { desktopOnDemand: shell.machineDesktop }) }, machine, shell.jobs, emit, () => late.updates?.desktopChanged(), simulatorAgent, {
      leaseOf: (via, thread) => late.lending?.leaseOf(via, thread, "ios-simulator")?.id,
      used: (lease, verb) => late.lending?.used(lease, verb),
      artifact: async (lease, file, name) => {
        if (!late.lending) throw new Error(localWords("This Mac lends nothing"))
        return late.lending.artifact(lease, file, name)
      },
    }, borrowedSimulators)
    // The person's other devices, from a Thread's control session: listed from the account, each call to that
    // device's host over the account's link (`RemoteControl`, `mako:control-remote`).
    const deviceLink = config.machineAgentFd === undefined && !fixtureDesk ? placeLink(() => late.cloud) : undefined
    late.machineThreadsLink = deviceLink
    // A cloud Thread's machine reaches them through the account, on its own credential (`@mako/protocol/device-control`).
    const reach: Pick<RemoteControlDeps, "devices" | "call"> | undefined = deviceLink ? {
      devices: async () => {
        const devices = late.cloud?.devices
        if (!late.cloud || !devices) throw new Error(localWords("Sign this Mac in to your account to reach your other devices."))
        return devices.call(late.cloud)
      },
      call: async (device, channel, args) => (await deviceLink.call({ kind: "device", device: device.id, name: device.name }, channel, args)) ?? null,
    } : config.machineAgentFd !== undefined && !fixtureDesk ? machineDeviceReach(machineLink, machineRunner) : undefined
    // A cloud machine keeps copies of a device's sign-ins in memory alone, none past this host (`Vault`).
    const vault = config.machineAgentFd !== undefined && onLinux() ? new Vault("/dev/shm/mako-vault") : undefined
    if (vault) {
      void vault.wipe()
      shell.stopping.signal.addEventListener("abort", () => void vault.wipe(), { once: true })
    }
    // The calling Thread's Apex here: itself when it is one, else the Apex it runs under; a grant may stand for it.
    const apexOf = (conversationId: string) => {
      const thread = threads.store?.journalPlacement(conversationId)?.thread
      if (!thread) return undefined
      return threads.store?.apex(thread) ? thread : threads.store?.edges().of(thread)?.parent
    }
    const remoteControl = reach && new RemoteControl({
      // A desktop signs each call with its own runner, under the grant the device gave the Thread (`DeviceTrustHost`).
      ...(deviceTrust && {
        authorize: async (conversationId: string, device: AccountDevice, caller: RemoteCaller, command: JsonObject) => {
          const apex = apexOf(conversationId)
          return deviceTrust.trust.callerAuth(device.id, { thread: caller.thread, ...(apex && { apex }), action: String(command.action), digest: await remoteCallDigest(caller, command) })
        },
      }),
      ...reach,
      activeRequest: (id) => live.activeRequest(id),
      ...(deviceWake && {
        // A desktop wake can route through another account device. Only the cloud list filters peers for API runs.
        wake: async (device: string, conversationId: string) => {
          if (!apiRunOfConversation(conversationId)) await deviceWake.wake(device)
        },
      }),
      store: opened.transfers,
      ...(vault && { vault }),
      caller: (conversationId) => {
        const thread = threads.store?.journalPlacement(conversationId)?.thread
        const session = live.session(conversationId)
        if (!thread || !session) return undefined
        return { thread, label: threads.store?.apex(thread)?.name ?? threads.store?.thread(thread)?.title ?? session.title ?? "a Thread", tier: sessionAccessTier(session) ?? "ask" }
      },
      dataDir: (conversationId) => workspaces.environments?.launchedWith(conversationId)?.threadDataDir,
      quietSince: (deviceId) => cloudConversations?.deviceQuietSince(deviceId),
      // An API run's tree reaches only the devices its key names that accept API runs, as the account says now.
      apiRunRefusal: async (conversationId, device) => {
        const bound = apiRunOfConversation(conversationId)
        if (!bound) return undefined
        const now = (await reach.devices().catch(() => undefined))?.devices.find((each) => each.id === device.id)
        return apiRunUnreachable(bound, { kind: "device", id: device.id, name: device.name, ...(now?.apiRuns !== undefined && { apiRuns: now.apiRuns }) })
      },
    })
    if (remoteControl) late.remoteControl = remoteControl
    late.controlService = await opened.startService((conversationId, bindingId) => live.authorizeAgent(conversationId, bindingId), remoteControl && {
      devices: () => remoteControl.list().then((devices) => devices.map((device) => ({ ...device }))),
      device: (conversationId, name, command, signal) => remoteControl.call(conversationId, name, command, signal),
    })
    declareControlMethods(methods, opened, environment.appRoot, config.executable)
    return opened
  }

  const files = declareWorkspaceMethods(methods, {
    workspaces,
    movers: workspaceMovers,
    live,
    automations: workspaceAutomations,
    withHost,
    windowStream: client => web()?.windowStream(client),
    windowShown: (client, shown) => web()?.windowShown(client, shown) ?? false,
    session: {
      liveSummaries: () => cloudConversations ? cloudConversations.summaries(live.summaries()) : live.summaries(),
      archives: () => threads.archives.snapshot(),
      ready,
      withHost,
      platform: nodePlatform(),
      machine: () => machineOffer(machine),
      sourceRoot: config.development ? environment.appRoot : undefined,
      onWorkspaceChanged: (cwd) => workspaceAutomations.opened(cwd),
      elsewhere: async (conversation, cwd) => cloudConversations?.folder(conversation, cwd),
      unmadeFolder: () => machineWorkspace.unmade(),
    },
    emit,
    machine,
  })
  return { files, openControlNow }
}
