import { join } from "node:path"
import type { MethodTable } from "../base/methods.js"
import { hostWarn } from "../base/host-log.js"
import type { HostJobs, JobDemand } from "../base/host-jobs.js"
import { SessionMemory, sessionMemoryPath, type SessionMemoryHost } from "./session-memory.js"
import { openThreadStore, threadStorePath, type ThreadStore } from "./store.js"
import { formatsKey, storeFormats } from "./store-formats.js"
import type { StoreFormats } from "../contracts/store-formats.js"
import { storeWriter } from "@mako/sessions/store-format"
import { makoRecords } from "@mako/sessions/record-streams"
import { followOtherHosts } from "./groups-follow.js"
import { threadCatalog, type ThreadCatalog, type ThreadCatalogDeps, type ThreadFileHomes } from "./catalog.js"
import { WorktreeOrigins } from "./worktree-origins.js"
import { ThreadArchives } from "./archives.js"
import { ThreadLifecycle, followNativeArchives, type LiveThreads, type NativeQueue, type TargetIdentity } from "./lifecycle.js"
import { declareThreadLifecycleMethods } from "./lifecycle-methods.js"
import { declareThreadGroupMethods } from "./group-methods.js"
import { declareThreadTitleMethods } from "./title-methods.js"
import { declareThreadMarkMethods } from "./mark-methods.js"
import { declareChatFolderMethods } from "./chat-folder-methods.js"
import { Lineage } from "./lineage.js"
import { daemonLoginChoice, setDaemonLogin, type DaemonApp } from "./daemon-login.js"
import type { HostEnvironment } from "../base/host-environment.js"
import type { ThreadHarnesses } from "./harnesses.js"
import type { ThreadChildContext, ThreadContextOptions } from "../contracts/conversation-session.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import type { ThreadTitleEntry } from "../contracts/thread-titles.js"
import type { FileReadPurpose } from "../contracts/git-workspace-search.js"
import { defaultCatalogIdentity, loadedCatalogCode, makoViews } from "@mako/sessions"

export type { ThreadCatalog, ThreadFileHomes } from "./catalog.js"
export type { ThreadLifecycle, LiveThreads, NativeQueue } from "./lifecycle.js"
export { SessionMemory, SessionHeldError, type ConversationEndpoint, type ConversationRoute, type SessionFacts } from "./session-memory.js"
export type { ApexMessage, SessionPublication, JournalFacts, KeptAnswer, KeptMark, KeptPullWake, MoveBegan, QueuedSpawn, SourceRef, ThreadStore } from "./store.js"
export { realNativePath, SharedMovePlaceError, uniqueName } from "./store.js"
export { ThreadTitler } from "./thread-titler.js"
export { ThreadIndex, cloudRow, listedRow, type CloudThreadIndexItem, type ThreadIndexDeps } from "./thread-index.js"
export { IssueLinks, ISSUE_WATCH_EVERY_MS, type MentionedIssue } from "./issue-links.js"
export { doneEndsAtWork, turnCarrier } from "./mark-methods.js"
export { conversationNamed } from "./thread-handles.js"
export { discardChatFolder, ensureChatsRoot, newChatFolder, standsForNoProject } from "./chat-folders.js"
export { nativeSessionPath, type NativeSourceIdentity } from "./native-source.js"
export type {
  MakoProcesses,
  ProviderActivityResult,
  ProviderActivitySession,
  ProviderActivityStatus,
  ProviderProbeTarget,
  ProviderProcessProbe,
  ThreadHarnesses,
} from "./harnesses.js"

/** The Thread store, the machine's catalog of sessions, and what each Session last ran as. */
export interface Threads {
  /**
   * Per-user, shared by every host on this Mac: what each native session last
   * ran as and which host has it live. Without it a thread started in the
   * installed app read "Model not recorded" in a development host and both
   * could open one store. Null when its file can't be opened.
   */
  memory: SessionMemory | null
  /**
   * Per-user like the ledger: which Session and Thread every journal and
   * native session belongs to, so every host names a conversation alike. A
   * fixture root keeps its own store; a fixture desk only reads the user's.
   */
  store: ThreadStore | null
  /** Why the store didn't open, or opened degraded. */
  storeProblem: string | undefined
  origins: WorktreeOrigins
  lineage: Lineage
  catalog: ThreadCatalog
  archives: ThreadArchives
  /** The app whose sync daemon the catalog reads through. */
  app: DaemonApp
  /** Every shared store's format for this build: which this host only reads because a newer Mako changed it. */
  formats(): StoreFormats
  /** After every reader has stopped: the ledger, the store and the archives close. */
  close(): void
}

