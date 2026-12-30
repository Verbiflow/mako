import { randomBytes } from "node:crypto"
import { z } from "zod"
import type { ThreadReturnOutcome } from "./contracts/cloud-threads.js"
import { join } from "node:path"
import { redactHeld, VariableValues } from "./base/variable-values.js"
import { SessionIdSchema } from "./contracts/thread-identity.js"
import { movedPath, within } from "./base/path-style.js"
import { present } from "./base/present.js"
import { realPath } from "./base/real-folders.js"
import { hostLog, hostWarn } from "./base/host-log.js"
import { errorMessage } from "./base/error-message.js"
import { declareDeviceHarnessMethods } from "./harnesses/index.js"
import { CheckoutLeave, cloudHasAll, CloudCarriedFiles, CloudGlobalInstructions } from "./workspaces/index.js"
import { harnessCloud, harnessLabel } from "./harnesses/index.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { CloudContinues, CloudConversations, CloudFollow, CloudImage, CloudWorktrees, CloudMoves, AwayNotes, CloudReturns, HarnessSkewLog, skewText, folderRepository, MovesUnderWay, installedReading, type Conversations, placeLink, deviceCallArgs, keptSessions, deviceNamed } from "./conversations/index.js"
import { localWords } from "@mako/protocol/computer-words"
import type { CoreShell, LateParts } from "./core-parts.js"
import type { DeviceTrustParts } from "./control/load.js"
import type { Git } from "@mako/git"
import type { Harnesses, ProviderHost } from "./harnesses/index.js"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { ThreadCatalog, Threads } from "./threads/index.js"
import type { Workspaces } from "./workspaces/index.js"

/** A return another device answered (`ThreadReturnOutcome`), read only as far as its kind and why. */
const RelayedReturnSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("back") }).loose(),
  z.object({ kind: z.literal("stayed"), reason: z.string() }).loose(),
  z.object({ kind: z.literal("unsettled"), reason: z.string(), waitsOn: z.enum(["cloud", "here"]) }).loose(),
]))

/** How long a returning Thread's conversation is waited for before it moves to its worktree, or the return is asked again. */
const RELOCATES_WITHIN_MS = 10_000

/** What moves of Threads between this Mac and the cloud read of the core. */
interface CloudMovesParts {
  cloudConversations: CloudConversations | undefined
  late: LateParts
  harnesses: Harnesses
  environment: HostEnvironment
  git: Git
  threads: Threads
  emit: (event: HostEvent, client?: string) => void
  shell: CoreShell
  methods: HostMethods
  providerHost: ProviderHost
  live: Conversations["live"]
  variableValues: VariableValues
  workspaces: Workspaces
  globalInstructions: CloudGlobalInstructions | undefined
  catalog: ThreadCatalog
  records: string
  deviceTrust: DeviceTrustParts | undefined
  movesUnderWay: MovesUnderWay
  carriedFiles: CloudCarriedFiles | undefined
  refreshMcp: () => Promise<void>
  checkpointsFile: string
  config: HostConfig
  fixtureDesk: boolean
}

/**
 * Moves of Threads between this Mac, the cloud and the person's other devices: the harness builds the cloud runs,
 * leaving a project's folder, the account's link to other devices, cloud moves and their checkpoints, returns, the
 * cloud Threads' worktrees followed here, and a Thread continued in the cloud.
 */
