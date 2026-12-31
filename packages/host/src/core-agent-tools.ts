import { resolveSessionSettings } from "@mako/sessions/settings"
import { createHash } from "node:crypto"
import { routingSettings } from "./contracts/limit-policy.js"
import type { FinDefaultsStore } from "./harnesses/index.js"
import { apiRunUnreachable } from "@mako/protocol/device-runs"
import { SkillProposalSchema } from "./contracts/skill-tool.js"
import { HookProposalSchema, McpProposalSchema, RuleProposalSchema } from "./contracts/config-kinds.js"
import { ProposalCards, RemovalHold, type ConfigProposalsDeps } from "./base/config-proposals.js"
import { ProseGuard } from "./base/prose-guard.js"
import { z } from "zod"
import { decodeRuntimeValue } from "./contracts/runtime-value.js"
import { sessionAccessTier } from "./contracts/access.js"
import type { ThreadReturnOutcome } from "./contracts/cloud-threads.js"
import { homedir } from "node:os"
import { join } from "node:path"
import { ThreadIdSchema } from "./contracts/thread-identity.js"
import { hostLog, hostWarn } from "./base/host-log.js"
import { detachedSecrets } from "./base/host-secrets.js"
import { WorkspaceClients, AutomationStore, automationUuid, ProjectVariables, VariableAsks, MachineVariableAsks, type VariableAsking } from "./workspaces/index.js"
import { ProposalFile } from "./base/proposal-file.js"
import { MachineSetups, hostBuildCheckout, machineSetupCache, DeviceSlots } from "./usage/index.js"
import { PreferenceStore } from "./harnesses/index.js"
import { presentMachine } from "./base/machine.js"
import { onLinux } from "./base/platform.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { conversationNamed } from "./threads/index.js"
import { RuleProposals, MemoryMerges, AgentAskGate, AutomationTool, HarnessTool, MachineTool, SettingsTool, AppearanceTool, ThreadActTool, CloudContinues, CloudConversations, CloudMoves, CloudReturns, folderRepository, namedUuid, ThreadMoveTool, type Conversations, placeLink, deviceNamed } from "./conversations/index.js"
import { SkillTool, skillBackups, McpProposals, McpTool, McpOAuth, ThreadServers, HookTool, CREDENTIAL_TEXT } from "./tools/index.js"
import type { CoreShell, LateParts } from "./core-parts.js"
import type { Git } from "@mako/git"
import type { Harnesses, ProviderHost } from "./harnesses/index.js"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { HostSecretStore } from "./base/host-secrets.js"
import type { MachineCapability } from "./base/machine.js"
import type { Threads } from "./threads/index.js"
import type { Tools } from "./tools/index.js"
import type { Workspaces } from "./workspaces/index.js"

/** A host call's answer as Settings' own calls give it: any JSON, or none. */
const HostAnswerSchema = z.lazy(() => z.json().optional())
/**
 * The deliberate Apexes the account lists (`ListedSession.apex`), each with where it runs as the list says it: a
 * device by its name where this host knows it, or the cloud, and since when its device has been quiet.
 */

/** Each harness's installed version as `mako:harness-updates` reads it, for a machine set up from here. */
const InstalledHarnessesSchema = z.lazy(() => z.record(z.string(), z.object({ installed: z.string().optional() }).loose()))