export interface ThreadsDeps {
  /** Its data root, and `appData`, where a profile's Thread store is shared from. */
  environment: Pick<HostEnvironment, "dataRoot" | "appData" | "appName" | "development" | "userRoot"> & DaemonApp
  /** A fixture desk's Threads read the user's stores and write none. */
  readOnly: boolean
  /** How this host is named in the session ledger every host on this Mac reads. */
  ledger: SessionMemoryHost
  harnesses: ThreadHarnesses
  readFile: ThreadCatalogDeps["readFile"]
  emit(event: HostEvent): void
  jobs: HostJobs
  /** On while any client is subscribed to events; other hosts' Thread changes are followed only for subscribers. */
  subscribed: JobDemand
  /** On while agents work here: with `subscribed`, who reads what the harnesses' processes do (`ThreadCatalogDeps.activityNeeds`). */
  atWork?: JobDemand
}

export function openThreads({ environment, readOnly, ledger, harnesses, readFile, emit, jobs, subscribed, atWork }: ThreadsDeps): Threads {
  const { dataRoot, appData, userRoot } = environment
  const catalogCode = loadedCatalogCode()
  // How this build names itself in a store whose format it raises, so an older build can say which Mako changed it.
  const writer = storeWriter(environment)
  const memory = openSessionMemory(userRoot, ledger, readOnly, jobs, writer)
  const threadsPath = threadStorePath(userRoot)
  // A Thread is one conversation (`docs/one-conversation.md`). `MAKO_ONE_CONVERSATION=0` is the way back's switch:
  // after `undoThreadSplits`, a host started with it groups Sessions as builds before did.
  const oneConversation = process.env.MAKO_ONE_CONVERSATION !== "0"
  const { store, problem } = openThreadStore(threadsPath, { readOnly, writer, oneConversation, versionPerTurn: true })
  if (problem) hostWarn("threads", "Thread store problem", { problem })
  const formats = () => storeFormats({
    threads: store,
    threadsPath,
    memory,
    memoryPath: sessionMemoryPath(userRoot),
    records: makoRecords(userRoot),
    views: makoViews(userRoot),
    archive: join(userRoot, "archive"),
  })
  const stopFollowing = store
    ? followOtherHosts(store, emit, {
      jobs,
      subscribed,
      formats: {
        // Every shared store: the record store, unread index and kept outputs are another process's to write, so their files are read.
        read: formats,
        key: formatsKey,
        changed: (standing) => emit({ type: "store-formats", formats: standing }),
      },
    })
    : () => {}
  const origins = new WorktreeOrigins(join(userRoot, "worktree-origins.json"))
  const lineage = new Lineage(join(dataRoot, "lineage.json"))
  const archives = new ThreadArchives(join(dataRoot, "thread-archives.sqlite"))
  return {
    memory,
    store,
    storeProblem: problem,
    origins,
    lineage,
    catalog: threadCatalog({
      dataRoot,
      userRoot,
      isolated: environment.isolated,
      profiles: { appData, app: environment.appName },
      app: environment,
      sessionMemory: memory,
      threadStore: store,
      worktreeOrigins: origins,
      lineage,
      harnesses,
      readFile,
      catalogIdentity: () => defaultCatalogIdentity(join(userRoot, "archive"), catalogCode),
      jobs,
      readOnly,
      writer,
      activityNeeds: atWork ? [subscribed, atWork] : [subscribed],
      emit,
    }),
    archives,
    app: environment,
    formats,
    close() {
      void origins.flush()
      memory?.close()
      stopFollowing()
      store?.close()
      archives.close()
    },
  }
}

function openSessionMemory(userRoot: string, ledger: SessionMemoryHost, readOnly: boolean, jobs: HostJobs, writer: string): SessionMemory | null {
  try {
    const memory = new SessionMemory(sessionMemoryPath(userRoot), ledger, { readOnly, writer, versionPerTurn: true })
    memory.startHeartbeat(jobs)
    return memory
  } catch (error) {
    hostWarn("memory", "ledger unavailable", { error: error instanceof Error ? error.message : String(error) })
    return null
  }
}

export interface ThreadMethodsDeps {
  publicationOwner?: () => string | undefined
  threads: Threads
  live: LiveThreads & { announceGroup(thread: string): void }
  native: NativeQueue
  /** Ends a headless run on a native session, given the token its stop control was shown. */
  nativeStops: { token(path: string): string | null; abort(path: string, token: string): void }
  homes: ThreadFileHomes | null
  emit(event: HostEvent): void
  /** A Thread was archived here: what it held (a simulator) lets go. */
  archivedThread?(identity: TargetIdentity): void
  /** Asks a Thread's generated title again (`ThreadTitler.regenerate`), once titles are open. */
  regenerateTitle?(thread: ThreadId): Promise<ThreadTitleEntry | undefined>
}

