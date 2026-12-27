import { join } from "node:path"
import { redactHeld, VariableValues } from "./base/variable-values.js"
import { ThreadIdSchema, type ThreadId } from "./contracts/thread-identity.js"
import { hostWarn } from "./base/host-log.js"
import { errorMessage } from "./base/error-message.js"
import { WorkspaceClients } from "./workspaces/index.js"
import { DesktopHistory, HistoryIndex, type MachineGatewayLink } from "./usage/index.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { reconcileDeviceCalls } from "./control/load.js"
import { workspaceWrites } from "./base/workspace-writes.js"
import { openMachineTracker, type MoveArrivalDeps, ProjectSync, ProjectAnswers, publishedProject, publicationMismatch, CloudConversations, ReadingPublisher, declareReadingSettings, historyAccess, ReportWindow, SessionPublisher, MovesUnderWay, SessionUploadLooks, type Conversations, placeLink, deviceCallArgs } from "./conversations/index.js"
import { branchDiff, ConversationMedia, declareConversationMediaMethods, declareRunArtifactMethods, deviceArtifactAccount, machineArtifactAccount, RunArtifacts, TurnMedia, turnChanges, turnOf, turnWrites, unsavedPaths } from "./media/index.js"
import { machineRecords, type CoreShell, type LateParts } from "./core-parts.js"
import type { CarriedNotes } from "./workspaces/index.js"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { SessionPublication, ThreadCatalog, Threads } from "./threads/index.js"
import type { Git } from "@mako/git"
import type { Attribution } from "./attribution/index.js"
import type { MoveTree } from "@mako/protocol/moves"

/** What Threads' histories, media and saves across places read of the core. */
interface HistoriesParts {
  arrival: MoveArrivalDeps | undefined
  threads: Threads
  git: Git
  environment: HostEnvironment
  shell: CoreShell
  machineLink: () => MachineGatewayLink | null
  workspaceClients: WorkspaceClients
  live: Conversations["live"]
  catalog: ThreadCatalog
  variableValues: VariableValues
  threadOutside: (thread: ThreadId) => { path: string; access: "read" | "write"; secret: boolean; }[]
  threadHistory: (thread: ThreadId) => ReturnType<Attribution["threadHistory"]> | undefined
  threadTree: (thread: ThreadId) => MoveTree | undefined
  threadNotes: (thread: ThreadId) => CarriedNotes | undefined
  late: LateParts
  turnMedia: TurnMedia
  opened: Conversations
  methods: HostMethods
  config: HostConfig
  enrollment: () => string | undefined
  publicationOwner: () => string | undefined
  publication: () => SessionPublication
  historyIndex: HistoryIndex | undefined
  movesUnderWay: MovesUnderWay
  reportWindow: () => ReportWindow
  deviceInventory: boolean
  cloudConversations: CloudConversations | undefined
  accountProject: (folder: string) => Promise<string | undefined>
  sessions: SessionPublisher
  UPLOADS_RETRY_MS: number
  UPLOADS_RECONCILE_MS: number
  emit: (event: HostEvent, client?: string) => void
  devicesLink: ReturnType<typeof placeLink>
}

/**
 * Threads' histories and media across places: a cloud machine's tracker of its Thread's saves, the media and
 * artifacts turns made, this host's Sessions as other devices read them, histories kept on the person's desktops, what
 * this host reads to the account, and a device inventory's project links.
 */