/** What agents' Mako tools and their config proposals read of the core. */
interface AgentToolsParts {
  finDefaults: FinDefaultsStore
  late: LateParts
  live: Conversations["live"]
  projectVariables: ProjectVariables | undefined
  config: HostConfig
  fixtureDesk: boolean
  git: Git
  threads: Threads
  cloudConversations: CloudConversations | undefined
  workspaces: Workspaces
  apiRunOfConversation: (conversationId: string) => { key: string; name: string; places: string[]; handed?: string | undefined; } | undefined
  cloudMoves: CloudMoves | undefined
  cloudReturns: CloudReturns | undefined
  cloudContinues: CloudContinues | undefined
  returnOn: (device: { device: string; name: string; }, conversationId: string, move: string) => Promise<ThreadReturnOutcome>
  devicesLink: ReturnType<typeof placeLink>
  methods: HostMethods
  pinApiRun: (conversationId: string) => { key: string; name: string; places: string[]; handed?: string | undefined; } | undefined
  providerHost: ProviderHost
  environment: HostEnvironment
  emit: (event: HostEvent, client?: string) => void
  machine: MachineCapability
  shell: CoreShell
  tools: Tools
  preferences: PreferenceStore
  followSkills: (() => Promise<void>) | undefined
  secrets: HostSecretStore
  harnesses: Harnesses
  workspaceClients: WorkspaceClients
}

/**
 * The tools agents act through for the person (`docs/agent-abilities.md`): asks below full access, variables, Thread
 * moves and acts, settings, appearance, harnesses, machines and device slots, skills, MCP servers, rules, memories,
 * hooks and automations, with the proposal cards the config tools put before the person. It returns the automation
 * store, which the prose guard here reads first and the automations keep.
 */