/** Cross-harness threads: every agent's sessions on this machine, and what becomes of them. */
export function declareThreadMethods(methods: MethodTable, { threads, live, native, nativeStops, homes, emit, archivedThread, publicationOwner, regenerateTitle }: ThreadMethodsDeps): ThreadLifecycle {
  const { catalog, store, archives } = threads
  methods.handle("mako:threads", async (filter?: { cwd?: string; harness?: string }) => {
    // A caller that hears no events (a command line) is told what the harnesses' processes do now; a window's list
    // doesn't wait, and hears it as events.
    const activity = await catalog.activityNow("listing")
    // A catalog just read is placed in Threads a slice at a time: the rail waits for its rows rather than place them here.
    await catalog.railPlaced()
    return { ready: catalog.ready(), threads: catalog.rail(filter), activity }
  })
  methods.handle("mako:thread-open", (path: string) => catalog.open(path))
  methods.handle("mako:thread-file", (threadPath: string, filePath: string, purpose?: FileReadPurpose) =>
    catalog.readFile(threadPath, filePath, homes ?? undefined, purpose)
  )
  methods.handle("mako:thread-page", (path: string, before?: number, limit?: number) => catalog.viewPage(path, before, limit))
  methods.handle("mako:thread-preview", (path: string) => catalog.viewPreview(path))
  methods.handle("mako:thread-entry", (path: string, id: string) => catalog.entry(path, id))
  methods.handle("mako:thread-original", (path: string, id: string) => catalog.original(path, id))
  /**
   * The child agents a session started (subagents, spawned threads), from its
   * harness's store and Mako's archive, never from a live roster: each with
   * the call that started it and where its transcript is. A child opens with
   * `mako:thread-page` by its path and is followed with
   * `mako:thread-child-follow`.
   */
  methods.handle("mako:thread-children", (path: string) => catalog.children(path))
  methods.handle("mako:thread-child-follow", (path: string, fromByte: number) => catalog.followChild(path, fromByte))
  methods.handle("mako:thread-child-unfollow", () => catalog.unfollowChild())
  methods.handle("mako:thread-contexts", async (paths: string[], options?: ThreadContextOptions) =>
    Promise.all(paths.map(async (path) => {
      const prepare = (at: string) => catalog.transcriptArtifact(at)
      const context = await prepare(path)
      if (!context || !options?.children) return context
      // Each child is its own context, linked to the session; a missing one stays listed without one.
      const listed = (await catalog.children(path))?.children ?? []
      const children = await Promise.all(listed.map(async (child): Promise<ThreadChildContext> => {
        const prepared = child.path ? await prepare(child.path).catch(() => null) : null
        return prepared ? { child, context: prepared } : { child }
      }))
      return { ...context, children }
    }))
  )
  methods.handle("mako:thread-follow", (path: string, fromByte: number) => catalog.follow(path, fromByte))
  methods.handle("mako:thread-unfollow", () => catalog.unfollow())
  methods.handle("mako:thread-remember-mode", (path: string, modeId: string) => catalog.rememberMode(path, modeId))
  methods.handle("mako:daemon-status", () => catalog.daemonStatus())
  methods.handle("mako:session-reader-history", () => catalog.readerHistory())
  methods.handle("mako:store-formats", () => threads.formats())
  methods.handle("mako:daemon-login", () => daemonLoginChoice(threads.app))
  methods.handle("mako:daemon-login-set", (enabled: boolean) => setDaemonLogin(threads.app, enabled))

  const lifecycle = new ThreadLifecycle({
    live,
    archives,
    native,
    threads: () => catalog.list(),
    thread: (target) => catalog.thread(target),
    nativeToken: nativeStops.token,
    abortNative: nativeStops.abort,
    external: (path) => Boolean(catalog.activity()[path]),
    ...(archivedThread && { archivedThread }),
  })
  declareThreadLifecycleMethods(methods, lifecycle, archives, emit)
  followNativeArchives(lifecycle, (subscriber) => catalog.subscribe(subscriber), emit)
  declareThreadGroupMethods(methods, store, (thread) => live.announceGroup(thread), threads.storeProblem,
    (message) => hostWarn("threads", "a Thread group change failed", { error: message }), publicationOwner)
  declareThreadTitleMethods(methods, { store, emit, ...(regenerateTitle && { regenerate: regenerateTitle }) })
  declareThreadMarkMethods(methods, { store, emit })
  declareChatFolderMethods(methods)
  return lifecycle
}
export { declareUnreadRecordMethods, unreadReport } from "./unread-records.js"