export function openHistories({ arrival, threads, git, environment, shell, machineLink, workspaceClients, live, catalog, variableValues, threadOutside, threadHistory, threadTree, threadNotes, late, turnMedia, opened, methods, config, enrollment, publicationOwner, publication, historyIndex, movesUnderWay, reportWindow, deviceInventory, cloudConversations, accountProject, sessions, UPLOADS_RETRY_MS, UPLOADS_RECONCILE_MS, emit, devicesLink }: HistoriesParts) {
  /** On a cloud machine: its tracker, which saves the Thread as it changes and restores a lost machine's save. */
  const machineTracker = arrival && openMachineTracker({
    reconcile: (gateway) => async (conversation, operations) => {
      const thread = threads.store?.journalPlacement(conversation)?.thread
      return thread ? reconcileDeviceCalls(gateway, thread, operations) : operations
    },
    git,
    dataRoot: environment.dataRoot,
    jobs: shell.jobs,
    gateway: () => machineLink() ?? undefined,
    records: (gateway) => machineRecords(gateway)!,
    workspace: () => workspaceClients.homePath(),
    live: {
      summaries: () => live.summaries(),
      activeRequest: (id) => live.activeRequest(id),
      continueTurn: (conversationId, input) => void live.continueTurn(conversationId, input),
    },
    remembered: (harness, nativeId) => threads.memory?.recall(harness, nativeId),
    store: () => threads.store ?? undefined,
    sendRecords: (link, paths) => catalog.sendRecords(link, paths),
    redactFin: (edge) => redactHeld(edge, variableValues.redaction()),
    arrival,
    carry: { git, scratch: join(environment.dataRoot, "moves"), outside: threadOutside, history: threadHistory, tree: threadTree, notes: threadNotes, worksIn: () => live.summaries().map((summary) => summary.session.cwd) },
  })
  // Mako's own writes to the checkout (a person's edit through Files, a Git action): saved as a tool call's are.
  late.machineTracker = machineTracker
  const unwatchSaves = machineTracker && workspaceWrites.subscribe((write) => {
    if (write.paths.length) machineTracker?.saves.changed("Mako wrote files")
  })
  // Another device's turn media: only what each conversation's own records name, read from its kept copies alone.
  const conversationMedia = new ConversationMedia(turnMedia, async (conversation) => {
    const snapshot = await opened.live.historySnapshot(conversation)
    return snapshot ? { harness: snapshot.session.harness, entries: [...snapshot.base?.entries ?? [], ...snapshot.blocks] } : null
  }, (conversation) => opened.history.servedAnswers(conversation))
  declareConversationMediaMethods(methods, conversationMedia)
  /** A Thread's newest conversation on this host, when it has one here. */
  const conversationOfThread = (thread: string): string | undefined => {
    const id = ThreadIdSchema.safeParse(thread)
    const record = id.success ? threads.store?.thread(id.data) : undefined
    return record?.sessions.flatMap((session) => threads.store?.conversationsOf(session).slice(-1) ?? []).at(-1)
  }
    late.runArtifacts = new RunArtifacts({
    media: turnMedia,
    scratch: join(environment.dataRoot, "artifacts-out"),
    sources: {
      // A machine's own Thread is the one at the top here, with nobody above it; any other is a Fin it runs.
      account: config.machineAgentFd !== undefined ? machineArtifactAccount(machineLink, (thread) => !threads.store?.edges().of(thread)?.parent) : deviceArtifactAccount(() => late.cloud),
      thread: (conversation) => threads.store?.journalPlacement(conversation)?.thread,
      parent: (thread) => threads.store?.edges().of(thread)?.parent,
      turn: async (conversation, window) => {
        const thread = threads.store?.journalPlacement(conversation)?.thread
        const snapshot = thread ? await opened.live.historySnapshot(conversation) : null
        return snapshot && thread ? turnOf(thread, conversation, snapshot.session.harness, snapshot.blocks, snapshot.session.cwd ?? undefined, window) : undefined
      },
      atWork: (conversation) => live.session(conversation)?.status === "running",
      reported: (thread, since) => (threads.store?.reportsOf(thread) ?? []).filter((report) => report.at >= since).flatMap((report) => report.artifacts ?? [])
        .flatMap((artifact) => (artifact.kind === "file" || artifact.kind === "screenshot" || artifact.kind === "test-run") ? [{ path: artifact.ref, kind: artifact.kind, ...(artifact.sha256 && { sha256: artifact.sha256 }), ...(artifact.label && { label: artifact.label }) }] : []),
      diff: (cwd) => branchDiff(git, cwd),
      unsaved: (cwd, paths) => unsavedPaths(git, cwd, paths),
      // A cloud machine's /tmp holds only what its own Threads made; a person's computer's holds everything's.
      changed: (cwd, startedAt) => turnChanges(git, cwd, startedAt, config.machineAgentFd !== undefined ? ["/tmp"] : []),
      finsHere: (thread) => (threads.store?.edges().children(thread) ?? []).flatMap((edge) => {
        const conversation = conversationOfThread(edge.child)
        const cwd = conversation ? live.session(conversation)?.cwd : undefined
        if (!cwd) return []
        return [{ thread: edge.child, createdAt: edge.createdAt, ...(edge.closedAt !== undefined && { closedAt: edge.closedAt }), reads: [cwd, ...(config.machineAgentFd !== undefined ? ["/tmp"] : [])] }]
      }),
      namedBy: async (thread, since) => {
        const conversation = conversationOfThread(thread)
        const snapshot = conversation ? await opened.live.historySnapshot(conversation) : null
        return snapshot ? turnWrites(snapshot.blocks.filter((entry) => (entry.at ?? 0) >= since), since) : []
      },
    },
  })
  declareRunArtifactMethods(methods, late.runArtifacts)
  // What a host before this one left to copy goes up now, from the parts the account holds.
  void late.runArtifacts.restore().catch((error: Error) => hostWarn("artifacts", "the turns left to copy weren't read back", { error: errorMessage({ error }) }))
  const peerHistory = () => {
    const store = threads.store
    const current = enrollment()
    if (!store || !current || !publicationOwner()) return
    return { store, enrollment: current, published: publication(), hidden: threads.archives.hidden(), summary: (id: string) => live.listedOne(id) }
  }
  late.peerHistory = peerHistory
  const desktopHistory = new DesktopHistory({
    index: historyIndex,
    access: () => {
      const store = threads.store
      if (!store || !publicationOwner() || !catalog.ready()) return () => undefined
      return historyAccess({
        store, published: publication(), hidden: threads.archives.hidden(),
        summary: id => live.listedOne(id),
        moving: thread => !!movesUnderWay.of(thread),
        native: (harness, nativeId) => {
          const path = reportWindow().historyPath(harness, nativeId)
          return path ? catalog.reviewRows(new Set([path]))[0] : undefined
        },
      })
    },
    cloud: () => deviceInventory ? late.cloud : undefined,
    listed: () => cloudConversations?.listedRows() ?? [],
    folder: client => {
      const tab = workspaceClients.opened(client)?.active
      return tab?.elsewhere ? undefined : tab?.workspace
    },
    project: accountProject,
  })
  desktopHistory.declare(methods)
  late.desktopHistory = desktopHistory

  const reading = new ReadingPublisher({
    cloud: deviceInventory ? late.cloud : undefined, access: peerHistory, reported: () => sessions.listed(),
    listed: () => cloudConversations?.listedRows() ?? [], stopping: shell.stopping.signal,
    read: (id, input) => opened.history.read(id, input, () => live.windowSnapshot(id), (passive) => live.coldView(id, { passive }), undefined, publication()),
  })
  const readingLooks = new SessionUploadLooks({
    look: () => reading.look(), needsRetry: () => reading.pending(),
    warn: () => hostWarn("peer-reading", "Could not check recent reading copies."),
    retryMs: UPLOADS_RETRY_MS, mostMs: UPLOADS_RECONCILE_MS,
  })
  const scheduleReading = () => void readingLooks.look()
  declareReadingSettings(methods, reading, scheduleReading)
  if (deviceInventory) {
    const stop = late.cloud?.onThreadListings?.(notice => {
      if (desktopHistory.invalidate(notice)) emit({ type: "cloud-history-invalidated" })
      if (notice === "linked" || notice !== "account-changed" && "event" in notice && notice.event.type === "sessions-listed")
        scheduleReading()
    })
    shell.stopping.signal.addEventListener("abort", () => { stop?.(); readingLooks.stop() }, { once: true })
    late.lookForPages = scheduleReading
  }
  if (deviceInventory && cloudConversations) {
    let catalog: ReturnType<typeof sessions.listed>
    let folders = new Set<string>()
    const sync = new ProjectSync({
      account: () => late.cloud?.sessionAccount?.()?.state,
      watch: recent => cloudConversations.watchRecentProjects(recent),
      changed: conversation => emit({ type: "project-sync-changed", conversation }),
      relist: () => cloudConversations.relist(),
      mismatch: async (request, cwd) => {
        const device = await late.cloud?.deviceId()
        const why = publicationMismatch(request, late.cloud?.accountId?.(), device, sessions.listed(), cwd)
        // The account still lists what this device no longer publishes: the account trails this device, not the reader.
        const held = why === "unlisted" && [...cloudConversations.listedRows()].some(row => row.session === request.source.session &&
          row.runsOn.kind === "device" && row.runsOn.deviceId === device && row.generation === request.source.generation)
        return held ? "unlisted-account-lists" : why
      },
      git,
      destination: request => cloudConversations.projectDevice(request),
      folders: () => {
        const latest = sessions.listed()
        if (catalog !== latest) {
          catalog = latest
          folders = new Set(latest?.flatMap(row => row.project && !row.move && row.state !== "moving" ? [row.project.folder] : []))
        }
        return folders
      },
      read: (request, identity) => devicesLink.call({ kind: "device", device: request.source.device, name: request.source.device }, "mako:project-source", deviceCallArgs(identity ? [request, identity] : [request])),
      current: async (request, cwd) => {
        const device = await late.cloud?.deviceId()
        return publishedProject(request, late.cloud?.accountId?.(), device, sessions.listed(), cwd)
      },
    }, opened.projectLinks, opened.checkouts, new ProjectAnswers(join(environment.userRoot, "project-links", "answers.json")))
    late.projectSync = sync
    sync.refresh()
    shell.stopping.signal.addEventListener("abort", () => { delete late.projectSync; sync.close() }, { once: true })
  }
  return { peerHistory, conversationMedia, desktopHistory, machineTracker, unwatchSaves }
}