export function openAgentTools({ late, live, finDefaults, projectVariables, config, fixtureDesk, git, threads, cloudConversations, workspaces, apiRunOfConversation, cloudMoves, cloudReturns, cloudContinues, returnOn, devicesLink, methods, pinApiRun, providerHost, environment, emit, machine, shell, tools, preferences, followSkills, secrets, harnesses, workspaceClients }: AgentToolsParts) {
  // What an agent below full access asks the person, for every tool that acts for them.
  late.agentAsks = new AgentAskGate(live.asks)
  const agentAsks = late.agentAsks
  // An agent's request for variables: the person's card takes each value, and the agent hears only the names.
  // On a cloud machine the card writes to the account by the project's repository, and the account places the values here.
  const tellAgent = async (conversation: string, key: string, text: string) => {
    const agents = late.conversations?.agents
    if (!agents) throw new Error("This host's agents aren't open.")
    await agents.noteFromMako(conversation, namedUuid(key), text)
  }
  const variableAsks: VariableAsking | undefined = projectVariables
    ? new VariableAsks({
        variables: projectVariables,
        ask: (conversation, want, same) => agentAsks.ask(conversation, want, same),
        tell: tellAgent,
        // The values are in the account now: the harness starts again on them before the agent's next message.
        refresh: (conversation) => live.refreshEnvironment(conversation),
      })
    : config.machineAgentFd !== undefined && !fixtureDesk
      ? new MachineVariableAsks({
          ask: (conversation, want, same) => agentAsks.ask(conversation, want, same),
          tell: tellAgent,
          repositoryOf: async (folder) => (await folderRepository(git, folder)).url,
        })
      : undefined
  // The same three moves for an agent's `thread_move` and `mako thread move`: its own Thread, or the person's named one.
  // An agent's ask is answered on the path a harness's approval is, by whoever answers: one answer for each.
  live.asks.answering = async (conversation, ask, allow) => { await late.agentAsks?.answer(conversation, ask, allow) }
  late.threadMoves = new ThreadMoveTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    named: (ref) => (threads.store ? conversationNamed(threads.store, ref) : { conversation: ref }),
    place: (id) => {
      if (live.session(id) && !cloudConversations?.has(id)) return "here"
      const row = cloudConversations?.listedRow(id)
      return row ? (row.runsOn.kind === "cloud" ? "cloud" : "device") : cloudConversations?.has(id) ? "cloud" : undefined
    },
    tier: (id) => sessionAccessTier(live.session(id)),
    busy: (id) => {
      const snapshot = live.snapshot(id)
      return Boolean(snapshot && (snapshot.session.status === "starting" || snapshot.session.status === "running" || snapshot.requests.some((request) => request.status === "queued" || request.status === "dispatching")))
    },
    ownWorktree: (id) => workspaces.worktrees?.threadCheckout(id) !== undefined,
    machine: config.machineAgentFd !== undefined,
    apiRunRefusal: async (id, to) => {
      const bound = apiRunOfConversation(id)
      if (!bound) return undefined
      if (to === "cloud") return apiRunUnreachable(bound, { kind: "cloud" })
      const listed = await late.cloud?.devices?.().catch(() => undefined)
      const device = to === "here" ? listed?.devices.find((each) => each.id === listed.current) : listed?.devices.find((each) => each.id === to.device)
      const deviceId = to === "here" ? device?.id ?? "" : to.device
      return apiRunUnreachable(bound, { kind: "device", id: deviceId, name: device?.name ?? (to === "here" ? "this device" : to.name ?? to.device), ...(device?.apiRuns !== undefined && { apiRuns: device.apiRuns }) })
    },
    moves: () => cloudMoves && cloudReturns && cloudContinues ? {
      move: (id, move, handOff, to) => cloudMoves.move(id, move, handOff, to ? { to } : {}),
      refusal: (id, to) => cloudMoves.refusal(id, to),
      treeKeeps: (id) => cloudMoves.treeKeepsSettled(id),
      check: (id, to) => cloudMoves.check(id, to),
      bringBack: (id, move) => cloudReturns.bringBack(id, move),
      bringTo: (id, move, to) => returnOn(to, id, move),
      continue: (id, op) => cloudContinues.press(id, op),
    } : undefined,
    // A device the move names, among the account's (`deviceNamed`), as a Fin's place is found.
    device: async (name) => {
      const [devices, self] = await Promise.all([devicesLink.devices(), devicesLink.self()])
      if (!self) return { why: "This device isn't signed in to Mako, so it can't reach your other devices." }
      const named = deviceNamed(devices, self, name)
      if ("why" in named) return named
      return named.here ? { here: true as const } : { device: named.device.id, name: named.device.name }
    },
    gate: late.agentAsks,
    tell: tellAgent,
    asked: join(environment.dataRoot, "thread-moves-asked.json"),
  })
  // A selection can use only the existing process account. It never requests another login or a model connection.
  const currentAccount = (id: string) => {
    const session = live.session(id)
    const account = session?.executionContext?.account
    if (!session || account?.kind !== "configured" || session.executionContext?.confirmation?.kind === "differs" || apiRunOfConversation(id))
      throw new Error("No eligible running account")
    const pin = live.pinnedAccount(id, session.harness, "move")
    if (pin && pin !== account.name) throw new Error("The pinned account changed")
    return { harness: session.harness, cwd: session.cwd, name: account.name, pin, model: session.settings?.model }
  }
  live.models.access = {
    owner: () => preferences.owner,
    routing: () => config.machineAgentFd === undefined && routingSettings(finDefaults.limitApproval()).modelRouting,
    catalog: async id => {
      const { harness, cwd, name, model } = currentAccount(id)
      const profile = await harnesses.profiles.get(harness, false, cwd, name)
      if (!profile.available || profile.stale || profile.listingFailed || profile.pending || profile.signInRequired) return { models: [] }
      const adapter = providerHost.liveDrivers.get(harness)?.modelRoutes
      const named = adapter?.kind === "accepts" ? adapter.model : undefined
      const connections = new Set(named ? (await providerHost.modelConnections.snapshot()).connections.flatMap(connection =>
        connection.models.map(model => named(connection.id, model.id))) : [])
      if (model && connections.has(model)) return { models: [] }
      return {
        models: profile.models.filter(model => !connections.has(model.id)),
        order: preferences.value("models.order"),
        preferred: resolveSessionSettings({
          context: "new", phase: "launch", models: profile.models, defaults: profile.settings,
          preference: preferences.value("models.defaults")?.[harness],
        }).settings.model,
      }
    },
    login: async id => {
      const { harness, name, pin } = currentAccount(id)
      const state = await harnesses.accounts.signInState(harness, name)
      if (!pin && state.selected !== name) throw new Error("The account changed")
      return createHash("sha256").update(JSON.stringify([harness, name, state.credential])).digest("hex")
    },
    validate: async (id, settings) => {
      const { harness, name, cwd } = currentAccount(id)
      const resolved = await harnesses.profiles.resolveLaunch(harness, cwd, settings, { account: name, exactModel: settings.model })
      if (resolved?.model !== settings.model) return false
      const account = (await harnesses.accounts.standing(harness, name, false, settings.model)).find(item => item.name === name)
      const standing = await harnesses.accounts.heldStanding(harness, name)
      return Boolean(account && !account.unusable && !account.spent && standing.route === "subscription")
    },
  }
  late.threadActs = new ThreadActTool({
    model: (id, key, asked) => live.models.select(id, key, asked),
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    named: (ref) => (threads.store ? conversationNamed(threads.store, ref) : { conversation: ref }),
    threadOf: (id) => threads.store?.journalPlacement(id)?.thread,
    apexNamed: (ref) => late.conversations?.apexes?.named(ref),
    tier: (id) => sessionAccessTier(live.session(id)),
    invoke: async (channel, args) => HostAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args))),
    gate: late.agentAsks,
    pinApiRun: (id) => pinApiRun(id),
  })
  late.settingsTool = new SettingsTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    tier: (id) => sessionAccessTier(live.session(id)),
    // Most of Settings' changes answer nothing.
    invoke: async (channel, args) => HostAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args))),
    harnesses: () => providerHost.profiles.list().map((loader) => loader.provider),
    gate: late.agentAsks,
  })
  // An agent's `appearance_set`: the person's palette, through the preference Settings writes.
  late.appearanceTool = new AppearanceTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    titleOf: (id) => live.listedOne(id)?.threadTitle,
    invoke: async (channel, args) => HostAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args))),
  })
  late.harnessTool = new HarnessTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    tier: (id) => sessionAccessTier(live.session(id)),
    invoke: async (channel, args) => HostAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args))),
    machine: config.machineAgentFd !== undefined,
    gate: late.agentAsks,
  })
  // Add a machine over SSH, from Settings › Devices or an agent's `machine` tool: from a person's Mac, never a cloud machine.
  if (config.machineAgentFd === undefined) {
    const approving = new Set<string>()
    late.machineSetups = new MachineSetups({
      buildRoot: () => hostBuildCheckout(environment.dataRoot),
      cloud: () => late.cloud?.gateway()?.origin,
      cacheRoot: machineSetupCache(environment.dataRoot),
      // The harnesses installed on this Mac, which a machine gets unless the person names others.
      harnesses: async () => {
        const updates = InstalledHarnessesSchema.catch({}).parse(decodeRuntimeValue(await methods.invoke("mako:harness-updates", [])))
        return Object.entries(updates).flatMap(([harness, info]) => (info.installed ? [harness] : []))
      },
      changed: (setup) => {
        emit({ type: "machine-setup", setup })
        // Its approval page opens once, where the person is; the code is on every surface that shows the setup.
        if (setup.state.step === "approve" && !setup.auto && !approving.has(setup.id) && machine.kind !== "absent") {
          approving.add(setup.id)
          void presentMachine(machine).openUrl(setup.state.page).catch(() => {})
        }
      },
      log: (message, fields) => hostLog("machine-setup", message, fields),
    })
    late.machineTool = new MachineTool({
      conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
      tier: (id) => sessionAccessTier(live.session(id)),
      setups: () => late.machineSetups,
      wake: () => late.deviceWake,
    })
  }
  // A Linux machine of the person's set up to take cloud Threads: each runs in a slot here (`DeviceSlots`), never on a
  // Mac or a cloud machine, and nowhere unless its setup turned it on.
  // On where Mako set the machine up (`MAKO_DEVICE_SLOTS=1`, written by its setup), and wherever its person turns it on.
  const slotsHostRoot = onLinux() && config.machineAgentFd === undefined ? hostBuildCheckout(environment.dataRoot) : undefined
  if (slotsHostRoot) {
    const slots = new DeviceSlots({ home: join(homedir(), ".mako-host"), hostRoot: slotsHostRoot, byDefault: process.env.MAKO_DEVICE_SLOTS === "1", log: (message, fields) => hostLog("device-slots", message, fields) })
    late.deviceSlots = slots
    void slots.load().then(() => slots.restore()).catch((error: Error) => hostWarn("device-slots", "the slots didn't start again", { error: error.message }))
    shell.stopping.register("device slots", () => slots.stop())
  }
  // Agents' config proposals of every kind but automations': one lifecycle's deps, one run of removals, one Inbox card.
  const proposalDeps: ConfigProposalsDeps = {
    asks: { raise: (conversation, want) => late.agentAsks!.ask(conversation, want, (open) => open.kind === "proposal" && want.kind === "proposal" && open.proposal === want.proposal).id, settle: (conversation, ask) => void live.asks.settle(conversation, ask) },
    tell: async (conversation, request, text) => {
      const agents = late.conversations?.agents
      if (!agents) throw new Error("This host's agents aren't open.")
      await agents.noteFromMako(conversation, request, text)
    },
    uuid: automationUuid,
    now: () => Date.now(),
  }
  const removals = new RemovalHold(() => Date.now())
  const proposalCards = new ProposalCards()
  // What the turn's sender and the Thread's stored words say of a change an agent would make at once.
  // Automations' runs, which the prose guard reads to know an automation's prompt, and the automations below keep.
  const automationsFolder = join(environment.dataRoot, "automations")
  const automationStore = new AutomationStore(automationsFolder)
  const proseGuard = new ProseGuard({
    requests: (id) => live.held(id)?.requests,
    active: (id) => live.activeRequest(id),
    // The runs at work in it and its newest: the turns an automation began, whose words are its prompt.
    automationRequests: (id) => new Set([...automationStore.runsOf(id), automationStore.runByConversation(id)].flatMap((run) => (run?.thread ? [run.thread.request] : []))),
    reads: (id) => late.conversations?.apexes?.proseOf(id) ?? { rules: [], memories: [] },
  })
  late.skillTool = new SkillTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    cwdOf: (id) => live.session(id)?.cwd,
    harnessOf: (id) => live.session(id)?.harness,
    titleOf: (id) => live.listedOne(id)?.threadTitle,
    threadFolder: async (id) => {
      const thread = threads.store?.journalPlacement(id)?.thread
      return thread ? workspaces.threadData?.ensure(thread) : undefined
    },
    discover: (cwd) => tools.skills.discover(cwd),
    agentsRoot: join(homedir(), ".agents", "skills"),
    backups: skillBackups(environment.dataRoot),
    addTools: () => preferences.value("agents.addTools") === true,
    spread: async () => followSkills?.(),
    changed: (conversation) => {
      tools.skillSnapshots.changed()
      void live.skillsChanged(conversation).catch((error: Error) => hostWarn("skills", "a running session didn't take a skill written for it; its next launch does", { conversation, error: error.message }))
    },
    store: new ProposalFile(join(environment.dataRoot, "proposals", "skill.json"), SkillProposalSchema),
    proposals: proposalDeps,
    removals,
    guard: proseGuard,
  })
  const skillTool = late.skillTool
  proposalCards.add("skill", { ready: () => skillTool.ready(), view: (proposal) => skillTool.view(proposal) })
  const mcpList = tools.mcpList
  if (mcpList) {
    const servers = new McpProposals({
      list: mcpList,
      store: new ProposalFile(join(environment.dataRoot, "proposals", "mcp.json"), McpProposalSchema),
      proposals: proposalDeps,
    })
    late.mcpProposals = servers
    proposalCards.add("mcp", { ready: () => servers.ready(), view: (proposal) => servers.view(proposal) })
    const threadData = () => {
      const data = workspaces.threadData
      if (!data) throw new Error("This host keeps no Thread data folders.")
      return data
    }
    const listSecrets = (fixtureDesk ? detachedSecrets() : secrets).secrets
    // Sign-ins to the servers that ask for one: only the person's button starts one, in their default browser.
    const oauth = new McpOAuth({
      secrets: listSecrets,
      openUrl: async (url) => {
        if (machine.kind === "absent") return hostLog("tools", "no browser here; an MCP server's sign-in page waits for whoever opens it", { reason: machine.reason })
        await presentMachine(machine).openUrl(url)
      },
      endpoint: () => late.mcpProxy?.endpoint(),
    })
    late.mcpOAuth = oauth
    mcpList.signOut = (key) => oauth.signOut(key)
    mcpList.signedIn = (key) => oauth.signedIn(key)
    late.threadServers = new ThreadServers((thread) => threadData().path(ThreadIdSchema.parse(thread)), listSecrets)
    late.threadServers.signOut = (key) => oauth.signOut(key)
    const mcpTool = new McpTool({
      conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
      cwdOf: (id) => live.session(id)?.cwd,
      titleOf: (id) => live.listedOne(id)?.threadTitle,
      harnessOf: (id) => live.session(id)?.harness,
      threadOf: (id) => threads.store?.journalPlacement(id)?.thread,
      threadFolder: async (id) => {
        const thread = threads.store?.journalPlacement(id)?.thread
        return thread ? workspaces.threadData?.ensure(thread) : undefined
      },
      threads: late.threadServers,
      list: mcpList,
      oauth,
      onMachine: config.machineAgentFd !== undefined,
      proposals: servers,
      discover: (cwd) => tools.mcp.discoverKept(cwd),
      addServers: () => preferences.value("agents.addServers") === true,
      removals,
      ask: (conversation, want, same) => late.agentAsks!.ask(conversation, want, same),
      tell: async (conversation, key, text) => {
        const agents = late.conversations?.agents
        if (!agents) throw new Error("This host's agents aren't open.")
        await agents.noteFromMako(conversation, automationUuid(key), text)
      },
      guard: (conversation, change) => proseGuard.check(conversation, change),
    })
    late.mcpTool = mcpTool
    servers.approved = (proposal, server) => {
      const cwd = proposal.cwd ?? live.session(proposal.by.conversation)?.cwd
      return cwd ? mcpTool.askValues(proposal.by.conversation, cwd, server) : Promise.resolve([])
    }
  }
  const ruleProposals = new RuleProposals({
    read: (layer, folder) => {
      const layers = late.conversations?.apexes?.personLayers(folder)
      return layer === "you" ? layers?.you ?? "" : layer === "you-folder" ? layers?.youFolder ?? "" : layers?.folder ?? ""
    },
    write: (layer, text, folder) => late.conversations?.apexes?.saveRule(layer, text, folder ? { folder } : {}) ?? { refused: "unavailable", why: "This host's Apexes aren't open." },
    editRules: () => preferences.value("agents.editRules") === true,
    titleOf: (id) => live.listedOne(id)?.threadTitle,
    harnessOf: (id) => live.session(id)?.harness,
    secret: (text) => CREDENTIAL_TEXT.test(text),
    store: new ProposalFile(join(environment.dataRoot, "proposals", "rule.json"), RuleProposalSchema),
    proposals: proposalDeps,
  })
  late.ruleProposals = ruleProposals
  proposalCards.add("rule", { ready: () => ruleProposals.ready(), view: (proposal) => ruleProposals.view(proposal) })
  const memoryMerges = new MemoryMerges({
    kept: () => late.conversations?.apexes?.keptMemories() ?? [],
    save: (input) => late.conversations?.apexes?.saveMemory(input) ?? { refused: "unavailable", why: "This host's Apexes aren't open." },
    titleOf: (id) => live.listedOne(id)?.threadTitle,
    harnessOf: (id) => live.session(id)?.harness,
    proposals: proposalDeps,
  }, join(environment.dataRoot, "proposals", "memory.json"))
  late.memoryMerges = memoryMerges
  proposalCards.add("memory", {
    ready: async () => (await memoryMerges.load()).ready(),
    view: async (proposal) => (await memoryMerges.load()).view(proposal),
    pending: () => memoryMerges.pending(),
  })
  const hookTool = new HookTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    cwdOf: (id) => live.session(id)?.cwd,
    harnessOf: (id) => live.session(id)?.harness,
    titleOf: (id) => live.listedOne(id)?.threadTitle,
    label: (harness) => harnesses.tools.label(harness),
    authoring: tools.authoring,
    editHooks: () => preferences.value("agents.editHooks") === true,
    guard: (conversation, change) => proseGuard.check(conversation, change),
    removals,
    store: new ProposalFile(join(environment.dataRoot, "proposals", "hook.json"), HookProposalSchema),
    proposals: proposalDeps,
  })
  late.hookTool = hookTool
  proposalCards.add("hook", { ready: () => hookTool.ready(), view: (proposal) => hookTool.view(proposal) })
  late.proposalCards = proposalCards
  shell.jobs.every("expire agents' config proposals", 60_000, async () => proposalCards.expire(Date.now()))
  late.automationTool = new AutomationTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    tier: (id) => sessionAccessTier(live.session(id)),
    folderOf: (id) => live.session(id)?.cwd,
    titleOf: (id) => live.listedOne(id)?.threadTitle,
    harnessOf: (id) => live.session(id)?.harness,
    frontFolder: () => workspaceClients.everyTab()[0]?.workspace,
    automations: () => late.automations,
    gate: late.agentAsks,
    apexOf: (id) => {
      const thread = threads.store?.journalPlacement(id)?.thread
      return thread ? late.conversations?.apexes?.entries().find((apex) => apex.thread === thread) : undefined
    },
    guard: proseGuard,
  })
  // A proposal the person declines from its card is recorded as declined, and its agent hears so.
  late.agentAsks.declined = async (id, want, ask) => {
    if (want.kind === "command") await late.conversations?.agents?.waitDeclined(id, ask, want.commands.map(({ command }) => command))
    if (want.kind === "variables") await (want.server ? late.mcpTool?.declined(id, want, ask) : variableAsks?.declined(id, want, ask))
    if (want.kind !== "proposal") return
    if (want.of === "automation") await late.automations?.decide(want.proposal, false, "ask")
    else await proposalCards.decide(want.of, want.proposal, false, "ask")
  }
  late.agentAsks.runs = {
    command: async (id, want, ask) => {
      const agents = late.conversations?.agents
      if (!agents) throw new Error("This host's agents aren't open.")
      await agents.waitAllowed(id, ask, want.wait)
    },
    automation: (id, want, ask) => late.automationTool?.allowed(id, want, ask),
    harness: async (_id, want) => late.harnessTool?.allowed(want.action, want.harness),
    setting: async (_id, want) => void (await late.settingsTool?.run(want.setting)),
    move: (id, want) => late.threadMoves?.allowed(id, want),
    back: (id) => late.threadMoves?.allowedBack(id),
    rename: async (id, want) => void (await late.threadActs?.run(id, want)),
    archive: async (id, want) => void (await late.threadActs?.run(id, want)),
    restore: async (id, want) => void (await late.threadActs?.run(id, want)),
    file: async (id, want) => void (await late.threadActs?.run(id, want)),
    unfile: async (id, want) => void (await late.threadActs?.run(id, want)),
    variables: async (id, want, ask) => {
      // A server's values, kept for it alone: the card wrote them through `mako:mcp-secret-provide`.
      if (want.server) {
        if (!late.mcpTool) throw new Error("This host keeps no MCP servers of its own.")
        return late.mcpTool.provided(id, want, ask)
      }
      if (!variableAsks) throw new Error("This Mako keeps no project variables.")
      await variableAsks.provided(id, want, ask)
    },
  }
  return { automationsFolder, automationStore, variableAsks }
}
