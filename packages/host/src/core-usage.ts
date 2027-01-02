import { machineUsagePath } from "@mako/protocol/account-usage"
import { worktreeCheckout } from "./contracts/thread-worktrees.js"
import { closedFinished } from "./contracts/agents.js"
import { join } from "node:path"
import { readPower } from "./base/power.js"
import { ThreadIdSchema, type ThreadId } from "./contracts/thread-identity.js"
import { hostLog, hostWarn } from "./base/host-log.js"
import { HostWarmer, PinnedBuilds, warmPieces } from "./harnesses/index.js"
import { WatchReadings, threadArchived, sessionRetentionDays } from "./workspaces/index.js"
import { type MachineGatewayLink, declareUsageMethods, declareStorageMethods, declareFootprintMethods, LeftoverFiles, MakoStorage, ColdRecords, RecordRepacks, UpdateBuildCopies, UsageDigestUpload, digestFollowsReadings } from "./usage/index.js"
import { PreferenceStore, FinDefaultsStore } from "./harnesses/index.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import type { ThreadStore } from "./threads/index.js"
import type { Control } from "./control/index.js"
import { installedReading, JournalBackups } from "./conversations/index.js"
import { declareToolMethods } from "./tools/index.js"
import { Updates } from "./application/index.js"
import { localWords } from "@mako/protocol/computer-words"
import type { CoreShell, LateParts } from "./core-parts.js"
import type { Domain } from "./base/host-domains.js"
import type { Harnesses, ProviderHost } from "./harnesses/index.js"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { MachineCapability } from "./base/machine.js"
import type { SessionPublication, ThreadCatalog, Threads } from "./threads/index.js"
import type { Tools } from "./tools/index.js"
import type { Workspaces } from "./workspaces/index.js"

/** What usage, storage and the harnesses' own copies read of the core. */
interface UsageParts {
  providerHost: ProviderHost
  finDefaults: FinDefaultsStore
  environment: HostEnvironment
  late: LateParts
  shell: CoreShell
  methods: HostMethods
  tools: Tools
  control: Domain<Control>
  workspace: () => Promise<string>
  machine: MachineCapability
  fixtureDesk: boolean
  preferences: PreferenceStore
  config: HostConfig
  machineLink: () => MachineGatewayLink | null
  preferenceListeners: Set<() => void>
  emit: (event: HostEvent, client?: string) => void
  harnesses: Harnesses
  workspaces: Workspaces
  catalog: ThreadCatalog
  store: ThreadStore | null
  enrollment: () => string | undefined
  deviceInventory: boolean
  publicationOwner: () => string | undefined
  threads: Threads
  publication: () => SessionPublication
  records: string
  appUpdates: Updates
  watchReadings: WatchReadings
  pinnedBuilds: PinnedBuilds | undefined
}

/**
 * What this host spends and keeps: the warm-up of a first launch, tool and usage methods, the usage digest the account
 * reads, cold Threads' records and journal backups sent to the account, the storage it cleans, and the harnesses' own
 * copies that launches run.
 */
