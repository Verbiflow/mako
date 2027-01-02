import { AutomationOutputs } from "./media/index.js"
import { ApiRunStarts, declareApiRunMethods, turnKey } from "./conversations/index.js"
import { apiRunUnreachable } from "@mako/protocol/device-runs"
import { cloneableRemote } from "./contracts/place-checkout.js"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { sessionAccessTier } from "./contracts/access.js"
import type { LiveStartOptions } from "./contracts/live-conversations.js"
import { FinTargetSchema } from "./contracts/fin-tuning.js"
import { machinePullsPath, type CloudRun, type CloudRunStart, type CloudRunStarted } from "@mako/protocol/automations-cloud"
import { harnessOrder } from "./contracts/harness-defaults.js"
import { githubRepositoryUrl } from "./contracts/cloud-threads.js"
import { mkdir, stat } from "node:fs/promises"
import { join } from "node:path"
import { ThreadIdSchema } from "./contracts/thread-identity.js"
import { hostLog, hostWarn } from "./base/host-log.js"
import type { PullRequest } from "./contracts/git-workspace-search.js"
import { WorkspaceClients, Automations, AutomationStore, AutomationCloud, automationStopTarget, planAutomationStart, reserveStanding, type AutomationStartPorts, AutomationNotStartedError, type AutomationLaunch, type AutomationsDeps, type AutomationThreadReading, UserAutomations, SHIPPED_GATES, FIX_CHECKS, PullChecks, PULL_CHECKS_EVERY_MS, threadNow, reportOf, pullRepository, readLooseEndsGate, readFriction, readMemoryTidy, automationUsageOf, tidyReviewer, sessionRetentionDays } from "./workspaces/index.js"
import { chatsRoot } from "./base/chats.js"
import { isUserAutomations, USER_AUTOMATIONS } from "./contracts/automations.js"
import { threadToken } from "@mako/sessions/thread-references"
import { type MachineGatewayLink, describeThisDevice } from "./usage/index.js"
import { PreferenceStore, FinDefaultsStore, harnessCloud, harnessLabel } from "./harnesses/index.js"
import { onWindows } from "./base/platform.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { CloudConversations, namedUuid, type Conversations, placeLink } from "./conversations/index.js"
import { hostCommand } from "./base/host-command.js"
import { readPull, RequiredChecks } from "./git/index.js"
import { terminalShell } from "./base/login-shell.js"
import { SavedOrderSchema, type CoreShell, type LateParts } from "./core-parts.js"
import type { Git } from "@mako/git"
import type { Harnesses, ProviderHost } from "./harnesses/index.js"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { HostTelemetry } from "./usage/index.js"
import { tidyDecisions, type Threads } from "./threads/index.js"
import type { Workspaces } from "./workspaces/index.js"

/** How often automations look at what's due; a slot that comes between two looks is aimed at besides (`soon`). */
const AUTOMATIONS_TICK_MS = 30_000
const AUTOMATIONS_JOB = "automations due"
/** What a failed command leaves on its error: its exit code, or that it was stopped for time. */
const CommandExitSchema = z.lazy(() => z.object({ code: z.number().int(), stdout: z.string().default(""), stderr: z.string().default("") }).loose())
const CommandKilledSchema = z.lazy(() => z.object({ killed: z.literal(true) }).loose())

/** What automations, their cloud runs and pull requests' checks read of the core. */
interface AutomationsParts {
  native: Conversations["native"]
  runs: Conversations["runs"]
  config: HostConfig
  fixtureDesk: boolean
  automationsFolder: string
  automationStore: AutomationStore
  live: Conversations["live"]
  methods: HostMethods
  late: LateParts
  environment: HostEnvironment
  shell: CoreShell
  emit: (event: HostEvent, client?: string) => void
  workspaceClients: WorkspaceClients
  workspaces: Workspaces
  rulesRoot: () => string
  threads: Threads
  cloudConversations: CloudConversations | undefined
  providerHost: ProviderHost
  preferences: PreferenceStore
  harnesses: Harnesses
  finDefaults: FinDefaultsStore
  apiRunOfConversation: (conversationId: string) => { key: string; name: string; places: string[]; handed?: string | undefined; } | undefined
  telemetry: HostTelemetry
  git: Git
  machineLink: () => MachineGatewayLink | null
  accountProject: (folder: string) => Promise<string | undefined>
}

/**
 * Automations (`workspaces/automations.ts`): every open project's and the person's own, the Threads their runs start
 * here or in the cloud, the public API's run starts, the checks of the pull requests agents open, and the link that
 * registers them with the person's account.
 */