export function openCloudMoves({ cloudConversations, late, harnesses, environment, git, threads, emit, shell, methods, providerHost, live, variableValues, workspaces, globalInstructions, catalog, records, deviceTrust, movesUnderWay, carriedFiles, refreshMcp, checkpointsFile, config, fixtureDesk }: CloudMovesParts) {
  // What the cloud's machines run, beside this Mac's builds of a Thread's harnesses as it moves: logged, never weighed.
  // Pinned builds are the same on the Mac and in the cloud only while both are on one Mako; the image follows main, so
  // a difference is said here by name rather than left to surface as a session that goes on from the transcript there.
  const cloudImage = new CloudImage(() => late.cloud)
  const harnessSkewLog = cloudConversations && new HarnessSkewLog({
    image: () => cloudImage.read(),
    installed: (harness) => harnesses.updates.restoreRuntime(harness),
    skewed: (skew, cloud) => hostWarn("moves", "this Mako's harness builds aren't the ones the cloud's machines run: a session one side's build can't read goes on there from Mako's transcript", {
      image: cloud.image, revision: cloud.revision.slice(0, 12), skew: skewText(skew),
    }),
  })
  // A person's Mac moves its Threads to the cloud (`mako:thread-move`); a machine takes them (`mako:move-arrive`).
  // A Thread the account continued while this Mac was away: its changes leave the main checkout only if every file is as
  // the cloud has it; otherwise they stay, and its row says so (`CheckoutLeave`).
  const checkoutLeave = new CheckoutLeave(join(environment.dataRoot, "cloud", "leaving"), git, (message, facts) => hostLog("leaving", message, facts))
  void checkoutLeave.resume(undefined).catch((error: Error) => hostWarn("leaving", "a rewrite of the project folder cut short couldn't be settled", { error: error.message }))
  /** The conversations of these Sessions, as a window shows them. */
  const heldConversations = (sessions: readonly string[]) => sessions.flatMap((session) => {
    const id = SessionIdSchema.safeParse(session)
    const thread = id.success ? threads.store?.sessionPlacement(id.data)?.thread : undefined
    return (thread ? threads.store?.threadSessions(thread) ?? [] : []).filter((each) => each.session === session).flatMap((each) => each.journals)
  })
  const leaveProjectFolder = async (session: string, op: string) => {
    const id = SessionIdSchema.safeParse(session)
    const thread = id.success ? threads.store?.sessionPlacement(id.data)?.thread : undefined
    // With what the note this continue came from carried (by its op), and nothing a later note recorded.
    const acknowledged = thread && (await late.readiness?.acknowledged(thread, op))
    const attribution = late.attribution
    if (!thread || !acknowledged || !attribution) return
    const repositories = acknowledged.acknowledged.map((each) => ({ root: each.root, versions: each.versions ?? [] }))
    // Only if the cloud has all of it, by its word: its machine applied (`applied`) the first repository's very checkpoint
    // and every other repository's with a change of the Thread's, and the going-away note it came from (by its op, never a
    // later note's) carried each. A continue on a clone, a repository the note left out or acknowledged since, or an
    // account that doesn't say what it applied: taking them out here could lose them, so all of it stays.
    const state = await late.cloud?.continueState?.(session, op).catch(() => undefined)
    const why = cloudHasAll(acknowledged.acknowledged.map((each) => ({ root: each.root, sha256: each.checkpoint.sha256, changes: each.versions?.length ?? 0 })), acknowledged.noted, state?.applied)
    const fromOurs = why === undefined
    const left = fromOurs
      ? await checkoutLeave.leave(thread, repositories[0]!.root, repositories, {
        heard: () => attribution.heard(repositories.map((each) => each.root)),
        partition: (checkout, of) => attribution.partitionOffLoop(checkout, of),
        mako: (write) => attribution.mako(write),
      })
      : { kind: "stayed" as const, paths: repositories.flatMap((each) => each.versions.map((version) => version.path)).sort() }
    if (!fromOurs) hostLog("leaving", "a Thread the cloud took keeps its changes in the project folder: the cloud doesn't have all of them", { thread, op, why, applied: state?.applied?.length ?? "none" })
    // Nothing of the Thread's sits in the project folder unannounced: its row says what stayed, and the commits the cloud took.
    const unpushed = acknowledged.acknowledged.reduce((sum, each) => sum + each.unpushed, 0)
    if (left.kind === "stayed" || unpushed) {
      const paths = left.kind === "stayed" ? left.paths : []
      for (const conversation of threads.store?.threadSessions(thread).flatMap((each) => each.journals) ?? []) emit({ type: "checkout-stayed", conversation, paths, unpushed })
    }
  }
  /** The person's other devices, for a Thread's move to one: each call to that device's host over the account's link. */
  const devicesLink = placeLink(() => late.cloud)
  shell.stopping.signal.addEventListener("abort", () => devicesLink.close(), { once: true })
  // Another of the person's devices' harnesses, as the composer offers them for a new Thread started there.
  declareDeviceHarnessMethods(methods, (device, channel, args) => devicesLink.call({ kind: "device", device, name: device }, channel, args))
  const cloudMoves = cloudConversations && new CloudMoves({
    harnessCloud: {
      of: (harness) => harnessCloud(providerHost, harness),
      label: (harness) => harnessLabel(providerHost, harness),
      order: () => providerHost.harnesses.list().map((harness) => harness.provider),
    },
    foreignFolder: async () => (await cloudImage.read())?.foreignFolder ?? [],
    awayHeld: (session) => late.awayNotes?.holds(session),
    joinedAway: (session, op) => void leaveProjectFolder(session, op).catch((error: Error) => hostWarn("leaving", "a Thread the cloud took couldn't leave the project folder; its changes stay", { session, error: error.message })),
    folder: join(environment.dataRoot, "cloud", "moves"),
    git,
    account: () => late.cloud,
    threads: () => threads.store ?? undefined,
    moves: live.moves,
    tree: (thread, planning) => late.conversations?.agents?.treePlace(thread, planning) ?? {},
    movableFins: (thread) => late.conversations?.agents?.movableFins(thread) ?? [],
    checkMovingFins: (parent, selected, device, following) => {
      const agents = late.conversations?.agents
      if (!agents) throw new Error("Reconnect this device to move the Fins.")
      agents.checkMovingFins(parent, selected, device, following)
    },
    prepareTree: async (thread, destination) => {
      const agents = late.conversations?.agents
      if (!agents) throw new Error("Reconnect this device to move the Thread with its Fins.")
      return agents.prepareTree(thread, destination)
    },
    resumeTree: (thread) => late.conversations?.agents?.resumeTree(thread),
    // A move waits a moment for the account to record the Fins its Thread just started elsewhere.
    treeSettled: async (thread) => late.conversations?.agents?.treeSettled(thread),
    // An Apex's Fins that report through the account go with it, once the cloud's machines take a tree (link 36).
    carriesTree: () => late.cloud?.carriesTree?.() === true,
    carriedTree: (thread) => redactHeld(late.conversations?.agents?.carriedTree(thread), variableValues.redaction()),
    session: (id) => live.session(id),
    checkout: (id) => workspaces.worktrees?.threadCheckout(id),
    // A Thread in the main checkout goes onto its own branch first, as the person's "Move to its own branch" does, its
    // companions following; its agent isn't told, since nothing starts a turn on the way to the cloud.
    ownBranch: async (id, options) => {
      const haste = options?.haste
      const movers = late.movers
      const worktreeMoves = movers?.worktreeMoves
      if (!movers || !worktreeMoves) throw new Error("Worktrees need the Thread store, which didn't open.")
      const { moved, following } = await movers.moves.moveNow(id, () => worktreeMoves.carry(id, { lead: true, tell: false, ...options?.asItself && { asItself: true }, ...haste && { haste } }), haste)
      await following
      return moved.session.id
    },
    // Where that branch's worktree would be now, made nothing of: a Thread at work there is kept ready at it.
    planned: async (id, project) => late.movers?.worktreeMoves?.planned(id, project),
    gave: async (thread, op) => late.readiness?.gave(thread, op),
    worktreesIn: () => workspaces.worktrees?.root,
    // What it carries besides its checkout: the paths outside it the journal ties to it, and its file history.
    outside: (thread) => late.attribution?.outside(thread).filter((entry) => entry.evidence === "strong").map(({ path, access, secret }) => ({ path, access, secret })) ?? [],
    history: (thread) => late.attribution?.threadHistory(thread),
    // Its plan and rules, and the profile of the Apex it is: on the machine it keeps and reads the same notes.
    // An Apex's notes are its agent's words: what it wrote of a held value goes as the value's name.
    notes: (thread) => redactHeld(late.conversations?.apexes?.carriedNotes(thread), variableValues.redaction()),
    ...(globalInstructions && { globalInstructions: () => globalInstructions.carried() }),
    archived: (conversationId) => late.archivedHere?.(conversationId) ?? false,
    repositoryOf: (cwd) => folderRepository(git, cwd),
    sendRecords: (link, paths) => catalog.sendRecords(link, paths),
    cloud: cloudConversations,
    // Another of the account's devices: its host through the account, and a conversation followed here as its own.
    devices: {
      recordsRoot: records,
      sign: async (device, call) => deviceTrust?.trust.callerAuth(device, call),
      call: (device, channel, args) => devicesLink.call({ kind: "device", device: device.id, name: device.name ?? device.id }, channel, deviceCallArgs(args)),
      adopt: (conversation) => cloudConversations.adoptAway(conversation),
    },
    remembered: (harness, nativeId) => threads.memory?.recall(harness, nativeId),
    live: {
      handOff: (conversationId) => live.handOff(conversationId),
      continueTurn: (conversationId, input) => void live.continueTurn(conversationId, input),
      waitingPrompts: (conversationId) => live.waitingPrompts(conversationId),
      carried: (conversationId, requestIds, to) => live.carried(conversationId, requestIds, to),
      leaveContinuations: (conversationId) => live.leaveContinuations(conversationId),
      waitsDeparting: (conversationId, since) => late.conversations?.agents?.waitsDeparting(conversationId, since) ?? [],
      waitsStayed: (conversationId, since) => late.conversations?.agents?.waitsStayed(conversationId, since),
      pinnedAccount: (conversationId, harness) => live.pinnedAccount(conversationId, harness, "move"),
    },
    step: (conversationId, move, step) => {
      // Every device's list says the move from its first step; its window and a device watching it hear each step.
      if (movesUnderWay.stepped(threads.store?.journalPlacement(conversationId)?.thread, move, step)) late.sessions?.showsChanged()
      emit({ type: "thread-move-step", conversationId, move, step })
    },
    // However it ended, a throw included: no list says a move that nothing here runs.
    ended: (move) => {
      if (movesUnderWay.ended(move)) late.sessions?.showsChanged()
      // A continue joined, or not: what its Sessions held goes on where they run now.
      live.moves.ownerChecked()
      live.workspaceSettled()
    },
    newCloudThread: () => `t-${randomBytes(8).toString("hex")}`,
    ready: { take: (...asked) => late.readiness?.take(...asked) ?? Promise.resolve(undefined) },
    carried: async (folder, why, repository) => {
      await carriedFiles?.revision(folder, why, repository)
    },
    syncMcp: refreshMcp,
    ...harnessSkewLog && { skew: (moving: readonly string[]) => harnessSkewLog.note(moving) },
    nativeVersion: (harness) => harnesses.updates.restoreRuntime(harness).version,
    finEdge: (child) => threads.store?.edges().of(child),
    interchangeable: (harness) => harnesses.updates.restoreRuntime(harness).interchangeable,
  })
  late.cloudMoves = cloudMoves || undefined
  if (cloudMoves) {
    const unpark = () => void cloudMoves.unpark().catch((error: Error) => hostWarn("moves", "turns paused as this Mac went off couldn't go on yet", { error: error.message }))
    // Asking the account goes on only while Sessions are held from a going-away; on at the start until a look says.
    const awayHeld = shell.jobs.demand(localWords("Sessions held as this Mac went away"))
    awayHeld.set(true)
    late.awayNotes = new AwayNotes({
      file: join(environment.dataRoot, "cloud", "away.json"),
      owner: () => {
        const cloud = late.cloud
        return cloud?.owner && ((ask) => cloud.owner!(ask))
      },
      deviceId: async () => late.cloud?.deviceId(),
      join: (session, listed) => cloudMoves.joinContinue(session, listed),
      // Its parked turns go on here, and so does what was sent to it meanwhile.
      released: () => {
        unpark()
        live.moves.ownerChecked()
        live.workspaceSettled()
      },
      claimed: (session) => {
        const id = SessionIdSchema.safeParse(session)
        const execution = id.success ? threads.store?.execution(id.data) : undefined
        return execution?.state === "here" ? execution.generation : undefined
      },
      changed: (sessions) => {
        awayHeld.set(sessions.length > 0)
        emit({ type: "away-held", conversations: heldConversations(sessions) })
        late.cloud?.checkAccountWaiting?.()
      },
    })
    // Whatever stopped this Mac last (a crash, a dead battery included), the account may have continued any Thread it
    // kept a cloud checkpoint of: those Sessions run nothing here until it says whose they are.
    late.awayNotes.hold(keptSessions(checkpointsFile))
    late.cloud?.checkAccountWaiting?.()
    // Asked again while any waits and the account couldn't answer: on the account's next link too, through the owner check.
    shell.jobs.every(localWords("ask the account whose the Sessions held as this Mac went away are"), 30_000, async () => {
      // A going-away that didn't happen (this Mac still runs long after) is over: asking goes on.
      late.awayNotes?.lapse()
      if (late.awayNotes?.any() && !cloudConversations?.ownerCheck(false)) await late.awayNotes.ask()
      awayHeld.set(late.awayNotes?.any() === true)
    }, { needs: [awayHeld] })
  }
  void cloudMoves?.settle().catch((error: Error) => hostWarn("moves", "moves a stopped host left couldn't be settled", { error: error.message }))
  // The one owner of each cloud Thread's worktree here: the way back and the follow both write it through this.
  const cloudWorktrees = new CloudWorktrees(() => threads.store?.worktrees())
  // And brings them back (`mako:thread-return`): a machine sends them (`mako:move-depart`).
  const cloudReturns = cloudConversations && new CloudReturns({
    folder: join(environment.dataRoot, "cloud", "returns"),
    moves: join(environment.dataRoot, "cloud", "moves"),
    git,
    account: () => late.cloud,
    threads: () => threads.store ?? undefined,
    claim: (input) => live.moves.claim(input),
    receiveRecords: (link, sessions) => {
      const installed: Record<string, ReturnType<typeof installedReading>> = {}
      for (const { harness } of sessions) installed[harness] = installedReading(harnesses.updates.restoreRuntime(harness))
      return catalog.receiveRecords(link, sessions, installed, { keepOutdated: true })
    },
    stageRecords: (link, sessions) => catalog.stageRecords(link, sessions),
    ready: async (input) => {
      const worktrees = workspaces.worktrees
      if (!worktrees) throw new Error("Mako's worktrees didn't open, so a Thread can't come back into one.")
      await worktrees.readyForReturn(input)
    },
    ...cloudMoves && { placed: (move: string, project?: string) => cloudMoves.placed(move, project), home: (move: string, project?: string) => cloudMoves.home(move, project) },
    goOn: async (conversationId, from, to) => {
      const cwd = live.session(conversationId)?.cwd
      if (!cwd) return true
      // Named as the project's folder is, or by where a link to it leads.
      const names = [cwd, realPath(cwd)]
      const at = names.find((each) => within(from, each))
      // In the worktree already, which a project around Mako's own folder of worktrees holds too.
      if (at === undefined || names.some((each) => within(to, each) || within(realPath(to), each))) return true
      const same = movedPath(from, to, at)
      const there = await present(same) ? same : to
      if (await live.relocate(conversationId, there, { closed: true }) !== undefined) return true
      // The cloud has the Thread, so nothing of it runs here: what holds it is a turn's own bookkeeping, which passes.
      const relocation = await live.relocationWithin(conversationId, RELOCATES_WITHIN_MS)
      if (relocation.kind !== "never") {
        if (await live.relocate(conversationId, there, { closed: true }) !== undefined) return true
        throw new Error("One of its conversations is still busy here.")
      }
      hostWarn("returns", "a conversation the cloud continued from the main checkout stays there", { conversation: conversationId, why: relocation.reason })
      return false
    },
    cloud: cloudConversations,
    capture: async (conversationId, path, within) => void (await live.capture(conversationId, path, within)),
    refile: async ({ conversationId, harness, nativeId, path }, within) => {
      const resume = providerHost.liveDrivers.get(harness)?.resume
      if (resume?.kind !== "native" || !resume.refile) return path
      return resume.refile({ nativeId, path, cwd: live.snapshot(conversationId)?.session.cwd || within })
    },
    step: (conversationId, move, step) => emit({ type: "thread-return-step", conversationId, move, step }),
    rememberMode: (harness, nativeId, modeId) => threads.memory?.remember(harness, nativeId, { modeId }),
    outside: join(environment.dataRoot, "cloud", "outside"),
    followed: {
      laid: async (cloudThread, path) => late.cloudFollow?.laid(cloudThread, path),
      relaid: async (cloudThread, path, now) => late.cloudFollow?.relaid(cloudThread, path, now),
      forget: async (cloudThread) => late.cloudFollow?.forget(cloudThread),
    },
    carryHistory: async (history, map) => {
      const attribution = late.attribution
      if (!attribution) return false
      await attribution.carryThreadHistory(history, map)
      return true
    },
    carryTree: (thread, tree) => {
      late.conversations?.agents?.adoptTree(tree, thread)
      late.conversations?.agents?.resumeTree(thread)
    },
    carryNotes: (thread, notes) => late.conversations?.apexes?.adoptNotes(thread, notes),
    worktrees: cloudWorktrees,
    // A cloud Thread another device moved there, or one begun there, taken here as an arrival is
    // (docs/device-network.md): cloned through this device's one checkout finder, in a worktree made for it.
    ...config.machineAgentFd === undefined && !fixtureDesk && {
      take: {
        cloudThreadOf: (conversationId) => cloudConversations.cloudThreadOf({ conversationId }),
        rows: (cloudThread) => [...cloudConversations.listedRows()].filter((row) => row.runsOn.kind === "cloud" && row.runsOn.threadId === cloudThread),
        checkout: (remote) => {
          const checkouts = late.conversations?.checkouts
          if (!checkouts) throw new Error("This device's conversations haven't opened yet.")
          return checkouts.find(remote)
        },
        arrivalFolder: (repoRoot, name) => {
          const worktrees = workspaces.worktrees
          if (!worktrees) throw new Error("Worktrees need the Thread store, which didn't open.")
          return worktrees.arrivalFolder(repoRoot, name)
        },
        attachWorktree: (input, repositories) => {
          const store = threads.store
          if (!store) throw new Error("The Thread store closed.")
          store.attachWorktree(input, repositories)
        },
        arrived: (conversationIds) => cloudConversations.arrived(conversationIds),
        projectCheckout: (name, members) => {
          const checkouts = late.conversations?.checkouts
          if (!checkouts) throw new Error("This device's conversations haven't opened yet.")
          return checkouts.findProject(name, members)
        },
      },
    },
  })
  late.cloudReturns = cloudReturns
  /**
   * A cloud Thread going to another of the person's devices, which takes it (docs/device-network.md): that device's own
   * return, relayed through the account. Its answer is the return's, as that device ends it; one this device didn't
   * hear says so, and asking again joins the return there.
   */
  const returnOn = async (device: { device: string; name: string }, conversationId: string, move: string): Promise<ThreadReturnOutcome> => {
    try {
      const value = await devicesLink.call({ kind: "device", device: device.device, name: device.name }, "mako:thread-return", deviceCallArgs([conversationId, move]))
      const outcome = RelayedReturnSchema.safeParse(value)
      if (!outcome.success) return { kind: "unsettled", reason: `${device.name} answered in a way this device doesn't read. Update Mako on both, then ask again.`, waitsOn: "cloud" }
      // SAFETY: the schema checked the kind and what each kind must say; the rest (`landed`, `missing`) is the other host's
      // own `ThreadReturnOutcome`, passed on as it said it for the window to show.
      return outcome.data as ThreadReturnOutcome
    } catch (error) {
      return { kind: "unsettled", reason: `Mako couldn't hear ${device.name}: ${errorMessage({ error })}. Ask again to follow the move there.`, waitsOn: "cloud" }
    }
  }
  /** A device the person named for a return (`ThreadReturnOptions.to`): this one, another, or why none is. */
  const returnTarget = async (name: string): Promise<{ here: true } | { device: string; name: string } | { why: string }> => {
    const [devices, self] = await Promise.all([devicesLink.devices(), devicesLink.self()])
    if (!self) return { why: "This device isn't signed in to Mako, so it can't reach your other devices." }
    const named = deviceNamed(devices, self, name)
    if ("why" in named) return named
    return named.here ? { here: true } : { device: named.device.id, name: named.device.name }
  }
  // The worktree here of a Thread in the cloud follows it at each turn's end, until the person changes it here.
  late.cloudFollow = cloudConversations && new CloudFollow({
    folder: join(environment.dataRoot, "cloud", "follow"),
    moves: join(environment.dataRoot, "cloud", "moves"),
    git,
    readCheckpoint: async (cloudThread, sha256, file) => {
      const account = late.cloud
      if (!account) throw new Error(localWords("This Mac signed out of Mako Cloud."))
      await account.readCheckpoint(cloudThread, sha256, file)
    },
    callThread: (cloudThread, channel, args) => cloudConversations.callThread(cloudThread, channel, args),
    returning: (cloudThread) => late.cloudReturns?.returning(cloudThread) !== undefined,
    ...cloudMoves && { placed: (move: string) => cloudMoves.placed(move) },
    worktrees: cloudWorktrees,
    stopped: (cloudThread, state) => emit({ type: "thread-follow-stopped", conversations: cloudConversations.threadConversations(cloudThread).map((each) => each.conversationId), folders: state.edited?.folders ?? [], at: state.edited?.at ?? Date.now() }),
  })
  // Another device's Thread, read here from its copy while that device is off, continued in the cloud from this Mac.
  const cloudContinues = cloudConversations && new CloudContinues({
    account: () => late.cloud,
    listed: (conversationId) => cloudConversations.listedRow(conversationId),
    rows: () => cloudConversations.listedRows(),
    waiting: (session) => cloudConversations.listedWaiting(session),
    step: (conversationId, op, step) => emit({ type: "thread-continue-step", conversationId, op, step }),
  })
  return { cloudMoves, cloudReturns, cloudContinues, returnOn, devicesLink, returnTarget, heldConversations }
}
