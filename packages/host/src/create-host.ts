import { readOnlyHostCalls } from "./contracts/host-call-policy.js"
import { HostStopping } from "./base/host-stopping.js"
import { onWindows } from "./base/platform.js"
import { ExecutableTrust } from "./base/executable-trust.js"
import { WindowsMachine } from "./base/windows-machine.js"
import { pathExtensions, windowsFolders } from "./base/executable.js"
import { Foreground } from "./base/foreground.js"
import { InteractiveGate } from "./base/interactive-gate.js"
import { lstat, mkdir, rm, unlink } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import type { HostConfig } from "./host-config.js"
import { HostMethods, peerMatters, peerRefusal, publishHostPipe, retractHostPipe, runtimeIdentity, runtimeInfo, runtimeLocation, SocketPeers, startWebHost } from "./transport/index.js"
import { ensurePrivateDirectory } from "./base/private-directory.js"
import { makoLocalFolder } from "./base/kept-pipe.js"
import { HostJobs, type JobDemand } from "./base/host-jobs.js"
import { HostDomains, hostDomainOptions, type Domain } from "./base/host-domains.js"
import { EventLoopWatch } from "./base/event-loop.js"
import { HeldLoopProfiler } from "./base/loop-profile.js"
import type { HostLifecycle } from "./base/host-lifecycle.js"
import { hostLog, hostWarn } from "./base/host-log.js"
import { devHostBuildLater } from "./base/dev-host-build.js"
import { RUNTIME_PROTOCOL, previewFramesSocket, type RuntimeInfo } from "./contracts/runtime.js"
import { hostChannelDomain, hostChannels, type HostChannel } from "./contracts/host-call-inputs.js"
import { isClientCall, socketCalls } from "./contracts/client-calls.js"
import { hostSecretStore, secretKeyFile, type SecretKeyHandover } from "./base/host-secrets.js"
import { SessionProofs, sessionProofKeyFile } from "./base/session-proof.js"
import type { CrashReports } from "./base/crash.js"
import { IdleShutdown, PROFILE_HOST_IDLE_MS, activeHostLeases, removeRuntimeDirectory } from "./base/host-idle.js"
import type { Core } from "./core.js"
import type { Control } from "./control/index.js"
import { runtimeBuild } from "./base/build-identity.js"
import type { MachineRuntime } from "./usage/index.js"
import { workspacesLoad } from "./workspaces/load.js"
import { harnessesLoad } from "./harnesses/load.js"
import { conversationsLoad, listJournalsAhead } from "./conversations/load.js"

/** What runs the host: the process it belongs to. */
export interface HostOwner {
  /** The process's lifecycle, which stops the host once for a client, a signal or idleness. */
  lifecycle: Pick<HostLifecycle, "stop" | "running">
  /** The process's crash reports, which its handlers write and the host lists. */
  crashes: CrashReports
  /** Where the process keeps the lines the host logs. */
  logPath: string
  /** This start of the host on its data root, taken while it holds the data root's lock (`takeHostStart`). */
  start?: import("./base/host-start.js").HostStart
  /** The process's workers, counted from before the first (`WorkerCensus`), for the host's memory line. */
  workers?: import("./base/worker-census.js").WorkerCensus
}

export interface Host {
  /** Listens on the socket, then loads the domains every window uses. */
  start(): Promise<void>
  /** Everything the host holds, released once, in order. */
  stop(): Promise<void>
  /** The method table, for a caller in this process. */
  methods: HostMethods
  /** The host's recurring work, by name. */
  jobs: HostJobs
  /** The host's domains and how each loaded. */
  domains: HostDomains
  /** Its event loop, watched while it works. */
  loop: EventLoopWatch
}

/** The domains of packages/host/src the core builds together; each window uses them first. */
const CORE = ["threads", "conversations", "harnesses", "workspaces", "tools", "git", "usage", "application", "attribution", "media"]

