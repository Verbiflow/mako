import { listedUnderApex } from "./contracts/agents.js"
import { listedFins } from "./contracts/children.js"
import { existsSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { readPower } from "./base/power.js"
import { hostLog, hostWarn, logsRoot } from "./base/host-log.js"
import { SyncAreas, syncArea } from "./base/sync-areas.js"
import { HeapWatch, afterCollections, afterFullCollections, readHeap } from "./base/heap-watch.js"
import { NativeUnknown } from "./base/native-unknown.js"
import { ViewHints } from "./workspaces/index.js"
import { keptOutputsIn } from "@mako/sessions"
import { HistoryIndex } from "./usage/index.js"
import { harnessLabel } from "./harnesses/index.js"
import { declareUnreadRecordMethods } from "./threads/index.js"
import { SyncRecorder } from "./contracts/sync-readings.js"
import { folderRepository, QuietSessions, conversationShown, finAsking, ownedSessions, type ArchiveSource, ReportWindow, SessionPublisher, MovesUnderWay, SessionUploads, SessionUploadLooks, declareSessionReview, declareSyncMethods, CheckoutRepositories, ListedRepositories, readBackfill, windowStart, sessionOrderIn, CloudThreadIndex, declareThreadIndexMethods, namesFin } from "./conversations/index.js"
import { backgroundWork } from "./contracts/background-work.js"
import { withChildren } from "./contracts/native-agents.js"
import { projectFolderOf, worktreeIn } from "./contracts/worktree-paths.js"
import { localWords } from "@mako/protocol/computer-words"
import type { CoreShell, LateParts } from "./core-parts.js"
import type { Git } from "@mako/git"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import { numberFloor } from "./base/update-numbers.js"
import type { HostMethods } from "./transport/index.js"
import type { JobDemand } from "./base/host-jobs.js"
import type { ProviderHost } from "./harnesses/index.js"
import type { ThreadCatalog, Threads } from "./threads/index.js"
import type { Workspaces } from "./workspaces/index.js"

/** A project whose checkout this host couldn't read, or let go of, is asked about again at most this often. */
const HEAD_ASK_AGAIN_MS = 60_000

/** What this host's Sessions on the account's list and their uploads read of the core. */
interface SessionsParts {
  methods: HostMethods
  views: string
  records: string
  unknown: NativeUnknown
  streams: string
  catalog: ThreadCatalog
  git: Git
  late: LateParts
  shell: CoreShell
  watchedOrAtWork: JobDemand
  workspaces: Workspaces
  fixtureDesk: boolean
  config: HostConfig
  environment: HostEnvironment
  threads: Threads
  accountProject: (folder: string) => Promise<string | undefined>
  viewHints: ViewHints
  providerHost: ProviderHost
  atWork: JobDemand
}

/**
 * This host's Sessions as the account lists them: the report window, checkout heads, what this device publishes and
 * enrolls, the rows it reports (`SessionPublisher`), sync readings and areas, the heap watch, the uploads that keep the
 * account's list, and the methods that read and review them.
 */
export function openSessions({ methods, views, records, unknown, streams, catalog, git, late, shell, watchedOrAtWork, workspaces, fixtureDesk, config, environment, threads, accountProject, viewHints, providerHost, atWork }: SessionsParts) {
  declareUnreadRecordMethods(methods, { views, records, live: () => unknown.kinds(), since: Date.now(), streams })
  // This host's Sessions on the account's list, and a watched conversation's live updates to another device.
  // The rows the sync window may take, read again only once the catalog says its list changed: a sweep finds nothing new
  // otherwise, and a session being written (a terminal's at work) changes its own row in place rather than every row
  // being read again.
  let windowRows: ReportWindow | undefined
  const reportWindow = () => (windowRows ??= ReportWindow.read(catalog, windowStart(Date.now())))
  /** Moves with everything the catalog says, so what reads its paths knows they may have. */
  let catalogMoves = 0
  // The Threads moving to the cloud from here, said on their rows from the move's first step.
  const movesUnderWay = new MovesUnderWay()
  // What each project on the list has checked out, as the rail shows it beside the project: read once a project is
  // listed, then followed (a branch switched anywhere arrives as a `checkout-heads` event, which reports again).
  const headsAsked = new Map<string, number>()
  const checkoutRepositories = new CheckoutRepositories({
    ask: (folder) => folderRepository(git, folder),
    listed: () => late.sessions?.listed(),
  })
  const repositories = new ListedRepositories({ read: (folder) => checkoutRepositories.read(folder), changed: () => late.sessions?.changed(), againMs: HEAD_ASK_AGAIN_MS, jobs: shell.jobs, needed: watchedOrAtWork })
  const listedHead = (project: string) => {
    const known = workspaces.checkoutHeads.known(project)
    if (known !== undefined) return known
    const asked = headsAsked.get(project)
    if (asked === undefined || Date.now() - asked > HEAD_ASK_AGAIN_MS) {
      headsAsked.set(project, Date.now())
      void workspaces.checkoutHeads.read([project]).then(() => late.sessions?.projectsMoved([project]), () => undefined)
    }
    return undefined
  }
  // What a conversation's turn left running: its provider's work as memory holds it, and its Thread's Fins as they stand
  // now. Only its Thread's newest Session hears them move (`finReaders`), so an older one's roster keeps them as they were.
  const heldWork = (id: string) => {
    const held = late.conversations?.live.held(id)
    if (!held) return undefined
    const agents = late.conversations?.agents
    return backgroundWork(held.session, agents ? withChildren(held.nativeAgents, agents.roster(id)) : held.nativeAgents)?.count
  }
  // The account owns new work through re-enrollment. Only its current device can send it.
  const publicationOwner = () => {
    const origin = late.cloud?.cloudOrigin?.()
    const account = late.cloud?.accountId?.()
    return origin && account ? JSON.stringify([origin, account]) : undefined
  }
  const enrollment = () => late.cloud?.sessionEnrollment?.()
  const deviceInventory = !fixtureDesk && config.machineAgentFd === undefined
  // What proves a launch from before Mako recorded who started it was this account's: launched after this sign-in began.
  const launchProof = () => {
    const owner = publicationOwner()
    const state = late.cloud?.sessionAccount?.()?.state
    if (!owner || state?.status !== "signed-in" || state.kept === "fixture" || state.account.id !== late.cloud?.accountId?.()) return
    const enrolledAt = Date.parse(state.device.createdAt)
    return Number.isFinite(enrolledAt) ? { owner, enrolledAt } : undefined
  }
  const journalRoot = join(environment.dataRoot, "conversations")
  let launchesLooked: string | undefined
  /** Own what this sign-in proves, once per sign-in and again after the person confirms Sessions, when the desk is idle. */
  const ownLaunches = (again = false) => {
    const proof = deviceInventory ? launchProof() : undefined
    const key = proof && JSON.stringify(proof)
    if (!proof || (!again && launchesLooked === key)) return
    launchesLooked = key
    // Nothing is owned for this sign-in now: forget it was looked at, unless a newer one has been asked for since, so
    // should it come back with the same enrollment (it only blinked), the next ask looks again.
    const lookAgain = () => {
      if (launchesLooked === key) launchesLooked = undefined
    }
    void shell.foreground.idle().then(async () => {
      const store = threads.store
      // Signed out, or in to another account, while the desk was busy.
      if (!store || JSON.stringify(launchProof()) !== key) {
        lookAgain()
        return
      }
      const started = performance.now()
      // A row a claim from before left naming where a moved Session's journal was follows it to where it came back. On
      // its own: what it couldn't do is tried again at the next start, and the launches below are owned all the same.
      try {
        const followed = await store.followArrivedOwners(proof.owner)
        if (followed) {
          hostLog("threads", "owner rows followed journals a move laid into another Thread", { rows: followed })
          sessions.changed()
        }
      } catch (error) {
        hostWarn("threads", "owner rows of arrivals will be followed again at the next start", { error: String(error) })
      }
      // Following took turns of the event loop: signed out since, or in to another account (which has its own pass).
      // Signing in again enrolls the device anew, a sign-in of its own; only a proof that blinked comes back the same.
      if (JSON.stringify(launchProof()) !== key) {
        lookAgain()
        return
      }
      const plan = store.ownLaunches({ ...proof, journalHere: id => existsSync(join(journalRoot, `${id}.sqlite`)) }, { again })
      if (!plan) return
      hostLog("threads", "owned launches made before their owner was recorded", {
        owned: plan.owned.length, ms: Math.round(performance.now() - started), ...plan.kept,
      })
      if (plan.owned.length) sessions.changed()
    }).catch(error => hostWarn("threads", "earlier launches will be looked at again at the next start", { error: String(error) }))
  }
  const publication = () => {
    const store = threads.store
    if (!store) throw new Error("The Thread store is not ready.")
    ownLaunches()
    return store.publication(publicationOwner() ?? "")
  }
  const historyIndex = deviceInventory ? new HistoryIndex(environment.dataRoot) : undefined
  const quietSessions = new QuietSessions(() => late.cloud, accountProject, Date.now, historyIndex)
  // Every Thread of this device, at any age, as a row of the account's index: found from any device while this one sleeps.
  const cloudThreadIndex = deviceInventory ? new CloudThreadIndex({
    account: () => late.cloud,
    project: accountProject,
    cold: (harness, nativeId) => !!reportWindow().native(harness, nativeId)?.cold,
    journals: journalRoot,
    file: join(environment.dataRoot, "thread-index-sent-v1.json"),
  }) : undefined
  // Replace the same Threads as the live list. The upload inventory also needs activity outside its cut.
  const unlisted = new Map<string, ReturnType<typeof ownedSessions>>()
  let archiveReadings: ArchiveSource[] = []
  // Incremental reports select the same account as the whole inventory.
  const reportedRows = (conversations?: ReadonlySet<string>, paths?: ReadonlySet<string>) => {
    const live = late.conversations?.live
    const store = threads.store
    // Until the catalog's first discovery is in, its rows would say this Mac has no sessions but Mako's own.
    if (!live || !store || !catalog.ready()) return undefined
    const activity = catalog.activity()
    const made = store.worktrees()
    const window = reportWindow()
    const affected = conversations && paths ? window.affected(conversations, paths, store) : undefined
    if (conversations && !affected) return undefined
    const only = affected?.only
    const allowed = deviceInventory ? publication() : undefined
    const state = late.cloud?.sessionAccount?.()?.state
    const make = () => ownedSessions({
      archive: !only && deviceInventory && state?.status === "signed-in" && state.account.entitlements.includes("cloud") ? {
        native: missing => {
          const paths = window.olderPaths(missing)
          return paths.size ? catalog.reviewRows(paths) : []
        },
        parent: thread => {
          const edge = store.edges().of(thread)
          if (listedUnderApex(edge) && !edge.placed) return { thread: edge.parent, session: edge.parentSession }
        },
      } : undefined,
      publication: allowed,
      unlisted: deviceInventory ? rows => {
        if (affected) for (const thread of affected.threads) unlisted.delete(thread)
        else unlisted.clear()
        for (const row of rows) {
          const held = unlisted.get(row.thread)
          if (held) held.push(row)
          else unlisted.set(row.thread, [row])
        }
      } : undefined,
      summaries: () => live.summaries(only),
      native: () => affected?.natives ?? window.rows,
      activity: (path) => activity[path],
      // A few rows' making asks of its own conversations alone (`workOf`, as the lifecycle lists each): the lifecycle's
      // other work is named with a prefix (`native:`, `request:`, `capture:`), never as a conversation, and its whole
      // snapshot scans every conversation in memory.
      work: () => only ? [...only].flatMap((id) => live.workOf(id) ?? []) : late.lifecycle?.snapshot().work ?? [],
      waitingOn: (id) => live.waitingOn(id),
      hidden: () => threads.archives.hidden(),
      lastMoved: (id) => live.lastMoved(id),
      placement: (id) => store.journalPlacement(id),
      sessionOrder: (placed) => sessionOrderIn(store.thread(placed.thread)?.sessions, placed.session),
      childThread: (thread) => listedUnderApex(store.edges().of(thread)),
      executions: (ids) => store.executionsOf(ids),
      titles: (ids) => store.titlesOf(ids),
      marks: (ids) => store.marksOf(ids),
      forks: (ids) => store.forksOf(ids),
      moving: (thread) => movesUnderWay.of(thread),
      // One list for the whole making, indexed once (`worktreeIn`): looked through for every row, twice, it was 600
      // rows by 108 worktrees a report, 50 to 113 ms of the loop twenty times in five minutes.
      worktree: (folder) => {
        const found = worktreeIn(made, folder)
        const project = found && projectFolderOf(found, folder, made)
        return found && project ? { project, branch: found.worktree.branch } : undefined
      },
      origin: (folder) => threads.origins.projectFolder(folder),
      head: listedHead,
      identity: (folder) => late.conversations?.projectIdentities.peek(folder),
      repository: (folder) => repositories.of(folder),
      background: heldWork,
      asking: (id) => finAsking(late.conversations?.agents?.personAsk(id)),
      asked: (id) => live.askWaiting(id),
      roster: (id) => late.conversations?.agents?.roster(id),
      apex: (thread, id) => late.conversations?.apexes?.listed(thread, id),
      now: Date.now,
    }, only || config.machineAgentFd !== undefined ? undefined : (quiet, archive, readings) => {
      // Keep one archive entry per Session, but back up each verified native identity it ran under.
      // A Mako Thread's own Session, however old, is read too: from its harness's file, or its journal once that's gone.
      archiveReadings = [...readings ?? [], ...archive?.filter(row => row.kind === "journal" && !row.parent) ?? []]
      void quietSessions.update(quiet, allowed?.review, archive).catch(() => hostWarn("history", "Older Session metadata will be checked again on the next full report."))
      if (archive) void cloudThreadIndex?.update(archive)
    })
    // The folders a whole making asks for are the ones read again (`listing`); a few rows' making leaves them as they are.
    const rows = only ? make() : repositories.listing(make)
    return rows && { rows, threads: affected?.threads ?? new Set<string>() }
  }
  const sessions = new SessionPublisher({
    ...deviceInventory && { publication, enrollment, behind: row => late.cloudConversations?.listingBehind(row), held: () => late.cloudConversations?.listedHere() },
    appsFollowing: () => late.movers?.sampler?.remoteConversations(),
    appPosition: () => viewHints.position("apps"),
    ...shell.machinePassing && { threadPassing: shell.machinePassing },
    rows: () => reportedRows()?.rows,
    rowsOf: reportedRows,
    // What a list shows of one conversation, read as each of its batches comes, by the rule its row is made with: a
    // batch that moved it is reported at once. It reads only what memory holds.
    shown: (id) => {
      const live = late.conversations?.live
      const session = live?.session(id)
      if (!live || !session) return undefined
      const held = live.held(id)
      return conversationShown({
        session,
        working: live.workOf(id)?.status,
        waitingOn: (conversation) => live.waitingOn(conversation),
        background: heldWork(id),
        // Read off its listing line, which keeps it until its requests or actions change: no batch scans them again.
        promptedAt: held ? live.listedOne(id)?.promptedAt : undefined,
        finAllowed: deviceInventory ? (fin) => namesFin(publication(), fin) : undefined,
        asking: (conversation) => finAsking(late.conversations?.agents?.personAsk(conversation)),
        asked: (conversation) => live.askWaiting(conversation),
        fins: (conversation) => listedFins(late.conversations?.agents?.roster(conversation)),
      })
    },
    // What `shown` reads of the conversation itself, as objects a change replaces. Its tree's edges, asks and Fins are
    // left out: they wait at most the same FINS_COALESCE_MS its Fins do, and asking the store for them at every batch
    // cost what the readings saved. So is its roster, which every Fin's step replaces: whether anything in it works or
    // waits on the person is in the work's status.
    shownInputs: (id) => {
      const live = late.conversations?.live
      const session = live?.session(id)
      if (!live || !session) return undefined
      const held = live.held(id)
      return [session.status, session.title, held?.requests, held?.control, held?.permissions, live.workOf(id)?.status]
    },
    // Changes and reconcile deadlines report on the link this host serves then: a Mac's account link, or a cloud
    // machine's runtime link.
    reportNow: config.machineAgentFd === undefined ? () => late.cloud?.reportSessions?.() : () => shell.reportMachineSessions?.(),
    // A Mac's runtime link, silent while it sends what another device watches, is asked whether it's alive.
    sent: config.machineAgentFd === undefined ? () => late.cloud?.liveSent?.() : undefined,
    // Its Sessions' uploads follow the list: they look again once changed rows went.
    rowsSent: () => late.uploadsLook?.(),
    work: shell.work,
    foreground: shell.foreground,
    label: (harness) => harnessLabel(providerHost, harness),
    // Its conversations' updates are numbered above anything it gave before it last started, whatever its clock says.
    numbers: numberFloor(environment.dataRoot, Date.now()),
  })
  catalog.subscribe((event) => {
    catalogMoves += 1
    if (event.type === "thread-ref") {
      if (!windowRows?.update(event.ref)) windowRows = undefined
      // Whether this Mac keeps that session may have changed: the account's rows for it are looked at again, those alone.
      late.cloudConversations?.nativeChanged([event.ref])
      // Its row in the account's list too.
      sessions.nativeChanged(event.ref.path)
    } else if (event.type === "threads" || event.type === "thread-removed") {
      windowRows = undefined
      late.cloudConversations?.nativeChanged()
      // A catalog row of an archived cloud Thread's Session (one this Mac had before it moved) shows archived too.
      late.archivedKeys?.()
      sessions.changed()
    }
    // A session written or gone quiet: its own row, as `activity` says it.
    else if (event.type === "thread-activity") {
      if (!windowRows?.hasPath(event.path)) windowRows = undefined
      sessions.nativeChanged(event.path)
    }
  })
  late.sessions = sessions
  // A Thread's worktree added, moved home or forgotten: its rows say the project and worktree they're in, and every row
  // of a Thread there may change, so the list is worked out again. Rare: a start, an abandon, a move.
  threads.store?.onWorktrees(() => sessions.changed())
  // How this Mac's sync goes, for Diagnostics: what it follows of other devices' work, the account's list, and what it
  // sends of its own watched conversations.
  const syncReadings = new SyncRecorder()
  syncReadings.ownerFrom(() => sessions.readings())
  // Where each sync area stands (`mako:sync-areas`), from what the areas report while this host runs.
  const syncAreas = new SyncAreas()
  shell.stopping.signal.addEventListener("abort", syncAreas.follow(), { once: true })
  // The account's list of Threads, as a sync area: each event heard is a success with no line; a gap is one.
  const threadList = syncArea("thread-list", "The account's list of Threads")
  syncReadings.listFollowed((event) => "seq" in event
    ? threadList.heard({ seq: event.seq })
    : threadList.outcome({ op: "follow list", outcome: "pending", reason: event.gap.why, fields: { after: event.gap.after, seq: event.gap.seq } }))
  // The publisher owns its pending-row and reconcile deadlines; the link tells it when it is served or gone.
  // The heap, watched so a host filling up says who with while it still can: an out-of-memory report has no
  // JavaScript stack. The line names what memory holds and who read it in; the whole readout goes beside the log.
  const mb = (bytes: number | undefined) => Math.round((bytes ?? 0) / 1_048_576)
  // What the heap held after the last full collection: what is live, where a reading after any collection counts garbage too.
  let live: number | undefined
  const stopLiveWatch = afterFullCollections((used) => { live = used })
  shell.stopping.signal.addEventListener("abort", stopLiveWatch, { once: true })
  const heap = new HeapWatch(readHeap, (change, level, reading) => {
    const memory = late.conversations?.live.residency().memory
    const fields = {
      level, usedMB: mb(reading.used), limitMB: mb(reading.limit), rssMB: mb(reading.rss),
      conversations: memory?.loaded ?? 0, conversationMB: mb(memory?.bytes), pinnedMB: mb(memory?.pinnedBytes),
      loads: (memory?.loads ?? []).slice(0, 5).map((load) => `${load.by}=${load.count}`).join(", "),
      held: (memory?.held ?? []).slice(0, 5).map((held) => `${held.conversation.slice(0, 8)}:${mb(held.bytes)}MB${held.by ? ` by ${held.by}` : ""}`).join(", "),
    }
    if (change === "easing") return hostLog("memory", "the heap eased", fields)
    hostWarn("memory", "the heap is under pressure", fields)
    const readout = { at: new Date().toISOString(), change, level, heap: reading, memory, jobs: shell.jobs.list() }
    void writeFile(join(logsRoot(environment.dataRoot), "memory-pressure.json"), JSON.stringify(readout, null, 2)).catch((error: Error) =>
      hostWarn("memory", "the memory readout couldn't be written", { error: error.message }))
  }, (reading) => {
    // Every few minutes at any level: what V8 holds against its limit and of the process, what conversations hold, and
    // what the rest of the process is made of: the heap's room beside what it uses, memory outside it, and the workers.
    const memory = late.conversations?.live.residency().memory
    void (shell.owner.workers?.counts() ?? Promise.resolve([])).then((workers) => hostLog("memory", "the heap", {
      usedMB: mb(reading.used), liveMB: mb(live), committedMB: mb(reading.committed), limitMB: mb(reading.limit), rssMB: mb(reading.rss), externalMB: mb(reading.external),
      conversations: memory?.loaded ?? 0, conversationMB: mb(memory?.bytes), pinnedMB: mb(memory?.pinnedBytes),
      workers: workers.reduce((sum, each) => sum + each.count, 0), workerMB: mb(workers.reduce((sum, each) => sum + (each.heapBytes ?? 0), 0)),
      workersBy: workers.slice(0, 8).map((each) => `${each.by}${each.count > 1 ? `x${each.count}` : ""}=${mb(each.heapBytes)}`).join(", "),
    }))
  })
  // Read after collections rather than on a timer: an idle host allocates nothing, so nothing wakes it for this.
  const stopHeapWatch = afterCollections(10_000, () => void heap.tick())
  shell.stopping.signal.addEventListener("abort", stopHeapWatch, { once: true })
  // This Mac's Sessions in the sync window, kept in step in the account, the ones at work first: as Mako draws each, so
  // another device reads one with this Mac off, and as its harness wrote it, so it continues anywhere. A cloud machine
  // keeps its Thread's records instead; a fixture desk sends nothing.
  let uploads: SessionUploads | undefined
  // The work its looks run as, on a change and on the slow reconcile alike.
  const UPLOADS_WORK = localWords("keep this Mac's Sessions in the account")
  // The reconcile: what changes without an event (the catalog's progress, the power, a link given late).
  const UPLOADS_RECONCILE_MS = 60_000
  // The first retry of a look that left something undone; each after waits twice as long, up to the reconcile.
  const UPLOADS_RETRY_MS = 5_000
  if (!fixtureDesk && config.machineAgentFd === undefined) {
    uploads = new SessionUploads({
      rows: () => sessions.listed(),
      unlisted: () => [...unlisted.values()].flat(),
      archive: () => archiveReadings,
      enrollment,
      natives: () => publication().natives,
      path: (harness, nativeId) => reportWindow().path(harness, nativeId),
      journal: (conversation) => {
        const path = join(environment.dataRoot, "conversations", `${conversation}.sqlite`)
        return existsSync(path) ? path : undefined
      },
      agents: () => threads.store?.childSessions() ?? new Map(),
      fins: () => {
        const edges = threads.store?.edges()
        return reportWindow().fins(threads.archives.hidden(), child => {
          const edge = edges?.of(child)
          return listedUnderApex(edge) ? edge.parent : undefined
        })
      },
      scopeVersion: () => (threads.store ? `${threads.store.version()}:${catalogMoves}` : undefined),
      links: async () => {
        const cloud = late.cloud
        const blocked = cloud?.cloudBlocked ? await cloud.cloudBlocked() : "signed-out"
        if (!cloud || blocked) return { state: "off", reason: blocked ?? "signed-out" }
        const device = await cloud.deviceId()
        if (!device) return { state: "off", reason: "signed-out" }
        return { state: "on", copies: await cloud.deviceRecords(device), originals: await cloud.deviceOriginals(device) }
      },
      power: readPower,
      scope: (scope) => catalog.scopeSync(scope),
      copies: (link) => catalog.syncCopies(link),
      originals: (link) => catalog.syncOriginals(link),
      status: () => catalog.syncStatus(),
      hold: (path) => catalog.hold(path),
      backfill: () => readBackfill(records),
      now: Date.now,
      statusChanged: status => {
        if (status.state === "synced" && status.lastSuccessAt && quietSessions.uploaded(status.lastSuccessAt)) sessions.changed()
        void late.turnOn?.changed()
        viewHints.changed("sync", ["status"])
      },
    })
    const ticking = uploads
    // As the account's list changes (`rowsSent`), never two at once, and a look after one that ran meanwhile; a slow
    // reconcile for what changes without an event (the catalog's progress, the power, a link given late). A look that
    // left something undone, or failed, goes again on its own, 5 s after, doubling to the reconcile's minute.
    const looks = new SessionUploadLooks({
      look: () => {
        // A local hint needs no compute grant. Skip this pass entirely while a start holds the foreground.
        if (!shell.foreground.busy && !shell.stopping.signal.aborted) checkoutRepositories.prepare()
        return ticking.tick()
      },
      needsRetry: () => ticking.needsRetry(),
      run: (work) => shell.work.run(UPLOADS_WORK, work),
      warn: (error, repeats) => hostWarn("sync", "this device's Sessions couldn't be looked at", { error, ...(repeats && { repeats }) }),
      retryMs: UPLOADS_RETRY_MS,
      mostMs: UPLOADS_RECONCILE_MS,
    })
    // A retry armed as the host stops never runs.
    shell.stopping.signal.addEventListener("abort", () => looks.stop(), { once: true })
    const look = () => {
      late.lookForPages?.()
      return looks.look()
    }
    late.uploadsLook = () => void look()
    // The reconcile runs while someone watches or agents work, when something can change unannounced; a host with
    // neither changes nothing to send, and one coming back looks at once. A sign-in looks then too (`emit`).
    shell.jobs.every(UPLOADS_WORK, UPLOADS_RECONCILE_MS, look, { needs: [shell.subscribed, atWork] })
    catalog.onLinkDue((form) => {
      if (form === "copies" || form === "originals")
        void ticking.renew().catch((error: Error) => hostWarn("sync", "this device's links couldn't be renewed", { error: error.message }))
    })
  }
  declareSessionReview(methods, {
    place: { home: homedir(), userRoot: environment.userRoot, kept: keptOutputsIn(environment.userRoot) },
    journalRoot,
    account: () => late.cloud?.sessionAccount?.(),
    owner: publicationOwner,
    enrollment,
    store: () => deviceInventory && catalog.ready() ? threads.store : null,
    native: () => catalog.reviewRows(),
    waitForReview: id => late.conversations?.live.waitForReview(id),
    reviewRevision: summary => late.conversations?.live.reviewRevision(summary),
    summaries: () => late.conversations?.live.summaries() ?? [],
    hidden: () => threads.archives.hidden(),
    moving: thread => Boolean(movesUnderWay.of(thread)),
    changed: () => {
      ownLaunches(true)
      sessions.changed()
    },
  })
  declareSyncMethods(methods, uploads, syncReadings)
  declareThreadIndexMethods(methods, () => late.cloud)
  return { sessions, syncReadings, reportWindow, uploads, checkoutRepositories, deviceInventory, publicationOwner, enrollment, reportedRows, movesUnderWay, publication, historyIndex, UPLOADS_RETRY_MS, UPLOADS_RECONCILE_MS, syncAreas, repositories }
}
