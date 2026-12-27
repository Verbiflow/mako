import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { readPower, type PowerReading } from "./base/power.js"
import { readNetworkCost, type NetworkCost } from "./base/network-cost.js"
import { hostWarn } from "./base/host-log.js"
import { LentHere } from "./base/lent.js"
import { DeviceWake, declareDeviceWakeMethods, systemStirUp, systemTurnOn, WAKE_FACTS_EVERY_MS, wakePortsOf } from "./usage/index.js"
import { onMac, onWindows } from "./base/platform.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { CloudArchives, CloudConversations, CloudHandOffs, CloudMoves, CloudReadiness, checkpointAccount, CloudCheckpoints, checkpointThreads, SWEEP_EVERY_MS, type ReadinessLedger, CloudReturns, READY_EVERY_MS, SleepHandOff, sleepWatchHelper, KeepAwake, windowsKeepAwakeHelper, WorkingSet, SessionPublisher, type Conversations, placeLink } from "./conversations/index.js"
import { localWords } from "@mako/protocol/computer-words"
import type { CoreShell, LateParts } from "./core-parts.js"
import type { Git } from "@mako/git"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { JobDemand } from "./base/host-jobs.js"
import type { ThreadCatalog, Threads } from "./threads/index.js"
import type { WakeWatch } from "./base/wake.js"

/** What hand-offs, keeping awake and waking devices read of the core. */
interface HandOffsParts {
  cloudConversations: CloudConversations | undefined
  environment: HostEnvironment
  late: LateParts
  emit: (event: HostEvent, client?: string) => void
  cloudReturns: CloudReturns | undefined
  live: Conversations["live"]
  threads: Threads
  cloudMoves: CloudMoves | undefined
  wake: WakeWatch
  git: Git
  catalog: ThreadCatalog
  shell: CoreShell
  atWork: JobDemand
  checkpointsFile: string
  sessions: SessionPublisher
  lent: LentHere
  config: HostConfig
  fixtureDesk: boolean
  devicesLink: ReturnType<typeof placeLink>
  methods: HostMethods
}

/**
 * What keeps this Mac's Threads going when it sleeps or goes away: archives across places, the Threads at work and
 * their readiness to move, the hand-offs of those Threads to the cloud on sleep or quit, keeping the Mac awake, and
 * waking the account's devices.
 */