/**
 * The core's modules in the order they build on each other, each step
 * imported on its own turn of the event loop before the core opens. Reading,
 * compiling and running a module graph holds the loop while `/health` and
 * every other request wait, so the packages several domains share load on
 * turns of their own, before the first domain that would bring them in.
 * Importing does nothing (`check-host-pure-import.mjs`), so this order only
 * decides when each module's code is read, never what it does; every step is
 * a module the core loads anyway.
 */
const CORE_IMPORTS = [
  () => import("zod"),
  () => import("./application/index.js"),
  () => import("./git/index.js"),
  () => import("./usage/index.js"),
  () => import("@mako/sessions"),
  () => import("./tools/index.js"),
  () => import("./threads/index.js"),
  // The three largest domains a part at a time, as each lists its own (`<domain>/load.ts`): whole, with the compile
  // cache warm, each still held the loop 60 to 90 ms after `/health` answered.
  ...workspacesLoad,
  ...harnessesLoad,
  ...conversationsLoad,
]

/** How long a call waits for the domain that declares it before it fails. */
const DOMAIN_WAIT_MS = 30_000
/** Long enough for a machine's link, its Thread's first call and its harness's start; past it, routine work goes on. */
const MACHINE_FIRST_START_CAP_MS = 120_000
/**
 * How long a desktop's host holds what its start takes up besides for the first window's desk (`awaitFirstDesk`):
 * past a person-sized core's load and its boot, so a desktop that opens no window holds them back only this long.
 */
const FIRST_DESK_CAP_MS = 10_000

/**
 * One host: its socket, its method table and its domains. The socket listens
 * first, having loaded only the transport; the domains a window uses load
 * right after, and the rest at their first call. A call to a domain that's
 * still loading waits for it. The host keeps no state outside what it builds
 * here, so a test can build one beside another.
 */
