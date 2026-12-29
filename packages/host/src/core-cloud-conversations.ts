import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { VariableValues } from "./base/variable-values.js"
import { SessionIdSchema } from "./contracts/thread-identity.js"
import { threadArchiveKey } from "./contracts/thread-lifecycle.js"
import { hostWarn } from "./base/host-log.js"
import { WorkspaceClients, CloudCarriedFiles, CloudGlobalInstructions, ElsewhereBoards } from "./workspaces/index.js"
import { harnessCloud, harnessLabel } from "./harnesses/index.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { doneEndsAtWork, ThreadIndex } from "./threads/index.js"
import { SyncRecorder } from "./contracts/sync-readings.js"
import { CloudConversations, CloudStartPlans, declareThreadListMethods, folderRepository, ReportWindow, SessionUploads, CloudTurnOnFollower, declareTurnOnMethods, TURN_ON_POLL_MS, type Conversations, keptSessions, searchThreadIndex } from "./conversations/index.js"
import type { CoreShell, LateParts } from "./core-parts.js"
import type { DeviceTrustParts } from "./control/load.js"
import type { Git } from "@mako/git"
import type { Harnesses, ProviderHost } from "./harnesses/index.js"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { HostTelemetry } from "./usage/index.js"
import type { ThreadCatalog, Threads } from "./threads/index.js"
import type { WebHost } from "./core-parts.js"

/** How long after the core opens the Thread index starts reading: its first look stays out of the window's first answers. */
const THREAD_INDEX_START_MS = 3_000

/** What the cloud's conversations, turning the cloud on and the Thread index read of the core. */
interface CloudConversationsParts {
  git: Git
  late: LateParts
  environment: HostEnvironment
  fixtureDesk: boolean
  config: HostConfig
  emit: (event: HostEvent, client?: string) => void
  variableValues: VariableValues
  deviceTrust: DeviceTrustParts | undefined
  staged: string
  providerHost: ProviderHost
  syncReadings: SyncRecorder
  telemetry: HostTelemetry
  shell: CoreShell
  web: () => WebHost | undefined
  conversationsOpened: Promise<Conversations>
  carriedFiles: CloudCarriedFiles | undefined
  globalInstructions: CloudGlobalInstructions | undefined
  workspaceClients: WorkspaceClients
  threads: Threads
  catalog: ThreadCatalog
  reportWindow: () => ReportWindow
  methods: HostMethods
  harnesses: Harnesses
  uploads: SessionUploads | undefined
}

/**
 * The conversations a person's own Mac runs in the cloud (`CloudConversations`), the account's archived cloud Threads
 * told to every window, the boards of Threads elsewhere, turning the cloud on, and the index of every Thread at any age.
 */