export function openHandOffs({ cloudConversations, environment, late, emit, cloudReturns, live, threads, cloudMoves, wake, git, catalog, shell, atWork, checkpointsFile, sessions, lent, config, fixtureDesk, devicesLink, methods }: HandOffsParts) {
  // And archives them, from here, whichever device they came from: the cloud ends them and keeps what they ran.
  const cloudArchives = cloudConversations && new CloudArchives({
    folder: join(environment.dataRoot, "cloud", "archives"),
    account: () => late.cloud,
    cloud: cloudConversations,
    step: (step) => emit({ type: "cloud-archive-step", step }),
  })
  void cloudArchives?.settle().catch((error: Error) => hostWarn("archives", "archives a stopped host left couldn't be settled", { error: error.message }))
  void cloudReturns?.settle().catch((error: Error) => hostWarn("returns", "returns a stopped host left couldn't be settled", { error: error.message }))
  // Agents at work go to the cloud when the person quits and asks, and as this Mac sleeps when they let it.
  const handOffUnavailable = async (): Promise<string | undefined> => {
    const blocked = late.cloud ? await (late.cloud.cloudBlocked?.() ?? late.cloud.id().then((id) => (id ? undefined : "signed-out" as const))).catch(() => "signed-out" as const) : "signed-out"
    if (blocked === "signed-out") return "Sign in to Mako Cloud to hand agents to the cloud."
    if (blocked === "no-cloud") return "Your Mako account doesn't have the cloud yet."
    return undefined
  }
  // Who works here, kept as each conversation changes: a flush counts its own conversation, never all of them.
  const working = new WorkingSet({
    live,
    get threads() { return threads.store ?? undefined },
    cloud: (id) => cloudConversations?.has(id) ?? false,
  })
  late.working = working
  // Never the journal's full settle (rescans held the loop for seconds, #583), nor a partition on this thread.
  const readinessLedger = (): ReadinessLedger | undefined => {
    const attribution = late.attribution
    return attribution && {
      heard: (checkouts) => attribution.heard(checkouts),
      settled: (checkouts) => attribution.heard(checkouts ?? []).then(() => undefined),
      track: (checkout) => attribution.track(checkout),
      head: (repository) => attribution.head(repository),
      partition: (checkout, thread) => attribution.partitionOffLoop(checkout, thread),
      fingerprint: (checkout, thread) => attribution.checkpointFingerprint(checkout, thread),
    }
  }
  const cloudHandOffs = cloudMoves && new CloudHandOffs({
    file: join(environment.dataRoot, "cloud", "handoff.json"),
    working: () => working.threads(),
    moves: cloudMoves,
    unavailable: handOffUnavailable,
    // A sleep or a shutdown: each Thread paused and parked here, its last changes sent, and the account told this Mac
    // went away, so it may continue them while the Mac is quiet. The quit sheet still moves them.
    goingAway: {
      flush: async (working, by) => late.readiness?.flush(working, by),
      checkpoint: async (thread) => late.readiness?.noteCheckpoint(thread),
      others: async (thread) => (await late.readiness?.noteOthers(thread)) ?? [],
      project: async (thread) => late.readiness?.noteProject(thread),
      projectFrom: async (thread) => late.readiness?.noteProjectFrom(thread),
      sessionFolders: async (thread) => late.readiness?.noteSessionFolders(thread),
      going: () => late.awayNotes?.going(),
      answered: () => late.awayNotes?.answered(),
      noted: async (sent) => late.readiness?.noted(sent),
      refused: async (note, threads) => late.readiness?.refused(note, threads),
      quiet: async (note, record) => {
        if (!late.cloud?.quiet) throw new Error(localWords("This Mac isn't signed in to Mako Cloud."))
        return late.cloud.quiet(note, record)
      },
      accepted: async (note, sessions) => late.awayNotes?.noted(note, sessions),
      goneQuiet: (why) => late.cloud?.leaving?.(why),
      // The account takes a note only for Sessions it lists as this Mac's and idle: read here until the paused turns are.
      rows: async () => {
        const cloud = late.cloud
        const [device, listed] = await Promise.all([cloud?.deviceId(), cloud?.sessionListings?.()])
        if (!device || !listed) throw new Error(localWords("This Mac's rows can't be read from the account now."))
        return new Map(listed.sessions.filter((row) => row.runsOn.kind === "device" && row.runsOn.deviceId === device).map((row) => [row.session, row.state]))
      },
    },
    changed: (settings) => {
      emit({ type: "handoff-settings", settings })
      void sleepHandOff?.refresh()
    },
    account: () => {
      const cloud = late.cloud
      const { checkpointPolicy, autoContinue, setAutoContinue } = cloud ?? {}
      return checkpointPolicy && autoContinue && setAutoContinue ? { checkpointPolicy, autoContinue, setAutoContinue } : undefined
    },
    checkpoints: () => {
      const checkpoints = late.checkpoints
      return checkpoints ? checkpoints.anyKept().then((anyKept) => ({ anyKept, held: checkpoints.held() })) : undefined
    },
  })
  const sleepHandOff = cloudHandOffs && onMac() ? new SleepHandOff({
    helper: () => sleepWatchHelper(environment),
    enabled: async () => (await cloudHandOffs.onSleep()) && !(await handOffUnavailable()),
    handOff: async (handOff, releaseBy) => void (await cloudHandOffs.handOff(handOff, "sleep", releaseBy)),
    woke: () => wake.notify("resume"),
  }) : undefined
  // Threads at work kept ready to move while handing off on sleep is on: a move then sends only the last seconds.
  if (cloudHandOffs && cloudMoves) {
    const readiness = new CloudReadiness({
      file: join(environment.dataRoot, "cloud", "ready.json"),
      git,
      scratch: join(environment.dataRoot, "cloud", "ready"),
      account: () => late.cloud,
      enabled: async () => (await cloudHandOffs.onSleep()) && !(await handOffUnavailable()),
      working: () => working.threads(),
      workingOf: (conversationId) => working.of(conversationId),
      revision: (conversationId) => live.held(conversationId)?.revision,
      places: () => threads.store?.worktreesRevision(),
      leaving: (thread) => cloudMoves.leaving(thread),
      plan: (conversationId) => cloudMoves.readyPlan(conversationId),
      sendRecords: (link, paths) => catalog.sendRecords(link, paths),
      newCloudThread: () => `t-${randomBytes(8).toString("hex")}`,
      ledger: readinessLedger,
    })
    late.readiness = readiness
    shell.jobs.every("keep Threads at work ready to move", READY_EVERY_MS, () => readiness.refresh(), { needs: [atWork] })
  }
  // A cloud checkpoint of every Thread with unpushed work, idle ones included, so Continue in the cloud goes on from it
  // while this Mac is off: the person's choice, else the account's default.
  if (cloudHandOffs && cloudMoves) {
    let power: { reading: Promise<PowerReading>; at: number } | undefined
    let network: { reading: Promise<NetworkCost | undefined>; at: number } | undefined
    const checkpoints = new CloudCheckpoints({
      file: checkpointsFile,
      git,
      scratch: join(environment.dataRoot, "cloud", "checkpoints"),
      account: () => checkpointAccount(late.cloud),
      off: () => cloudHandOffs.checkpointsOffBecause(),
      // The list the account's report keeps (`inventory`), not one made again for each checkpoint.
      threads: () => checkpointThreads(sessions.inventory() ?? [], (conversation) => live.activeRequest(conversation)),
      threadOf: (conversation) => threads.store?.journalPlacement(conversation)?.thread,
      plan: (conversation) => cloudMoves.readyPlan(conversation),
      ledger: readinessLedger,
      optedOut: (folder) => cloudHandOffs.checkpointsOff(folder),
      // Read at most once a minute: each reading runs `pmset` twice.
      power: () => {
        if (!power || Date.now() - power.at > 60_000) power = { reading: readPower(), at: Date.now() }
        return power.reading
      },
      // Read at most once a minute too, through the sleep watch helper (`NWPathMonitor`).
      network: () => {
        if (!network || Date.now() - network.at > 60_000) network = { reading: onMac() ? sleepWatchHelper(environment).then(readNetworkCost) : Promise.resolve(undefined), at: Date.now() }
        return network.reading
      },
      // The first one kept, or a Thread held for a secret in its unpushed commits or let go: windows hear it.
      changed: () => void cloudHandOffs.checkpointsChanged(),
    })
    late.checkpoints = checkpoints
    shell.jobs.every("keep cloud checkpoints of Threads changed outside a turn", SWEEP_EVERY_MS, () => checkpoints.sweep())
  }
  // This Mac kept awake while its agents work: a turn or a subagent, never a wait on the person, a Fin that sits open, or
  // a process a turn left running (a dev server can run all week; `providerWorks`).
  const keepAwake = cloudConversations && (onMac() || onWindows()) ? new KeepAwake({
    file: join(environment.dataRoot, "keep-awake.json"),
    helper: () => (onWindows() ? windowsKeepAwakeHelper(environment) : sleepWatchHelper(environment)),
    working: () => working.threads(true).length,
    serving: () => lent.count(),
    changed: (state) => emit({ type: "keep-awake", state }),
  }) : undefined
  late.keepAwake = keepAwake
  // Waking the account's devices from this one, and this one from them (`usage/device-wake.ts`): a person's own Mac or
  // machine says how it's woken and sends the packets; a fixture desk and a cloud machine do neither.
  const deviceWake = config.machineAgentFd === undefined && !fixtureDesk ? new DeviceWake({
    account: () => late.cloud,
    callDevice: (device, channel, args) => devicesLink.call({ kind: "device", device, name: device }, channel, args),
    ...(wakePortsOf(process.env) && { ports: wakePortsOf(process.env)! }),
    ...(keepAwake && process.env.MAKO_SCREENLESS !== "1" && { holdFor: (ms: number) => keepAwake.holdFor(ms) }),
    ...(systemTurnOn() && { turnOn: systemTurnOn()! }),
    ...(systemStirUp() && { stirUp: systemStirUp()! }),
  }) : undefined
  late.deviceWake = deviceWake
  declareDeviceWakeMethods(methods, deviceWake)
  if (deviceWake) shell.jobs.every(localWords("tell the account how this device is woken"), WAKE_FACTS_EVERY_MS, () => deviceWake.report().catch((error: Error) => hostWarn("wake", "the account wasn't told how this device is woken", { error: error.message })), { firstAfterMs: 20_000 })
  // Who works, counted once a burst: as a batch says it may have changed, a lease starts or ends, and at the minute's
  // recount while any works, which catches what no batch says (a conversation closed, or gone to the cloud).
  let recountQueued = false
  let recountAll = false
  // `all` reads every conversation again: at the start, at the minute's recount, and when what changed names none.
  const recountWork = (all = false) => {
    if (all) working.recount()
    atWork.set(working.threads().length + lent.count() > 0)
  }
  late.recountWork = (all = false) => {
    recountAll ||= all
    if (recountQueued) return
    recountQueued = true
    setImmediate(() => {
      recountQueued = false
      const every = recountAll
      recountAll = false
      recountWork(every)
    })
  }
  recountWork(true)
  if (keepAwake) {
    void keepAwake.refresh()
    // While agents work, a helper that failed is tried again within a minute; with none, nothing is held to keep.
    shell.jobs.every(localWords("keep this Mac awake while agents work"), 60_000, () => {
      recountWork(true)
      return keepAwake.refresh()
    }, { needs: [atWork] })
  }
  // The person's choice and their sign-in can change it; a minute is soon enough to start or stop listening, and only
  // while agents work is there anything to hand off. Work starting looks at once.
  if (sleepHandOff) {
    void sleepHandOff.refresh()
    shell.jobs.every("watch whether to hand off on sleep", 60_000, () => sleepHandOff.refresh(), { needs: [atWork] })
    atWork.onChange((on) => {
      if (on) void sleepHandOff.refresh()
    })
  }
  return { cloudArchives, deviceWake, cloudHandOffs, handOffUnavailable, keepAwake, sleepHandOff }
}