export function createHost(config: HostConfig, owner: HostOwner): Host {
  const { environment, fixtureDesk } = config
  // A hold's log line names every piece of work open then; a profile of the next few seconds names the one holding it.
  const profiler = new HeldLoopProfiler({
    windowMs: 10_000,
    restMs: 10 * 60_000,
    report: (slices, ms) => {
      if (!slices.length) return
      const longest = [...slices].sort((a, b) => b.ms - a.ms).slice(0, 3)
      hostWarn("loop", "held loop profiled", {
        windowMs: ms,
        slices: slices.length,
        heldMs: slices.reduce((sum, slice) => sum + slice.ms, 0),
        longest: longest.map((slice) => `${slice.ms} ms: ${[
          slice.frames.map((frame) => `${frame.frame} (${frame.ms})`).join(" < "),
          // What held it outside the host's own code, which named nothing: GC, a native call, Node's or a dependency's.
          slice.outside.length ? `outside: ${slice.outside.map((frame) => `${frame.frame} (${frame.ms})`).join(", ")}` : "",
        ].filter(Boolean).join(" ")}`).join(" | "),
      })
    },
  })
  // A profile's start holds the loop itself, a few hundred milliseconds in a host (`HeldLoopProfiler`): by itself it
  // is taken for a hold of five seconds, where that is nothing beside it; `MAKO_HELD_LOOP_PROFILE=1` takes one for any
  // hold of a second, as it did, for a host being looked into. Every hold still logs the work open at it.
  const loop = new EventLoopWatch({ heldLong: () => profiler.held(), longMs: process.env.MAKO_HELD_LOOP_PROFILE === "1" ? 1_000 : 5_000 })
  const foreground = new Foreground()
  // A person's calls go before background work, which waits between its slices while one is open.
  const interactive = new InteractiveGate()
  const jobs = new HostJobs(loop, foreground)
  // A cloud machine is made for its Thread's first start, which its routine work waits for.
  if (config.machineAgentFd !== undefined) foreground.awaitFirstStart(MACHINE_FIRST_START_CAP_MS)
  if (config.desktopExecutable) foreground.awaitFirstDesk(FIRST_DESK_CAP_MS)
  const subscribed = jobs.demand("a client is subscribed")
  const domains = new HostDomains(hostDomainOptions(), loop)
  const secrets = hostSecretStore(environment, { keyFile: secretKeyFile(environment.userRoot, { env: process.env, cloudMachine: config.machineAgentFd !== undefined }) })
  // What each Thread's agent is given to prove its Session with (`MAKO_SESSION_PROOF`), and what checks it.
  const sessionProofs = new SessionProofs(sessionProofKeyFile(environment.userRoot))
  let web: Awaited<ReturnType<typeof startWebHost>> | undefined
  let machine: MachineRuntime | undefined
  let closing = false
  let socketClosed = false
  /** Whether this start made the socket's folder, which is then its to remove once it's empty. */
  let runtimeDirectoryMade = false
  let stopped: Promise<void> | undefined

  const stopping = new HostStopping()
  stopping.interactive = interactive
  jobs.within((work) => stopping.run(work))
  if (onWindows()) {
    // The programs on the folders Windows' launches search, asked about off the thread now, so a launch finds its
    // verdict kept (`executable-trust.ts`).
    const trust = new ExecutableTrust()
    stopping.trust = trust
    stopping.machine = new WindowsMachine()
    const options = { env: process.env, home: homedir() }
    void trust.warm(windowsFolders(options.env, options.home), pathExtensions(options.env), options)
      .then((count) => hostLog("host", "programs Windows' launches may find checked", { count }), (error: Error) => hostWarn("host", "programs couldn't be checked ahead", { error: error.message }))
  }
  const methods = new HostMethods({
    stopping,
    fixtureDesk,
    route: async (channel, args, here) => core.current()?.route(channel, args, here) ?? { handled: false },
    presentHistory: (value) => core.current()?.presentHistory(value) ?? value,
    breadcrumb: (note) => owner.crashes.breadcrumb(note),
    declaring: (channel) => declaring(channel),
    nothingShownHere: () => core.current() !== undefined && control.started() === undefined,
    knownUnloaded: (channel, args) => (control.started() === undefined ? core.current()?.knownWithoutControl(channel, args) : undefined),
    work: loop,
    interactive,
    held: (channel, args) => machine?.held(channel, args, readOnlyHostCalls),
    cloudMachine: config.machineAgentFd !== undefined,
    // A Session's proof stops proving it once its Thread is archived or gone; before the core loads, no Session runs here.
    proofs: { verify: (session, proof) => sessionProofs.verify(session, proof), live: (session) => core.current()?.sessionLive(session) ?? false },
  })
  // Mako no longer has a terminal. A terminal daemon an earlier build left running stops once its state folder is gone,
  // and ends the shells it held, so removing the folder retires it and the scrollback it kept.
  void rm(join(environment.dataRoot, "terminal"), { recursive: true, force: true })
    .catch((error: Error) => hostWarn("host", "an earlier build's terminal state wasn't removed", { error: error.message }))
  const core: Domain<Core> = domains.declare("core", {
    load: "after-listen",
    covers: CORE,
    open: async () => {
      // A host stopping while the core imports leaves at the next domain: nothing is built until openCore.
      const stillStarting = () => {
        if (closing) throw new Error("The host stopped before its core loaded")
      }
      // Every saved journal's listing, read on worker threads while this thread loads the modules below: listed on it as
      // the conversations opened, the person's 369 journals were the core's longest step once it stopped waiting for
      // the Fins' resume. One that fails is listed there as before.
      // Kept between starts for a build that names itself (a package's stamp, a checkout's build by content).
      const build = environment.build.makoBuild?.id ?? config.development?.build
      const kept = build ? { file: join(environment.dataRoot, "journal-listings.v8"), build } : undefined
      const journals = listJournalsAhead(join(environment.dataRoot, "conversations"), kept).catch((error: Error) => {
        hostWarn("journal", "the journals weren't listed ahead; the conversations list them", { error: error.message })
        return undefined
      })
      for (const load of CORE_IMPORTS) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        stillStarting()
        await load()
      }
      stillStarting()
      const { openCore } = await import("./core.js")
      const opened = await stopping.run(() => openCore({
        config, owner, methods, jobs, foreground, subscribed, secrets, sessionProofs, control, stopping, journals,
        retryMachineWorkspace: () => machine?.retryWorkspace() ?? false,
        refreshMachineCarried: async () => {
          await machine?.refreshCarried()
        },
        reportMachineSessions: () => machine?.reportSessions(),
        machinePassing: (event) => machine?.passing(event),
        machineGitHubPerson: async () => machine?.githubPerson(),
        machineDesktop: async () => machine ? machine.desktop() : { refused: "This host runs no cloud machine to start a desktop on." },
        web: () => web,
        closing: () => closing,
        closeSocket,
        work: loop,
      }))
      return declared(opened, CORE)
    },
  })
  // Browser and computer use, built by the core from what it holds (`Core.openControl`). The desktop app uses it from
  // its first window, so a host that has one loads it once the core has; a host without loads it at its first use,
  // an agent's launch or a call to one of its methods, and holds none of it until then.
  const control: Domain<Control> = domains.declare("control", {
    load: config.desktopExecutable ? "after-listen" : "on-demand",
    covers: ["control"],
    needs: ["core"],
    open: async (reason) => declared(await (await core.load(`control, for ${reason}`)).openControl(), ["control"]),
  })
  const uncovered = [...new Set(hostChannels.flatMap((channel) => {
    const folder = hostChannelDomain(channel)
    return !isClientCall(channel) && (!folder || !domains.covering(folder)) ? [folder ?? channel] : []
  }))]
  if (uncovered.length) throw new Error(`No domain covers ${uncovered.join(", ")}, which declare host methods`)

  /** A domain's methods are all declared once it has loaded. */
  function declared<Service>(service: Service, covers: readonly string[]): Service {
    const missing = methods.undeclared().filter((channel) => covers.includes(hostChannelDomain(channel) ?? ""))
    if (missing.length) throw new Error(`Its methods ${missing.join(", ")} aren't declared`)
    return service
  }

  async function declaring(channel: HostChannel): Promise<void> {
    const folder = hostChannelDomain(channel)
    const name = folder ? domains.covering(folder) : undefined
    if (!name) throw new Error(`No domain declares ${channel}`)
    let timer: ReturnType<typeof setTimeout> | undefined
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Mako's ${name} domain is still loading after ${DOMAIN_WAIT_MS / 1000} s`)), DOMAIN_WAIT_MS)
      timer.unref()
    })
    try {
      await Promise.race([domains.load(name, channel), limit])
    } finally {
      clearTimeout(timer)
    }
  }

  function closeSocket(): void {
    if (socketClosed) return
    socketClosed = true
    web?.close()
    // What this host put in its runtime directory goes with it, and the directory when it is the host's own and
    // empty: leaving them behind is how fifty piled up in the temp folder. Leases a live launcher holds stay for the
    // profile's next host, and so does anything else in a folder the socket was merely named in.
    try {
      if (config.pipe) retractHostPipe(config.runtimeDirectory, runtimeIdentity(config.environment.dataRoot), config.pipe)
      removeRuntimeDirectory(config.runtimeDirectory, {
        files: config.pipe ? [] : [config.socket],
        own: runtimeDirectoryMade || config.runtimeDirectory === runtimeLocation(config.environment.dataRoot).directory,
      })
    } catch {
      /* best effort */
    }
  }

  async function start(): Promise<void> {
    domains.accountModules()
    // Only on a cloud machine, whose agent started this host: loaded there alone.
    if (config.machineAgentFd !== undefined) {
      const { MachineRuntime, machineAgentChannel } = await (await import("./usage/index.js")).loadMachineRuntime()
      machine = new MachineRuntime({
        agent: machineAgentChannel(config.machineAgentFd),
        signedFiles: async (request) => (await core.load("a file preview")).signedFile(request),
        profileHost: config.launchProfile === true,
        invoke: (channel, args, client, history, correlationId) => methods.invoke(channel, args, client, history, correlationId),
        version: environment.version,
        build: runtimeBuild(environment),
        dataRoot: environment.dataRoot,
        installSignIns: async (signIns, secrets, accounts, wanted) => (await core.load("the machine's sign-ins")).installCloudSignIns(signIns, { home: homedir(), secrets }, accounts, wanted),
        openWorkspace: async (path, folder) => (await core.load("the machine's workspace")).openMachineWorkspace(path, folder),
        carriedFiles: (files) => void core.load("the machine's carried files").then((loaded) => loaded.machineCarriedFiles(files)),
        workspaceFailed: (problem, reason) => void core.load("the machine's workspace").then((loaded) => loaded.machineWorkspaceFailed(problem, reason)),
        prepareFolder: async (path, setup) => (await core.load("prepare a base's folder")).prepareFolder(path, setup),
        refresh: async (path, why) => (await core.load("refresh the workspace")).refreshMachine(path, why),
        prefetchStart: async (harness) => (await core.load("run a start ahead")).prefetchStart(harness),
        prefetchSignedIn: async (harness) => (await core.load("run a start's sign-in stage ahead")).prefetchSignedIn(harness),
        work: () => core.current()?.work() ?? [],
        // The core's publisher, once it's loaded: events reach it through the core's own tap.
        sessions: {
          report: (current) => core.current()?.sessions.report(current),
          linked: (current) => {
            const loaded = core.current()
            if (loaded) loaded.sessions.linked(current)
            else void core.load("the machine's Session publisher").then(() => {
              // Enrolment can beat the lazy core. Once ready, use the runtime's link then, never a captured old one.
              machine?.reportSessions()
            }).catch((error: Error) => hostWarn("machine", "the Session publisher did not load", { error: error.message }))
          },
          watch: (link, conversations, after, forms) => core.current()?.sessions.watch(link, conversations, after, forms),
        },
        media: () => core.current()?.media,
        linked: async (link) => (await core.load("the machine's link")).machineLinked(link),
        // Before the core loads, no preferences request was made that a pause could have lost.
        resumed: () => core.current()?.machineResumed(),
        restore: async (link, generation) => (await core.load("restore the Thread's save")).restoreMachineSave(link, generation),
        // Once the core has loaded; before then nothing works, so there's nothing to save.
        saves: {
          working: (busy) => core.current()?.machineSaves?.working(busy),
          settle: async (why) => core.current()?.machineSaves?.settle(why),
        },
        artifacts: () => core.current()?.machineArtifacts?.state(),
      })
    }
    const peers = new SocketPeers()
    web = await listen(config, methods, fixtureDesk ? undefined : secrets.handover, { domains, jobs, subscribed, loop }, {
      outlet: machine && ((channel, event) => machine?.event(channel, event)),
      madeDirectory: () => { runtimeDirectoryMade = true },
      // The first window's desk is answered once its boot has left the host, not once it's made: written beside the
      // work the start held back, a person-sized boot took 1.3–2.1 s more to reach the desktop.
      answered: (channel) => { if (channel === "mako:boot") foreground.deskBooted() },
      peerGate: async (socket, channel, args) => {
        if (!peerMatters(channel)) return
        // Before the core has loaded no harness runs here, so no caller is a Thread's agent of this host; and while
        // every harness that runs is on full access outside an API run, none would be refused. Either way the caller
        // isn't read: that's an `lsof` of every socket of the person's, ~100 ms per new connection.
        const loaded = core.current()
        if (!loaded?.anyLimitedAgent()) return
        const peer = await peers.of(socket)
        if (!peer) return
        const refusal = peerRefusal(channel, args, loaded.peerAgents(peer.lineage), (session) => loaded.conversationOfSession(session))
        if (!refusal) return
        hostWarn("socket", "refused a call from a Thread's agent", { channel, pid: peer.pid })
        throw new Error(refusal)
      },
      file: async (request, client) => {
        const done = loop.begin("a file preview")
        try {
          return await (await core.load("a file preview")).file(request, client)
        } finally {
          done()
        }
      },
      disconnected: (client) => core.current()?.disconnected(client),
      desktop: (request, response) => {
        void core.load("the desktop channel").then((loaded) => loaded.desktop(request, response), () => {
          if (!response.headersSent) response.writeHead(503).end()
        })
      },
    })
    trace("host listening")
    machine?.start()
    if (machine) void warmMachine(machine)
    if (environment.profile) watchProfileHostIdle()
    void domains.afterListen().catch((error: Error) => {
      if (closing) return
      console.error(`Mako's host couldn't start: ${error.message}`)
      void owner.lifecycle.stop({ kind: "failed", error: error.stack ?? error.message })
    })
  }

  /**
   * A cloud machine loads what every start loads, then tells its agent, which only then calls the host ready: so the
   * machine image's snapshot, taken once it's ready, and every machine made from it wake warm.
   */
  async function warmMachine(runtime: MachineRuntime): Promise<void> {
    const began = performance.now()
    try {
      const loaded = await (await core.load("warm the machine")).warm()
      runtime.warmed(Math.round(performance.now() - began), loaded)
    } catch (error) {
      hostWarn("machine", "the machine didn't warm; it starts cold", { error: error instanceof Error ? error.message : String(error) })
      runtime.warmed(Math.round(performance.now() - began), [])
    }
  }

  async function stop(): Promise<void> {
    closing = true
    machine?.stop()
    try {
      // A core still loading is stopped once it has, so nothing it starts outlives the host.
      const loaded = await core.started()?.catch(() => undefined)
      if (loaded) return await loaded.stop()
      jobs.stop()
      const drained = methods.close()
      closeSocket()
      await stopping.stop()
      await drained
      hostLog("lifecycle", "stopped")
    } finally {
      loop.stop()
      profiler.stop()
    }
  }

  /**
   * A profile host (dev, sandbox, test) stops itself soon after nothing holds
   * it: no client, no launcher lease, no work. The installed app's host on the
   * default profile never does: it is the product and outlives every window.
   * What holds it is logged whenever that changes, so a host that stays up says
   * why.
   */
  function watchProfileHostIdle(): void {
    let leases = 0
    let held: string | null = null
    const holds = () => {
      const clients = web?.clients().length ?? 0
      const loaded = core.current()
      const reasons = [
        !owner.lifecycle.running() && "stopping",
        !loaded && "starting",
        loaded?.lifecycleBlocked() && "lifecycle blocked",
        loaded?.activeWork() && "active work",
        loaded?.deskBrowsing() && "an agent's desk browser",
        clients > 0 && `${clients} client${clients === 1 ? "" : "s"}`,
        leases > 0 && `${leases} launcher lease${leases === 1 ? "" : "s"}`,
      ].filter(Boolean)
      const now = reasons.join(", ") || "nothing"
      if (now !== held) {
        held = now
        hostLog("lifecycle", "idle watch", { holds: now })
      }
      return reasons.length > 0
    }
    const idle = new IdleShutdown({
      idleMs: PROFILE_HOST_IDLE_MS,
      now: () => Date.now(),
      busy: holds,
      quit: () => {
        hostLog("lifecycle", "idle; stopping", { profile: environment.profile, idleSeconds: PROFILE_HOST_IDLE_MS / 1000 })
        void owner.lifecycle.stop({ kind: "idle" })
      },
    })
    jobs.every("profile host idle watch", 5_000, async () => {
      leases = (await activeHostLeases(config.runtimeDirectory)).length
      idle.tick()
    })
  }

  return {
    start,
    stop: () => (stopped ??= stop()),
    methods,
    jobs,
    domains,
    loop,
  }
}