export function openAutomations({ native, runs, config, fixtureDesk, automationsFolder, automationStore, live, methods, late, environment, shell, emit, workspaceClients, workspaces, rulesRoot, threads, cloudConversations, providerHost, preferences, harnesses, finDefaults, apiRunOfConversation, telemetry, git, machineLink, accountProject }: AutomationsParts) {
  // Automations (`workspaces/automations.ts`): every open project's, and every one with an automation on, on one job.
  const pullRequiredChecks = new RequiredChecks()
  // Linked to the person's Mako account (`AutomationCloud`): only a person's own Mac registers, never a cloud machine's
  // host or the fixture desk, and only while the account's link is heard, so a Mac signed out or offline asks nothing.
  let automationCloud: AutomationCloud | undefined
  let automationThreads: { close(): void } | undefined
  // The person's own automations, the shipped defaults among them: only on their own device, never a cloud machine's host
  // or the fixture desk. Their runs and gates work in a Chats folder of their own.
  const userAutomations = config.machineAgentFd === undefined && !fixtureDesk ? new UserAutomations(automationsFolder, { timezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }) : undefined
  const automationFolder = (project: string) => (isUserAutomations(project) ? join(chatsRoot(), "Automations") : project)
  const tidyIdle = () => !live.hasActiveWork() && !runs.lifecycleWork().length && !native.lifecycleWork().length
  const tidySources = { threads, live, native, emit, automationStore }
  if (userAutomations) automationStore.notebooks.source = {
    account: () => late.cloud?.automations?.notebook?.(),
    portable: async project => isUserAutomations(project) ? USER_AUTOMATIONS : accountProject(project),
  }
  const workspaceAutomations = new Automations({
    outputs: new AutomationOutputs({
      folder: join(automationsFolder, "pending-outputs"),
      cloud: () => late.cloud,
      project: async project => isUserAutomations(project) ? USER_AUTOMATIONS : accountProject(project),
      data: conversation => {
        const thread = threads.store?.journalPlacement(conversation)?.thread
        return workspaces.environments?.launchedWith(conversation)?.threadDataDir ?? (thread && workspaces.threadData?.path(thread))
      },
    }),
    store: automationStore,
    machineHost: config.machineAgentFd !== undefined,
    ...(userAutomations && { user: userAutomations }),
    ...(userAutomations && { tidyIdle, tidyFinishedWork: tidyReviewer({
      decisions: tidyDecisions(tidySources),
      storage: workspaces.tidyStorage,
      file: join(automationsFolder, "tidy-finished-work.json"),
      days: sessionRetentionDays(workspaces.retention),
      excluded: id => !!automationStore.runByConversation(id) || !!apiRunOfConversation(id),
      idle: tidyIdle,
      read: async id => {
        if (live.blocksArchive(id) || live.pendingAsk(id)) return undefined
        if (!await live.readIn([id], "review a quiet Thread")) return undefined
        return live.blocksArchive(id) || live.pendingAsk(id) ? undefined : live.held(id)
      },
      reply: (id, request) => live.turnReply(id, request)?.text,
      model: async onUsage => {
        const choice = await late.utility?.resolve("commit", undefined, onUsage)
        return choice?.kind === "ready" ? choice.model : undefined
      },
    }) }),
    usageOf: (conversation, request) => automationUsageOf(live.held(conversation)?.requests ?? [], request),
    archive: async (conversation) => {
      await methods.invoke("mako:thread-archive", [{ id: randomUUID(), target: { kind: "live", id: conversation }, archived: true }])
    },
    fold: async (conversation, since, request) => live.foldQuiet(conversation, since, request),
    claims: () => automationCloud?.claims,
    // The name `device:<name>` matches: the one this device has in the account, else this Mac's own.
    deviceName: async () => (await late.cloud?.deviceName?.().catch(() => undefined)) ?? (await describeThisDevice(environment.version)).name,
    changed: (project) => void automationCloud?.sync(project),
    hooks: () => automationCloud,
    switches: () => automationCloud,
    forward: () => automationCloud?.forward,
    cloudStart: (launch) => startCloudRun(launch),
    // A cloud machine's host: what its agents propose is applied on the person's Mac, which reads it from here.
    relaysProposals: config.machineAgentFd !== undefined,
    scheduler: {
      start: (due) => shell.jobs.every(AUTOMATIONS_JOB, AUTOMATIONS_TICK_MS, () => due(Date.now()), { firstAfterMs: 10_000 }),
      soon: (afterMs) => shell.jobs.soon(AUTOMATIONS_JOB, afterMs),
    },
    emit,
    openProjects: () => [...new Set(workspaceClients.everyTab().map((tab) => tab.workspace))],
    legacyLaunches: join(environment.dataRoot, "automation-launches"),
    startThread: (launch) => startAutomationThread(launch),
    externalTurn: (owner, key) => late.conversations?.automationRoutes?.externalTurn(owner, key),
    activeRequest: (conversation, session) => config.machineAgentFd === undefined && threads.store?.journalPlacement(conversation)?.session === session ? live.activeRequest(conversation) : null,
    threadOf: (conversation, request, exact) => automationThreadOf(conversation, request, exact),
    stopThread: async (conversation, request, follow) => {
      const held = live.held(conversation)
      if (!held) return false
      const id = follow ? automationStopTarget(held.requests, request, held.goal?.status === "active") : request
      if (id === undefined) return false
      const target = held.requests.find(each => each.id === id)
      if (target?.status === "queued" || target?.status === "held") {
        live.editQueued(conversation, { requestId: target.id, expectedText: target.text, change: { kind: "remove" } })
        return true
      }
      return live.cancelCurrent(conversation, id)
    },
    runGate: async (project, command, timeoutMs) => {
      // A shipped default's gate is a read this host answers itself, the same read `mako diagnostics` makes, so it
      // never depends on the command being on the login shell's PATH.
      if (isUserAutomations(project) && SHIPPED_GATES.some((gate) => gate === command.trim())) {
        try {
          const now = Date.now()
          // Each Thread a gate names carries its ref, the way thread_history reads one, so the run is granted exactly those.
          const summaries = live.summaries()
          const refOf = (conversation: string) => {
            const session = summaries.find((summary) => summary.session.id === conversation)?.session
            return session?.nativeId ? threadToken(session.harness, session.nativeId).slice(1) : undefined
          }
          const reviewed = (id: string) => new Set(automationStore.runs(project, id).flatMap(run =>
            run.status === "completed" && run.gate?.key ? [run.gate.key] : []))
          if (command.includes("loose-ends")) {
            // GitHub is read for what waits on the Threads' own pull requests, within its day's budget and conditionally.
            const ownPulls = workspaces.worktrees ? new Set(workspaces.worktrees.pullsHeld().map((each) => each.worktree)) : undefined
            const { reading, printed } = await readLooseEndsGate({ covered: reviewed("loose-ends"), memory: await workspaceAutomations.looseEndsMemory(), userRoot: environment.userRoot, dataRoot: environment.dataRoot, now, ...(ownPulls && { ownPulls }) }, refOf)
            // What it asked GitHub, as counts only: a budget can be read from the log.
            if (reading.github) hostLog("automations", "loose ends read GitHub", reading.github)
            if (reading.unread.length) printed.unread = [`${reading.unread.length} checks were incomplete.`]
            const skipReason = reading.unread.length ? `No new loose ends found. ${reading.unread.length} checks were incomplete.`
              : reading.remembered ? `No new loose ends. Already covered ${reading.remembered}.` : "No new loose ends found on this device."
            return { exit: reading.items.length ? 0 : 1, stdout: JSON.stringify(printed), stderr: "", skipReason }
          }
          if (command.includes("memories")) {
            const root = rulesRoot()
            const reading = await readMemoryTidy(root, reviewed("memory-tidy"))
            if (root !== rulesRoot()) return { exit: 1, stdout: "", stderr: "", skipReason: "The memory location changed during the check." }
            return { exit: reading.groups.length ? 0 : 1, stdout: JSON.stringify(reading), stderr: "", skipReason: reading.kept ? `Checked ${reading.kept} lessons. No new groups to compare.` : "No active lessons on this device." }
          }
          const reading = await readFriction(environment.dataRoot, now - 7 * 24 * 3_600_000, now)
          for (const thread of reading.threads) {
            const ref = refOf(thread.conversation)
            if (ref) thread.ref = ref
          }
          return { exit: reading.enough ? 0 : 1, stdout: JSON.stringify(reading), stderr: "" }
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) }
        }
      }
      if (isUserAutomations(project)) {
        project = automationFolder(project)
        await mkdir(project, { recursive: true })
      }
      try {
        // The person's terminal shell (their login shell; on Windows pwsh, Windows PowerShell or cmd.exe), its command run as written.
        const shell = terminalShell()
        const cmd = onWindows() && /cmd\.exe$/i.test(shell.file)
        const words = !onWindows() ? ["-lc", command] : cmd ? ["/d", "/s", "/c", `"${command}"`] : ["-NoLogo", "-NoProfile", "-Command", command]
        const { stdout, stderr } = await hostCommand(shell.file, words, { cwd: project, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsVerbatimArguments: cmd })
        return { exit: 0, stdout, stderr }
      } catch (error) {
        const exited = CommandExitSchema.safeParse(error).data
        if (exited) return { exit: exited.code, stdout: exited.stdout, stderr: exited.stderr }
        return { error: CommandKilledSchema.safeParse(error).success ? `it ran past ${Math.round(timeoutMs / 1000)} seconds` : error instanceof Error ? error.message : String(error) }
      }
    },
    head: async (project) => {
      const read = await hostCommand("git", ["log", "-1", "--format=%H%x00%s"], { cwd: project, timeout: 10_000 }).catch(() => undefined)
      const [head, subject] = read?.stdout.trim().split("\0") ?? []
      if (!head) return undefined
      const branch = await hostCommand("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: project, timeout: 10_000 }).then((each) => each.stdout.trim(), () => undefined)
      return { head, ...(branch && { branch }), ...(subject && { subject }) }
    },
    runWhen: { judge: (input) => late.runWhen ? late.runWhen.judge(input) : Promise.resolve({ unavailable: "This host has no utility model." }) },
    tell: async (conversation, request, text) => {
      const agents = late.conversations?.agents
      if (!agents) throw new Error("This host's agents aren't open.")
      await agents.noteFromMako(conversation, request, text)
    },
    asks: {
      raise: (conversation, want) => {
        const gate = late.agentAsks
        if (!gate) throw new Error("This host can't ask the person yet.")
        return gate.ask(conversation, want, (open) => open.kind === "proposal" && want.kind === "proposal" && open.proposal === want.proposal).id
      },
      settle: (conversation, ask) => void live.asks.settle(conversation, ask),
    },
    draftSource: (conversationId) => {
      const session = live.session(conversationId)
      const first = live.held(conversationId)?.requests.find((request) => !request.actor || request.actor.kind === "person")
      if (!session?.cwd || !first?.text.trim()) return undefined
      const tier = sessionAccessTier(session)
      const model = session.settings?.model
      return {
        cwd: session.cwd,
        prompt: first.text,
        ...(session.harness && { harness: session.harness }),
        ...(model && { model }),
        ...(tier && tier !== "deny" && { access: tier }),
        ...(live.listedOne(conversationId)?.threadTitle && { title: live.listedOne(conversationId)!.threadTitle! }),
      }
    },
  })
  const standingJournal = (id: string, automation: string) => {
    const placed = threads.store?.journalPlacement(id)
    const session = live.session(id)
    if (!placed && !session && !cloudConversations?.has(id)) return undefined
    const execution = placed && threads.store?.execution(placed.session)
    if (!placed || !session || execution?.state !== "here") return "unavailable" as const
    return {
      ...placed, generation: execution.generation, harness: session.harness, mode: session.currentMode, model: session.settings?.model,
      received(request: string, occurrence: string) {
        const snapshot = live.held(id) ?? live.snapshot(id)
        return !!snapshot && (snapshot.requests.some(each => each.id === request) ||
          !!snapshot.goal?.objective.includes(` (${automation}), run ${occurrence}, on `))
      },
    }
  }
  /** How a run's Thread stands: here from its requests, in the cloud from its listing's attention. */
  const automationThreadOf = (conversation: string, request: string, exact = false): AutomationThreadReading => {
    const standing = automationStore.standingRun(conversation, request)
    if (standing) {
      const journal = standingJournal(conversation, standing.run.automation)
      const witness = standing.witness
      if (!journal || journal === "unavailable" || !witness || (witness.thread && witness.thread !== journal.thread) ||
          (witness.session ? witness.session !== journal.session : journal.generation !== 1) ||
          !journal.received(request, standing.run.occurrence)) return { state: "unknown" }
    }
    const held = live.held(conversation)
    if (!held) {
      if (exact || standing) return { state: "unknown" }
      const listed = cloudConversations?.summaries().find((summary) => summary.session.id === conversation)
      if (!listed) return { state: "unknown" }
      if (listed.session.status === "running" || listed.session.status === "starting") return { state: "working" }
      if (listed.attention?.kind === "failed") return { state: "ended", status: "failed", summary: "Its Thread failed in the cloud." }
      if (listed.attention?.kind === "finished") return { state: "ended", status: "done", summary: "Its Thread finished in the cloud; its last reply is there." }
      return { state: "working" }
    }
    // A proposal it filed waits on the person alone and doesn't hold its agent (`AgentAskWant`'s proposal): its run ends
    // with its turn, and the proposal waits in the Inbox. A run that filed one was otherwise held until its timeout.
    const asked = live.pendingAsk(conversation)
    const permission = held.permissions.find(each => !each.gone)
    if (permission) return { state: "working", awaiting: permission.implementsPlan ? "plan approval" : permission.questions?.length ? "an answer" : "approval" }
    if (asked && !asked.review) return { state: "working", awaiting: "an answer" }
    if (live.atWork(conversation)) return { state: "working" }
    const requests = held.requests
    const at = requests.findIndex((each) => each.id === request)
    // Older goals and goals set directly on the harness may have no message with the reserved id.
    if (exact && at < 0) return { state: "unknown" }
    const own = at >= 0 ? requests[at] : requests.at(-1)
    if (!own) return { state: "working" }
    const later = requests.slice((at >= 0 ? at : requests.length - 1) + 1)
    if (!exact && later.some((each) => each.status === "queued" || each.status === "dispatching" || each.status === "held")) return { state: "working" }
    const last = exact ? own : later.at(-1) ?? own
    if (exact && last.status === "uncertain") return { state: "unknown" }
    const answer = live.turnReply(conversation, last.id)
    const reply = answer?.text.trim() || (last.status === "completed" && answer?.proposedPlan?.trim()) || ""
    switch (last.status) {
      case "completed": {
        // A turn that ended on its Fins or a wait paused the run: the turn they wake carries it on, and ends it.
        const on = late.conversations?.agents?.waitingOn(conversation)
        if (on) return { state: "waiting", on }
        if (!exact && own.goal?.step === "set" && held.goal && !later.some(each => each.goal?.step === "set")) {
          const goal = held.goal
          if (goal.status === "active") return { state: "working" }
          if (goal.status !== "complete") return { state: "ended", status: "blocked", summary: goal.note || `The goal stopped before completion (${goal.status}).` }
        }
        return { state: "ended", status: /\?\s*$/.test(reply) ? "needs-input" : "done", summary: reply || "Its Thread finished without a reply." }
      }
      case "failed":
      case "canceled":
      case "interrupted":
      case "uncertain":
        return { state: "ended", status: "failed", ...(last.status === "canceled" && { cancelled: true }), summary: last.error ?? (reply || `Its turn ended ${last.status}.`) }
      default:
        return { state: "working" }
    }
  }
  /** What the start of an automation's run reads of this host (`planAutomationStart`). */
  const automationStartPorts: AutomationStartPorts = {
    harnesses: () => {
      const drivers = new Set(providerHost.liveDrivers.list().map((driver) => driver.provider))
      return harnessOrder(SavedOrderSchema.parse(preferences.value("harnessOrder")), providerHost.profiles.list().map((loader) => loader.provider)).filter((each) => drivers.has(each))
    },
    modes: (harness) => providerHost.liveDrivers.get(harness)?.modes,
    profile: (harness, cwd) => harnesses.profiles.forSend(harness, cwd),
    reading: () => finDefaults.reading(),
    label: (harness) => harnessLabel(providerHost, harness),
  }
  /** A run's Thread, started as `agents_start` starts a Fin's, but at the top: no Apex, the person's own. */
  const startAutomationThread = async (launch: AutomationLaunch): ReturnType<AutomationsDeps["startThread"]> => {
    if (fixtureDesk) throw new AutomationNotStartedError("The fixture desk runs no automations.")
    const { definition } = launch
    // The person's own automations work in their Chats folder: made the first time one runs. A run for a pull request
    // works in its checkout: its worktree as it is, or a new one on its branch.
    const checkout = launch.run.checkout
    const project = checkout?.folder ?? automationFolder(launch.project)
    if (!checkout && project !== launch.project) await mkdir(project, { recursive: true })
    const { start } = definition
    // Run by a public API run's agent: a Thread of its own, here, bound to the run's key before its harness runs, and only
    // where the key allows. A standing Thread or an Apex it's routed to is the person's own, which no key binds.
    const cause = launch.run.cause
    const bound = cause.kind === "agent" ? apiRunOfConversation(cause.conversation) : undefined
    if (bound) {
      if (launch.standing) throw new AutomationNotStartedError(`It runs in its standing Thread, which is the person's own; an API run (key "${bound.name}") runs only automations that start a Thread of their own.`)
      if (start.place === "cloud") throw new AutomationNotStartedError(`Its place is the cloud, where an automation's Thread can't keep an API run's limits yet (key "${bound.name}"). Run it from the person's Mako, or set its place to here.`)
      const listed = await late.cloud?.devices?.().catch(() => undefined)
      const own = listed?.devices.find((each) => each.id === listed.current)
      const why = config.machineAgentFd === undefined ? apiRunUnreachable(bound, { kind: "device", id: own?.id ?? "", name: own?.name ?? "this device", ...(own?.apiRuns !== undefined && { apiRuns: own.apiRuns }) }) : apiRunUnreachable(bound, { kind: "cloud" })
      if (why) throw new AutomationNotStartedError(why)
    }
    // Its `to` first: an Apex here that takes it, by its definition or the router's word, or a Thread of its own.
    const routed = bound ? undefined : await late.conversations?.automationRoutes?.route(launch)
    if (routed?.kind === "apex") return routed
    if (launch.run.external) throw new AutomationNotStartedError("The approved Apex could not take this request here.")
    const to = routed?.to
    const planned = await planAutomationStart(automationStartPorts, {
      cwd: project,
      start,
      title: `${definition.name} · ${launch.run.occurrence}`,
      conversationId: launch.conversationId,
      requestId: launch.requestId,
      text: launch.text,
      ...(definition.limits.tokenBudget && { tokenBudget: definition.limits.tokenBudget }),
      ...(launch.grants?.length && { grants: launch.grants }),
    })
    const target = launch.standing ? await reserveStanding(automationStore, launch.run, planned, id => standingJournal(id, definition.id)) : undefined
    target?.check()
    const conversationId = target?.conversationId ?? launch.conversationId
    if (target?.submit) {
      // A standing Thread keeps its history, but the budget belongs to this run alone.
      if (planned.options.goal) {
        const held = live.held(conversationId) ?? live.snapshot(conversationId)
        const ask = live.pendingAsk(conversationId)
        if (!held || live.atWork(conversationId) || held.goal?.status === "active" || held.goal?.pending || held.permissions.some(each => !each.gone) || (ask && !ask.review))
          throw new AutomationNotStartedError("The standing Thread still has work or a decision pending.")
        await live.goal(conversationId, { kind: "set", ...planned.options.goal }, planned.options.tuning, undefined, { requestId: launch.requestId, grants: launch.grants })
      } else live.submit(conversationId, launch.requestId, launch.text, [], undefined, undefined, undefined, undefined, launch.grants?.length ? { grants: launch.grants } : {})
      return { conversation: conversationId, ...(to && { to }) }
    }
    const workspace = checkout ? (checkout.worktree ? { branch: checkout.branch } : undefined) : start.workspace
    const branch = launch.branch
    const options: LiveStartOptions = {
      ...planned.options,
      conversationId,
      ...(workspace && {
        worktree: true,
        // A pull request's head branch, fetched and tracking the remote's when only the remote has it.
        ...(checkout?.worktree && checkout.pull ? { worktreeStart: { kind: "pull" as const, number: checkout.pull, branch: checkout.branch, cross: false } } : branch ? { worktreeStart: { kind: "branch" as const, branch } } : workspace.base ? { worktreeStart: { kind: "from" as const, ref: workspace.base } } : {}),
      }),
      ...(start.place === "cloud" && { cloud: {} }),
      ...(bound && { apiRun: bound }),
    }
    telemetry.feature("automation.ran", planned.harness)
    await methods.invoke("mako:live-start", [planned.harness, project, options])
    target?.started()
    return { ...(target && { conversation: conversationId }), ...(start.place === "cloud" && { place: "cloud" }), ...(to && { to }) }
  }
  /** A cloud run's start on this machine's host (`mako:automations-cloud-start`): the same mapping as a run on the person's Mac. */
  const startCloudRun = async (asked: CloudRunStart): Promise<CloudRunStarted> => {
    if (fixtureDesk) throw new AutomationNotStartedError("The fixture desk runs no automations.")
    const planned = await planAutomationStart({ ...automationStartPorts, cloud: (harness) => harnessCloud(providerHost, harness) }, {
      cwd: asked.cwd,
      start: { access: asked.access, ...(asked.harness && { harness: asked.harness }), ...(asked.model && { model: asked.model }), ...(asked.reasoning && { reasoning: asked.reasoning }), ...(asked.rule !== undefined && { rule: asked.rule }) },
      ...(asked.ruled && { ruled: FinTargetSchema.parse(asked.ruled) }),
      title: asked.title,
      conversationId: asked.conversationId,
      requestId: asked.requestId,
      text: asked.text,
      ...(asked.tokenBudget && { tokenBudget: asked.tokenBudget }),
    })
    telemetry.feature("automation.ran", planned.harness)
    await methods.invoke("mako:live-start", [planned.harness, asked.cwd, planned.options])
    return { harness: planned.harness, modeId: planned.options.modeId ?? "", access: planned.access }
  }
  // A public API run on this device (`mako:api-run-start`), asked by the account as its key: this device's own record
  // must say it accepts API runs; then the same plan as an automation's run here, in a worktree of its checkout.
  declareApiRunMethods(methods, new ApiRunStarts({
    self: async () => {
      if (fixtureDesk || config.machineAgentFd !== undefined) return undefined
      const listed = await late.cloud?.devices?.()
      const own = listed?.devices.find((device) => device.id === listed.current)
      return own && { name: own.name, apiRuns: own.apiRuns === true }
    },
    checkout: async (remote) => {
      if (!cloneableRemote(remote)) return { refused: "That project's remote is a folder on another computer, so it can't be cloned here." }
      const checkouts = late.conversations?.checkouts
      if (!checkouts) throw new Error("This device's conversations aren't open yet; the account asks again.")
      return checkouts.find(remote)
    },
    plan: (input) => planAutomationStart(automationStartPorts, input),
    start: async (harness, folder, options) => {
      await methods.invoke("mako:live-start", [harness, folder, options])
    },
    running: (conversationId) => {
      const session = late.conversations?.live.session(conversationId)
      const access = sessionAccessTier(session)
      return session ? { harness: session.harness, modeId: session.currentMode ?? session.launchMode ?? "", ...(access && { access }), folder: session.cwd } : undefined
    },
    thread: (conversationId) => threads.store?.journalPlacement(conversationId)?.thread,
    bind: (thread, bound) => {
      if (!threads.store) throw new Error("This device's Thread store didn't open, so an API run's key can't be kept on its Thread.")
      threads.store.keepApiRun(thread, bound)
    },
    bindTurn: (request, bound) => {
      if (!threads.store) throw new Error("This device's Thread store didn't open, so a key's turn can't be held to it.")
      threads.store.keepApiRun(turnKey(request), bound)
    },
    prompt: async (conversationId, requestId, text) => {
      await methods.invoke("mako:live-prompt", [conversationId, requestId, text])
    },
    asked: (conversationId, requestId) => late.conversations?.live.held(conversationId)?.requests.some((request) => request.id === requestId) === true,
    ...(late.runLogs && { logs: late.runLogs }),
  }))
  late.automations = workspaceAutomations
  // Fix failing checks: the person's own device watches the pull requests their Threads opened: its own Threads', from
  // what the worktree summaries already read of GitHub, and, linked to their account, every other one the account's set
  // names. It tells the Thread that opened one when its checks fail, or runs it when that Thread is gone, each failed
  // head claimed in the account first (`PullChecks`). Never a cloud machine's host or the fixture desk.
  const threadWorktrees = workspaces.worktrees
  const newestConversation = (thread: string) => {
    const id = ThreadIdSchema.safeParse(thread)
    const record = id.success ? threads.store?.thread(id.data) : undefined
    return record?.sessions.flatMap((session) => threads.store?.conversationsOf(session).slice(-1) ?? []).at(-1)
  }
  // A pull request a Thread here opened or pushed to, as the account's set hears of it: its head is what was pushed.
  const reportOpenedPull = async (conversationId: string, pull: PullRequest, root: string): Promise<void> => {
    const repository = pullRepository(pull.url)
    if (!repository || pull.state !== "open") return
    const head = (await git.output(root, ["rev-parse", "HEAD"]).catch(() => "")).trim()
    const thread = threads.store?.journalPlacement(conversationId)?.thread
    const report = reportOf(repository, { number: pull.number, title: pull.title, url: pull.url, branch: pull.head, state: pull.draft ? "draft" : "open", head, checks: null }, thread, conversationId)
    if (!report) return
    const linked = machineLink()
    if (config.machineAgentFd === undefined || !linked) {
      pullChecks?.opened(report)
      return
    }
    const response = await fetch(new URL(machinePullsPath(linked.machine), linked.gatewayUrl), {
      method: "PUT",
      headers: { authorization: `Bearer ${linked.credential}`, "content-type": "application/json" },
      body: JSON.stringify({ pulls: [report] }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    })
    // An account from before the set (404) keeps none: the person's devices watch only their own.
    if (!response.ok && response.status !== 404) throw new Error(`The account answered ${response.status}`)
    hostLog("automations", "reported an opened pull request to the account", { pull: `${repository}#${pull.number}`, status: response.status })
  }
  // A checkout of a pull request's repository a new worktree can be made from: one this device has, else a clone.
  const pullCheckout = async (repository: string): Promise<string | undefined> => {
    const checkouts = late.conversations?.checkouts
    if (!checkouts) return undefined
    const found = await checkouts.find(`https://github.com/${repository}.git`)
    if ("refused" in found) hostWarn("automations", "a pull request's repository couldn't be checked out here", { repository, why: found.refused })
    return "folder" in found ? found.folder : undefined
  }
  const pullChecks = userAutomations && threadWorktrees ? new PullChecks({
    pulls: () => threadWorktrees.pullsHeld(),
    refresh: () => void threadWorktrees.summaries().catch(() => undefined),
    read: (target) => readPull({ ...(target.repository && { repository: target.repository }), number: target.number, cwd: target.cwd }, undefined, pullRequiredChecks),
    automation: () => workspaceAutomations.pullChecks(),
    conversation: newestConversation,
    thread: (thread, reported) => threadNow(thread, reported, {
      known: (each) => {
        const id = ThreadIdSchema.safeParse(each)
        return id.success && threads.store?.thread(id.data) !== undefined
      },
      held: newestConversation,
      archivedHere: (conversation) => late.archivedHere?.(conversation) ?? false,
      archivedInCloud: (each) => cloudConversations?.archiveOf(each) !== undefined,
      // Another place's: the account's list says whether its turn runs.
      elsewhere: (conversation) => {
        if (!cloudConversations?.has(conversation) || live.session(conversation)) return undefined
        const status = cloudConversations.summaries().find((summary) => summary.session.id === conversation)?.session.status
        return status === "running" || status === "starting" ? "working" : "idle"
      },
      here: (conversation) => (live.session(conversation) ? (live.atWork(conversation) ? "working" : "idle") : undefined),
    }),
    tell: async (conversation, request, text) => {
      // A Thread that runs elsewhere takes it as Mako's line there, as a move carries a wait's note.
      if (cloudConversations?.has(conversation) && !live.session(conversation)) {
        const routed = await cloudConversations.route("mako:live-prompt", [conversation, request, text, [], undefined, { actor: { kind: "service", name: "turn-wait" } }])
        if (!routed.handled) throw new Error("The Thread's place couldn't take the message.")
        return
      }
      const agents = late.conversations?.agents
      if (!agents) throw new Error("This host's agents aren't open.")
      await agents.noteFromMako(conversation, request, text)
    },
    run: (definition, failure) => workspaceAutomations.pullChecksFailed(definition, failure),
    exists: (folder) => stat(folder).then(() => true, () => false),
    checkout: (repository) => pullCheckout(repository),
    // Linked, and Fix failing checks registered with the account: the account's set and its claims. Otherwise this
    // device's own Threads' pull requests alone, as before the account held them.
    account: () => {
      const api = late.cloud?.accountHeard?.() ? late.cloud.automations : undefined
      if (!api?.pulls || !api.reportPulls || !api.claimPull || automationStore.local(USER_AUTOMATIONS, FIX_CHECKS.id).cloudRegistered !== true) return undefined
      const { pulls, reportPulls, claimPull } = api
      return {
        pulls: () => pulls(),
        report: (reported) => reportPulls(reported),
        claim: async (claim) => {
          const answer = await claimPull(claim)
          return answer.ok ? { claimed: true } : { held: answer.why }
        },
      }
    },
    readFolder: automationsFolder,
    requestId: (key) => namedUuid(`pull-checks\n${key}`),
    path: join(automationsFolder, "pull-checks.json"),
    now: () => Date.now(),
  }) : undefined
  if (pullChecks) shell.jobs.every("watch the checks of pull requests the person's Threads opened", PULL_CHECKS_EVERY_MS, () => pullChecks.tick(), { firstAfterMs: 60_000 })
  // A routed run the person moves follows its new message, or starts as a Thread of its own.
  if (late.conversations?.automationRoutes) late.conversations.automationRoutes.runs = workspaceAutomations
  if (!fixtureDesk && config.machineAgentFd === undefined) {
    const automationsLinked = shell.jobs.demand("an automation is registered with the cloud account")
    const threads = placeLink(() => late.cloud)
    const linked = new AutomationCloud({
      api: () => (late.cloud?.accountHeard?.() ? late.cloud.automations : undefined),
      signedIn: () => late.cloud?.automations?.accountId?.() !== undefined,
      threadCall: (thread, channel, args, passive) => threads.call({ kind: "cloud", thread }, channel, args, { passive }),
      automations: workspaceAutomations,
      store: automationStore,
      // A rule a cloud run follows is the person's, here: what it names goes with the registration.
      ruleTarget: (rule) => finDefaults.reading().policy?.rules[rule - 1]?.target,
      // Each device that approved it registers it under its own name: the places its order reaches.
      device: async () => {
        const id = await late.cloud?.deviceId().catch(() => undefined)
        const name = (await late.cloud?.deviceName?.().catch(() => undefined)) ?? (await describeThisDevice(environment.version)).name
        return { ...(id && { id }), name }
      },
      demand: automationsLinked,
      ...(pullChecks && { pullOffered: (run: CloudRun) => pullChecks.offered(run) }),
      // The project's stable key, its identity (`accountProject`), never this Mac's path; a cloud run clones its repository.
      repository: async (project) => {
        const url = githubRepositoryUrl(await git.output(project, ["remote", "get-url", "origin"]).catch(() => ""))
        const key = url && await accountProject(project)
        if (!url || !key) return undefined
        const branch = (await git.output(project, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).catch(() => "")).trim().replace(/^origin\//, "")
        return { key, repository: { url, ...(branch && { branch }) } }
      },
    })
    automationCloud = linked
    automationThreads = threads
    const carryOn = () => void linked.sync().then(() => linked.feed()).catch((error: Error) => hostWarn("automations", "the cloud account's runs couldn't be read", { error: error.message }))
    shell.jobs.every("automations' cloud runs", AUTOMATIONS_TICK_MS, () => linked.sync().then(() => linked.feed()), { needs: [automationsLinked] })
    late.cloud?.onAutomationsChanged?.(carryOn)
    late.cloud?.onRuntimeLinked?.(carryOn)
    void workspaceAutomations.start().then(carryOn, () => undefined)
  }
  void harnesses.accounts.completePendingRemovals().catch((error) =>
    hostWarn("accounts", "pending removals could not be read", { error: error instanceof Error ? error.message : String(error) })
  )
  return { reportOpenedPull, workspaceAutomations, pullChecks, automationCloud, automationThreads }
}