export function openCloudConversations({ git, late, environment, fixtureDesk, config, emit, variableValues, deviceTrust, staged, providerHost, syncReadings, telemetry, shell, web, conversationsOpened, carriedFiles, globalInstructions, workspaceClients, threads, catalog, reportWindow, methods, harnesses, uploads }: CloudConversationsParts) {
  // What a cloud start of a folder starts from and leaves here, read as Cloud is chosen beside the composer.
  const cloudStartPlans = new CloudStartPlans({ git, access: async (url) => late.cloud?.githubAccess?.(url) })
  /** What this Mac last kept in the account of each Thread (`CloudCheckpoints`). */
  const checkpointsFile = join(environment.dataRoot, "cloud", "checkpoints.json")
  // A cloud machine runs its conversations itself; only a person's own Mac starts them on one.
  const cloudConversations: CloudConversations | undefined = fixtureDesk || config.machineAgentFd !== undefined
    ? undefined
    : new CloudConversations({
        savedWorktreeChanged: () => emit({ type: "saved-worktree-changed" }),
        // A Fin there whose machine a passive look found asleep is asked how it stands, now that it's up.
        heardAwake: (threadId) => late.conversations?.agents?.cloudThreadAwake(threadId),
        holdsWorktreeValue: bytes => (variableValues.redaction()?.mask(bytes) ?? bytes) !== bytes,
        workspaceKnown: (account, local) => !!late.conversations && deviceTrust?.trust.workspaceKnown(account, local) === true,
        workspaceGrant: (source, local) => deviceTrust?.access.elsewhere()
          ? deviceTrust.trust.workspaceGrant(source.account, local, source.device, source.thread) : undefined,
        signWorkspace: async (device, call) => deviceTrust?.trust.callerAuth(device, call),
        staged,
        account: () => late.cloud,
        harnessCloud: {
          of: (harness) => harnessCloud(providerHost, harness),
          label: (harness) => harnessLabel(providerHost, harness),
          order: () => providerHost.harnesses.list().map((harness) => harness.provider),
        },
        readings: syncReadings,
        liveLag: (heard) => telemetry.liveLag(heard),
        file: join(environment.dataRoot, "cloud", "conversations.json"),
        peerFolder: join(environment.dataRoot, "cloud"),
        emit: (event) => {
          if (!shell.closing()) web()?.conversationEvent(event)
        },
        repositoryOf: (cwd) => folderRepository(git, cwd),
        folderSource: async (folder) => (late.conversations ?? await conversationsOpened).folderSource(folder),
        projectIdentity: async (folder) => (late.conversations ?? await conversationsOpened).projectIdentities.identity(folder),
        startPlan: (folder) => cloudStartPlans.plan(folder),
        capture: async (folder) => {
          const scratch = await mkdtemp(join(tmpdir(), "mako-bring-"))
          const done = () => rm(scratch, { recursive: true, force: true })
          try {
            const { checkpoint, file } = await cloudStartPlans.capture(folder, scratch)
            return { checkpoint, file, done }
          } catch (error) {
            await done()
            throw error
          }
        },
        carried: async (folder, why, repository) => {
          const [revision] = await Promise.all([carriedFiles?.revision(folder, why, repository), globalInstructions?.sync(why)])
          return revision
        },
        // Every tab showing that conversation's folder reads its Git again, on the machine.
        changed: (conversationId) => {
          for (const tab of workspaceClients.everyTab()) tab.elsewhereChanged(conversationId)
        },
        turnEnded: (conversationId, threadId) => {
          late.cloudFollow?.turnEnded(threadId)
          void late.automations?.turnEnded(conversationId)
        },
        // Work that starts in a Done Thread ends its Done here too, wherever the Thread runs: every place is equal.
        workStarted: (_conversationId, threadId, carrier) => doneEndsAtWork({ store: threads.store, emit }, threadId, carrier),
        threads: () => threads.store ?? undefined,
        returning: (cloudThread) => late.cloudReturns?.returning(cloudThread),
        peerHistory: () => late.peerHistory?.(),
        hasJournal: id => !!late.conversations?.live.session(id),
        keepsNative: (harness, nativeId, folder) => catalog.keepsNative(harness, nativeId, folder),
        continued: (session, generation, listed) => late.awayNotes?.continued(session, generation, listed),
        ownerChecked: (outcome) => {
          // Not heard: this Mac may have been quiet to its account all the while, which may have continued any Thread it
          // keeps a cloud checkpoint of. Those Sessions wait for its word with no timer, as after a crash, before what
          // the check held runs here; the person can still run one here.
          if (outcome === "gave-up") late.awayNotes?.hold(keptSessions(checkpointsFile))
          late.conversations?.live.moves.ownerChecked()
          late.conversations?.live.workspaceSettled()
          // Sessions a going-away named, which the account may have continued: whose they are is asked now, never given up on.
          // The account's link checked again is this Mac back.
          late.awayNotes?.back("link")
          void late.awayNotes?.ask()
          // Turns paused as this Mac went off, for a Thread still here, go on now (`CloudMoves.unpark`).
          void late.cloudMoves?.unpark().catch((error: Error) => hostWarn("moves", "turns paused as this Mac went off couldn't go on yet", { error: error.message }))
        },
        // A message that waited in the account for one of this Mac's Sessions while it was off: sent here now, under
        // its own ID, through the same call a window's send makes, so it runs once however often it's heard.
        takeWaiting: async (message, claim, guard) => {
          const store = threads.store
          const live = late.conversations?.live
          if (!store || !live || !catalog.ready()) return "later"
          const session = SessionIdSchema.safeParse(message.session)
          if (!session.success) return "not-mine"
          const owns = () => {
            const execution = store.execution(session.data)
            const place = store.journalPlacement(message.conversation)
            return guard.current() && execution?.state === "here" && execution.generation === guard.generation &&
              place?.session === session.data && place.thread === guard.thread
          }
          // Materialize a terminal Session before claiming, so even a lost grant has a local journal to check.
          if (!live.listedOne(message.conversation)) {
            if (guard.recovering || !guard.current()) return "not-mine"
            const ref = reportWindow().rows.find(row => row.sessionId === message.session)
            if (!ref) return "not-mine"
            await methods.invoke("mako:live-capture", [message.conversation, ref.path])
          }
          if (!owns()) return "not-mine"
          const receipt = live.waitingReceipt(message, guard.recovering)
          if (receipt === "recorded") return "recorded"
          if (receipt !== "missing" || guard.recovering) return "not-mine"
          if (!(await claim())) return "refused"
          if (!owns()) return "not-mine"
          const target = live.session(message.conversation)
          if (!target) return "not-mine"
          // Recheck placement in the admission turn, after launch settings and any earlier sends have settled.
          return live.admitInOrder(message.conversation, harnesses.profiles.resolveLaunch(target.harness, target.cwd, undefined), tuning => {
            if (!owns()) return "not-mine" as const
            const existing = live.waitingReceipt(message, false)
            if (existing === "recorded") return "recorded" as const
            if (existing === "conflict") return "not-mine" as const
            live.submit(message.conversation, message.id, message.text, [], tuning, undefined, message.displayText)
            if (live.waitingReceipt(message, false) !== "recorded") throw new Error("The waiting message needs a journal receipt.")
            return "taken" as const
          })
        },
        // Another device's Session while that device is off: read from the copy it keeps in the account.
        copies: {
          page: async (device, harness, nativeId, before, limit, demand) => {
            const cloud = late.cloud
            if (!cloud) return null
            const enrollment = cloud.sessionEnrollment?.()
            const link = await cloud.deviceRecords(device)
            if (cloud !== late.cloud || enrollment !== cloud.sessionEnrollment?.()) return null
            return catalog.copyPage(demand ? { ...link, id: demand.scope } : link, harness, nativeId, before, limit, demand?.minimum)
          },
        },
        archivedChanged: (account, archived) => {
          late.accountArchived = { account, archived }
          late.archivedKeys?.()
        },
        turnOnChanged: () => void late.turnOn?.changed(),
      })
  // The keys those Threads' Sessions are archived by here. Until the account's list is read this run, and while the
  // catalog can't yet say which of its rows are theirs, the ones kept from before stand (`ThreadArchives.account`).
  late.archivedKeys = () => {
    const accountArchived = late.accountArchived
    if (!accountArchived) return
    const keys = new Set<string>()
    const sessionIds = new Set<string>()
    for (const archived of accountArchived.archived.values())
      for (const row of archived.sessions) {
        keys.add(threadArchiveKey({ kind: "live", id: row.conversation }))
        if (row.nativeId) keys.add(threadArchiveKey({ kind: "native", provider: row.harness, nativeId: row.nativeId }))
        sessionIds.add(row.session)
      }
    if (sessionIds.size && !catalog.ready()) return
    if (sessionIds.size) for (const ref of catalog.list()) if (ref.sessionId && sessionIds.has(ref.sessionId)) keys.add(threadArchiveKey({ kind: "file", path: ref.path }))
    const snapshot = threads.archives.account(accountArchived.account, keys)
    if (snapshot) emit({ type: "thread-archives", snapshot })
  }
  late.cloudConversations = cloudConversations
  if (cloudConversations && deviceTrust) void deviceTrust.access.setting().then(() => cloudConversations.refreshWorktrees())
  // The repositories a cloud folder's board named: a pull request opened from it is read on its machine.
  const cloudBoards = new ElsewhereBoards()
  // Turning the cloud on, as one line every window shows: read again as what owns each step says it changed (above),
  // never by asking them on a timer. Only a base being made and a machine made ahead say nothing as they change: the
  // slow tick looks at those, while one is under way and a window is there to see it.
  const turnOnUnderWay = shell.jobs.demand("turning the cloud on waits on the cloud")
  const turnOn = cloudConversations && uploads && new CloudTurnOnFollower({
    file: join(environment.dataRoot, "cloud", "turn-on.json"),
    emit: (state) => {
      if (!shell.closing()) emit({ type: "cloud-turn-on", turnOn: state })
    },
    watching: () => shell.subscribed.on,
    underWay: (on) => turnOnUnderWay.set(on),
    sources: {
      account: async () => late.cloud?.account?.(),
      signIns: async () => late.cloud?.signIns?.(),
      sync: async () => uploads.status(),
      projects: (accountId) => cloudConversations.offeredProjects(accountId),
      standings: async (repositories) => (await late.cloud?.baseStandings?.(repositories)) ?? null,
      askBases: (repositories) => cloudConversations.askBasesAgain(repositories),
      checkPlan: async () => void (await late.cloud?.checkPlan?.()),
      firstThread: () => cloudConversations.firstCloudThread(),
      machine: (repository) => cloudConversations.preparedMachine(repository),
      now: Date.now,
    },
  })
  declareTurnOnMethods(methods, turnOn)
  declareThreadListMethods(methods, cloudConversations)
  if (turnOn) {
    const following = turnOn
    late.turnOn = following
    shell.jobs.every("look again at the cloud turning on", TURN_ON_POLL_MS, () => following.poll(), { needs: [turnOnUnderWay] })
    void following.changed()
  }
  void cloudConversations?.start().catch((error: Error) => hostWarn("cloud-conversations", "couldn't follow the cloud conversations", { error: error.message }))
  // Every Thread this device has heard of, at any age, for every search surface (`docs/thread-index.md`). Its two
  // workers read the journals and the Thread store and answer searches; it starts once the window's first answers are out.
  const threadIndex = new ThreadIndex({
    path: join(environment.dataRoot, "thread-index.sqlite"),
    ...threads.store && { store: threads.store.path },
    journals: join(environment.dataRoot, "conversations"),
    device: () => threads.store?.deviceId,
    catalogRows: () => catalog.indexRows(),
    catalogRef: (path) => catalog.thread({ path }),
    archived: () => threads.archives.hidden(),
    placement: (conversation) => threads.store?.journalPlacement(conversation)?.thread,
    listed: () => cloudConversations?.listedRows() ?? [],
    // Every device's Threads of any age, by their words, from the account's Thread index (`CloudThreadIndex`).
    cloudSearch: async (text) => (await searchThreadIndex(late.cloud, { text }))?.rows ?? [],
    edges: (listener) => threads.store?.onEdges(listener) ?? (() => undefined),
  })
  late.threadIndex = threadIndex
  threadIndex.declare(methods)
  setTimeout(() => threadIndex.start(), THREAD_INDEX_START_MS).unref()
  late.cloud?.onThreadListings?.(() => threadIndex.listingChanged())
  shell.stopping.signal.addEventListener("abort", () => void threadIndex.stop(), { once: true })
  return { cloudConversations, checkpointsFile, cloudBoards }
}