export function openUsage({ providerHost, finDefaults, environment, late, shell, methods, tools, control, workspace, machine, fixtureDesk, preferences, config, machineLink, preferenceListeners, emit, harnesses, workspaces, catalog, store, enrollment, deviceInventory, publicationOwner, threads, publication, records, appUpdates, watchReadings, pinnedBuilds }: UsageParts) {
  // What a first launch loads into the host, loaded once nobody waits on a start: for the harnesses used on this
  // device, and never a harness's own process (`host-warmup.ts`).
  const warmer = new HostWarmer(() => warmPieces({
    drivers: providerHost.liveDrivers.list(),
    used: Object.keys(finDefaults.reading().used),
    cwd: environment.appRoot,
    shared: [{ name: "Mako's MCP servers", load: async () => late.agentServers?.warm() }],
  }), { busy: () => shell.foreground.busy, idle: () => shell.foreground.idle(), stopped: () => shell.stopping.signal.aborted })
  const warmLaunch = (why: string) => void warmer.warm(why).catch((error: Error) => hostWarn("warmup", "a first launch's loads weren't made ahead", { error: error.message }))
  declareToolMethods(methods, { tools, control: (reason) => control.load(reason), workspace, dataRoot: environment.dataRoot, machine, warmLaunch: () => warmLaunch("a new conversation's first message is being written") })
  const usage = declareUsageMethods(methods, {
    dataRoot: environment.dataRoot,
    userRoot: environment.userRoot,
    worker: new URL("./usage-worker.js", import.meta.url),
    strictStores: fixtureDesk,
    prices: () => preferences.value("usage.prices"),
  })
  // What this place spent, told to the account so every device shows every place: a cloud machine on its credential.
  const usageDigest = new UsageDigestUpload({
    read: usage.read,
    limits: () => [],
    scopedLimits: (now) => config.machineAgentFd === undefined ? providerHost.accounts.usage.scoped.held(now) : [],
    destination: () => {
      if (config.machineAgentFd === undefined) return late.cloud?.usageDestination?.()
      const linked = machineLink()
      if (!linked) return undefined
      return {
        name: "Cloud machine",
        since: 0,
        send: async (digest) => {
          const response = await fetch(new URL(machineUsagePath(linked.machine), linked.gatewayUrl), {
            method: "PUT",
            headers: { authorization: `Bearer ${linked.credential}`, "content-type": "application/json" },
            body: JSON.stringify(digest),
            redirect: "error",
            signal: AbortSignal.timeout(15_000),
          })
          if (response.status === 404) return "unserved"
          if (!response.ok) throw new Error(`The account answered ${response.status}`)
          return "sent"
        },
      }
    },
    log: (message, fields) => hostLog("usage", message, fields),
  })
  // A price of the person's own changes what this place's figures say: the account hears them again once it settles.
  let pricesSaid = JSON.stringify(preferences.value("usage.prices") ?? null)
  preferenceListeners.add(() => {
    const said = JSON.stringify(preferences.value("usage.prices") ?? null)
    if (said === pricesSaid) return
    pricesSaid = said
    usageDigest.spent()
  })
  late.usageDigest = usageDigest
  if (config.machineAgentFd === undefined) late.cloud?.onThreadListings?.((notice) => {
    if (notice === "account-changed") {
      usageDigest.changed()
      emit({ type: "apex-rules" })
    }
    if (notice === "linked") usageDigest.linked()
  })
  // While another device shows the account's usage, what this host reads reaches the account within seconds, and a
  // round read for its look at once.
  providerHost.accounts.usage.scoped.onLoss = () => usageDigest.soon()
  digestFollowsReadings(usageDigest, { onChange: (listener) => providerHost.accounts.usage.onChange(listener), onShownRound: (listener) => providerHost.accounts.onShownRound(listener) }, harnesses.usageViewers)
  const hotDays = sessionRetentionDays(workspaces.retention)
  // Only an enrolled desktop can verify its quiet Sessions for local cleanup.
  const coldRecords = fixtureDesk || config.machineAgentFd !== undefined ? null : new ColdRecords({
    unavailable: async () => {
      const blocked = late.cloud?.cloudBlocked ? await late.cloud.cloudBlocked().catch(() => "signed-out" as const) : "signed-out"
      return blocked === "no-cloud" ? "Cold Threads' records go to your Mako cloud on the cloud plan." : blocked ? localWords("This Mac isn't signed in to the Mako cloud.") : undefined
    },
    hotDays,
    sessions: () => catalog.retentionRows().map(ref => ({
      harness: ref.harness, path: ref.path, thread: ref.threadId, nativeId: ref.nativeId, updatedAt: ref.updatedAt,
      archived: !!((ref.archived && !ref.cold) || ref.copyOnly || ref.nativeArchived),
    })),
    quietAt: (thread) => {
      const id = ThreadIdSchema.safeParse(thread)
      if (!id.success || !store) return undefined
      // A harness's own Session, which no conversation of Mako's is in: quiet since its harness last wrote it.
      if (!(store.threadConversations([id.data]).get(id.data) ?? []).flat().length) return null
      return late.conversations?.scratchQuietSince(id.data)
    },
    leadsOpenFins: (thread) => store?.edges().children(thread).some((edge) => edge.closedAt === undefined) ?? false,
    // Another app working it or waiting on its person; one merely open holds nothing back.
    running: (path) => { const status = catalog.activityFor(path)?.status; return status === "active" || status === "needs-input" },
    title: (thread) => { const id = ThreadIdSchema.safeParse(thread); return id.success ? store?.thread(id.data)?.title : undefined },
    installed: harness => installedReading(harnesses.updates.restoreRuntime(harness)),
    evict: (sessions, evict) => catalog.evictCold(sessions, evict),
    stateFile: join(environment.dataRoot, "cold-records.json"),
  })
  // Spread recovery checks over time. Avoid large reads on battery or during a power-saving session.
  if (coldRecords) shell.jobs.every("take cold Threads' records to the account", 2 * 60_000, async () => {
    if (!coldRecords.due() || !catalog.ready() || !enrollment()) return
    const power = await readPower()
    if (!power.lowPower && !power.onBattery) await coldRecords.run()
  }, { firstAfterMs: 2 * 60_000 })
  // Closed journals go to the account, so a journal lost here comes back (`docs/cold-journal-safety.md`); none is pruned.
  const journalBackups = !deviceInventory ? null : new JournalBackups({
    root: join(environment.dataRoot, "conversations"),
    stateFile: join(environment.dataRoot, "journal-backups.json"),
    owned: () => enrollment() && publicationOwner() && threads.store ? publication().conversations : undefined,
    open: (id) => late.conversations?.live.loaded(id) ?? true,
    link: async () => {
      const cloud = late.cloud
      const blocked = cloud?.cloudBlocked ? await cloud.cloudBlocked().catch(() => "signed-out" as const) : "signed-out"
      if (!cloud || blocked) return { off: blocked || "signed-out" }
      const device = await cloud.deviceId()
      if (!device) return { off: "signed-out" }
      const { id, base, authorization } = await cloud.deviceOriginals(device)
      return { id, base, authorization }
    },
  })
  if (journalBackups) {
    shell.stopping.signal.addEventListener("abort", () => journalBackups.stop(), { once: true })
    shell.jobs.every("back up closed journals to the account", 15 * 60_000, async () => {
      if (!catalog.ready() || !enrollment()) return
      const power = await readPower()
      if (!power.lowPower && !power.onBattery) await journalBackups.pass()
    }, { firstAfterMs: 5 * 60_000 })
  }
  const storageRoots = [environment.userRoot, environment.dataRoot]
  const makoCollectors = [new RecordRepacks(records), new LeftoverFiles(storageRoots), new UpdateBuildCopies((idleMs) => appUpdates.pruneIdleCopies(idleMs))]
  /**
   * A Thread whose sessions a collector may take out of their harness's store once Mako's records hold them: archived,
   * a Fin closed as finished, or finished; the session comes back from the records with its next message.
   */
  const endedThread = (thread: ThreadId) => store !== null &&
    (threadArchived(store, late.archivedHere, thread) || closedFinished(store.edges().of(thread)) || late.conversations?.finishedThreadAt(thread) !== undefined)
  const storage = new MakoStorage({
    roots: storageRoots,
    tidy: workspaces.tidyStorage,
    collectors: () => [...harnesses.host.storage.list(), ...makoCollectors],
    context: {
      hotDays,
      ended: (provider) => !store ? [] : catalog.list().flatMap((ref) => {
        if (ref.harness !== provider || ref.archived || ref.copyOnly) return []
        const thread = store.placedThread(ref)
        return thread !== undefined && endedThread(thread) ? [{ nativeId: ref.nativeId, path: ref.path }] : []
      }),
      hold: (path) => catalog.hold(path),
    },
    // Each store judges its own folders; the fixture desk's workspaces have none.
    // Cold records go before the cold tier's worktrees, under one store: they own their items (`ColdRecords.owns`).
    reclaimers: () => [workspaces.scratch, workspaces.threadData, workspaces.appData, workspaces.retention, late.conversations?.snapshotBudget, coldRecords, workspaces.cold]
      .filter((reclaimer) => reclaimer !== null && reclaimer !== undefined),
    relationships: () => {
      const edges = store?.edges()
      const checkouts = new Map<string, string | undefined>()
      for (const row of store?.worktrees() ?? []) {
        for (const path of [row.path, worktreeCheckout(row)]) {
          const shared = checkouts.has(path) && checkouts.get(path) !== row.thread
          checkouts.set(path, shared ? undefined : row.thread)
        }
      }
      return {
        checkout: path => checkouts.get(path),
        parent: thread => edges?.of(thread)?.parent,
        title: thread => {
          const id = ThreadIdSchema.safeParse(thread)
          return id.success ? store?.thread(id.data)?.title : undefined
        },
      }
    },
    budgetFile: join(environment.userRoot, "storage-budget.json"),
    scratch: () => workspaces.scratch?.budgetReport(),
    threads: async () => await workspaces.footprints?.list() ?? [],
    noticesFile: join(environment.userRoot, "storage-notices.json"),
    emit,
  })
  // The fixture desk writes no store and stands in for no one's disk.
  if (!fixtureDesk) storage.schedule(shell.jobs)
  declareStorageMethods(methods, storage, workspaces.doneBuilds)
  declareFootprintMethods(methods, () => ({ watching: watchReadings.reading(), rescans: late.attribution?.rescans() ?? null, journalWriter: late.attribution?.writerMemory(), attributionFailure: late.attribution?.failure() }))
  // Every launch runs Mako's own copy, its vendor's updater off; a start gets it ready first: at once when it's in place,
  // else after the download under way, else after one it begins (`RuntimeUpdates.ready`), so a start never finds no
  // copy and the harness counts as startable while its copy comes (`LiveDrivers.startable`). On the Mac and on a cloud
  // machine alike: a machine runs what a Mac on the same release runs.
  if (pinnedBuilds) harnesses.host.liveDrivers.fetchOwnCopies((provider) => harnesses.updates.fetchesOwnCopy(provider), (provider) => pinnedBuilds.hold(provider))
  harnesses.host.accounts.launchOwnCopies(async (provider, env, starting) => {
    if (!pinnedBuilds) return env
    if (starting) await harnesses.updates.ready(provider)
    return pinnedBuilds.launch(provider, env, starting, harnesses.host.updateSources.get(provider)?.pinned?.environment)
  })
  return { journalBackups, warmLaunch, usageDigest, usage }
}