const trace = (stage: string) => {
  if (process.env.MAKO_RUNTIME_TRACE === "1") console.info("[mako-runtime]", stage)
}

interface ListenHandlers {
  file(request: Request, client?: string): Promise<Response>
  disconnected(client: string): void
  desktop: Parameters<typeof startWebHost>[7]
  outlet?: Parameters<typeof startWebHost>[10]
  peerGate?: Parameters<typeof startWebHost>[13]
  answered?: Parameters<typeof startWebHost>[14]
  /** The socket's folder wasn't there and this start made it. */
  madeDirectory(): void
}

interface ListenParts {
  domains: HostDomains
  jobs: HostJobs
  subscribed: JobDemand
  loop: EventLoopWatch
}

/**
 * The private socket every client reaches this host on, once a stale one is
 * cleared away. Each event it sends keeps the event loop watched a moment,
 * since that's when an agent's output is decoded and drawn.
 */
async function listen(config: HostConfig, methods: HostMethods, handover: SecretKeyHandover | undefined, { domains, jobs, subscribed, loop }: ListenParts, handlers: ListenHandlers) {
  const { socket, environment, pipe } = config
  // On Windows the pipe's name is this start's own and nothing is there before it: its folder holds what's published.
  if (pipe) {
    // Mako's own folder first, which every Windows pipe's publication sits in, then this host's.
    await ensurePrivateDirectory(makoLocalFolder(), "Mako")
    await ensurePrivateDirectory(config.runtimeDirectory, "Mako host")
    // Where each task's Local Control keeps its session file, with its pipe's secret.
    await ensurePrivateDirectory(join(makoLocalFolder(), "control"), "Local Control")
  }
  else if (await mkdir(dirname(socket), { recursive: true, mode: 0o700 })) handlers.madeDirectory()
  const stale = pipe ? null : await lstat(socket).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  if (stale) {
    if (!stale.isSocket() || (process.getuid && stale.uid !== process.getuid()) || (await runtimeInfo(socket)))
      throw new Error("The shared host socket is already owned")
    await unlink(socket)
  }
  const runtime: RuntimeInfo = {
    protocol: RUNTIME_PROTOCOL,
    instanceId: crypto.randomUUID(),
    storageScope: basename(config.runtimeDirectory),
    pid: process.pid,
    version: environment.version,
    devBuild: config.development?.build,
    methods: socketCalls(hostChannels),
    previewSizing: true,
    previewHeld: true,
    previewPages: true,
    ...(previewFramesSocket(config.socket) && { previewFrames: true as const }),
  }
  if (config.fixtureDesk) runtime.fixture = true
  // A development host its launcher didn't hand its build to hashes it once its domains have loaded: read before it
  // listened, the whole build (tens of MB) was 1.9 s of a throwaway host's 3.5 s start. Health says it from then on.
  if (config.development && runtime.devBuild === undefined) {
    const { appRoot } = config.environment
    void domains.afterListen().then(() => devHostBuildLater(appRoot)).then(
      (build) => { runtime.devBuild = build },
      (error: Error) => hostWarn("host", "this development host's build wasn't hashed", { error: error.message }),
    )
  }
  const web = await startWebHost(
    socket,
    (channel, args, client, history, correlationId, socket) => methods.invoke(channel, args, client, history, correlationId, socket),
    handlers.file,
    handlers.disconnected,
    () => ({ ...runtime, domains: domains.snapshot(), jobs: jobs.list(), eventLoop: loop.snapshot() }),
    (args, client) => methods.invokePreview(args, client),
    handover,
    handlers.desktop,
    jobs,
    subscribed,
    handlers.outlet,
    (channel, args, client) => methods.invokeVideo(channel, args, client),
    pipe?.proof,
    handlers.peerGate,
    handlers.answered
  )
  // Clients find this start's pipe, and its secret, only now that it listens; a launcher waiting reads it next.
  if (pipe) publishHostPipe(config.runtimeDirectory, pipe)
  return {
    ...web,
    event: (...args: Parameters<typeof web.event>) => {
      loop.touch()
      web.event(...args)
    },
    conversationEvent: (...args: Parameters<typeof web.conversationEvent>) => {
      loop.touch()
      web.conversationEvent(...args)
    },
  }
}
