import type { ThreadArchives } from "./archives.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { LiveSummary } from "../contracts/live-conversations.js"
import type { NativeRequest } from "../contracts/native-requests.js"
import type { QueuedPromptEdit } from "../contracts/live-queue.js"
import type { ThreadRef } from "../contracts/conversation-session.js"
import { ARCHIVE_BUSY, busyFins, archivedByKeys, liveArchiveKeys, staleShownMarkers, threadArchiveKey, type ThreadTarget, type ThreadControls, type ArchiveCommand, type StopTarget, type ThreadArchiveSnapshot } from "../contracts/thread-lifecycle.js"

/** The conversation and the Session a lifecycle target names, as far as this host knows them. */
export type TargetIdentity = { conversationId?: string; sessionId?: string }

/** What archiving and stopping a Thread read and ask of the conversations live on this host. */
export interface LiveThreads {
  /** Every conversation, loaded or not: all a lifecycle reads of one, so archiving never reads a journal in. */
  summaries(): LiveSummary[]
  /**
   * Every conversation as listed, without what `summaries` adds to each (its Fins' rollup, its place): enough for the
   * keys an archive knows it by, which a Fin's ask reads on every batch of its Apex.
   */
  listed?(): LiveSummary[]
  /**
   * One conversation's line of `listed`, with none of the others' made: whether a Fin's conversation is archived is
   * asked for each Fin at every batch of its tree, and finding it among all of them was 3% of the thread.
   */
  listedOne?(id: string): LiveSummary | undefined
  blocksArchive(id: string): boolean
  activeRequest(id: string): string | null
  setArchived(id: string, archived: boolean): void
  stopRequest(id: string, requestId: string): Promise<boolean>
}

/** The headless runs waiting for a native session, which a stop pauses. */
export interface NativeQueue {
  list(): NativeRequest[]
  editQueued(edit: QueuedPromptEdit): NativeRequest[]
}

interface ThreadLifecycleDependencies {
  live: LiveThreads
  archives: ThreadArchives
  native: NativeQueue
  threads(): ThreadRef[]
  /**
   * The one row a target names, placed as `threads` places every row: by path, or by harness and native id. Without
   * it every look at a target annotates the whole catalog, which at a Fin's every batch was half the host's allocation.
   */
  thread?(target: { path: string } | { harness: string; nativeId: string }): ThreadRef | undefined
  nativeToken(path: string): string | null
  abortNative(path: string, token: string): void
  external(path: string): "active" | "needs-input" | "open" | false
  /** A Thread was archived here, by the conversation and Session it's known by. */
  archivedThread?(identity: TargetIdentity): void
}

export class ThreadLifecycle {
  private readonly dependencies: ThreadLifecycleDependencies
  constructor(dependencies: ThreadLifecycleDependencies) { this.dependencies = dependencies }

  private owner(target: ThreadTarget, listed = false, rows?: LiveSummary[]) {
    const live = this.dependencies.live
    if (listed && target.kind === "live" && live.listedOne) return live.listedOne(target.id)
    return (rows ?? (listed && live.listed ? live.listed() : live.summaries())).find((summary) => target.kind === "live"
      ? summary.session.id === target.id
      : target.kind === "file" ? summary.threadPath === target.path || summary.nativePaths?.includes(target.path)
      : (summary.session.harness === target.provider && summary.session.nativeId === target.nativeId) ||
        summary.nativeIds?.some(native => native.provider === target.provider && native.nativeId === target.nativeId))
  }

  private ref(target: ThreadTarget): ThreadRef | undefined {
    if (target.kind === "live") return undefined
    const one = this.dependencies.thread
    if (one) return one(target.kind === "file" ? { path: target.path } : { harness: target.provider, nativeId: target.nativeId })
    return this.dependencies.threads().find((ref) => target.kind === "file" ? ref.path === target.path : target.kind === "native" && ref.harness === target.provider && ref.nativeId === target.nativeId)
  }

  keys(target: ThreadTarget, ref = this.ref(target)): string[] {
    const keys = [threadArchiveKey(target)]
    if (ref) {
      keys.push(threadArchiveKey({ kind: "file", path: ref.path }))
      if (ref.nativeId) keys.push(threadArchiveKey({ kind: "native", provider: ref.harness, nativeId: ref.nativeId }))
    }
    // The conversation's own keys come from its listing (`liveArchiveKeys`), the same rule the Sessions report reads,
    // so neither reads the journal in: the report once loaded every conversation this host had, every second.
    const owner = this.owner(target, true)
    if (owner) keys.push(...liveArchiveKeys(owner))
    return [...new Set(keys)]
  }

  /** The conversation and the Session a target names, as far as this host knows them: what finds its cloud Thread. */
  identity(target: ThreadTarget): TargetIdentity {
    const owner = this.owner(target)
    const identity: TargetIdentity = {}
    const sessionId = this.ref(target)?.sessionId ?? owner?.sessionId
    const conversationId = target.kind === "live" ? target.id : owner?.session.id
    if (sessionId) identity.sessionId = sessionId
    if (conversationId) identity.conversationId = conversationId
    return identity
  }

  /** Whether the target sits with the archived ones, by every key it's known by. */
  archived(target: ThreadTarget): boolean {
    return archivedByKeys(this.keys(target), this.dependencies.archives.hidden(), this.ref(target))
  }

  controls(target: ThreadTarget): ThreadControls {
    const hidden = this.dependencies.archives.hidden()
    const archived = archivedByKeys(this.keys(target), hidden, this.ref(target))
    const owner = this.owner(target)
    const requestId = owner && this.dependencies.live.activeRequest(owner.session.id)
    if (owner && requestId) return { archived, stop: { kind: "live", id: owner.session.id, requestId }, external: false }
    const identity = target.kind === "native" ? target : { provider: owner?.session.harness, nativeId: owner?.session.nativeId }
    const one = this.dependencies.thread
    const ref = one
      ? (target.kind === "file" ? one({ path: target.path }) : identity.provider && identity.nativeId ? one({ harness: identity.provider, nativeId: identity.nativeId }) : undefined)
      : this.dependencies.threads().find((ref) => target.kind === "file" ? ref.path === target.path : ref.harness === identity.provider && ref.nativeId === identity.nativeId)
    const token = ref && this.dependencies.nativeToken(ref.path)
    return { archived, stop: ref && token ? { kind: "native", path: ref.path, token } : null, external: Boolean(owner?.session.connection === "disconnected" && ref && (ref.locked || ref.active || this.dependencies.external(ref.path))) }
  }

  /** Check every Session and descendant before any archive key, wait or Fin is changed. */
  private assertIdle(target: ThreadTarget, owner: LiveSummary | undefined, ref: ThreadRef | undefined, rows: LiveSummary[]) {
    const { live, native, nativeToken, external } = this.dependencies
    const root = owner?.threadId ?? ref?.threadId
    const family = new Set<string>()
    if (root) {
      const children = new Map<string, string[]>()
      for (const row of rows) {
        if (!row.parent || !row.threadId) continue
        const ids = children.get(row.parent.thread) ?? []
        ids.push(row.threadId)
        children.set(row.parent.thread, ids)
      }
      family.add(root)
      for (const id of family) for (const child of children.get(id) ?? []) family.add(child)
    }
    const paths = new Set<string>()
    if (ref) paths.add(ref.path)
    if (target.kind === "file") paths.add(target.path)
    if (target.kind === "live" && !owner && live.blocksArchive(target.id)) throw new Error(ARCHIVE_BUSY)
    for (const row of rows) {
      if (row !== owner && !(row.threadId && family.has(row.threadId))) continue
      if (row.session.status === "starting" || row.session.status === "running" || row.waitingOn ||
          busyFins(row.children) || live.blocksArchive(row.session.id)) throw new Error(ARCHIVE_BUSY)
      if (row.threadPath) paths.add(row.threadPath)
      for (const path of row.nativePaths ?? []) paths.add(path)
    }
    if (ref?.active) throw new Error(ARCHIVE_BUSY)
    if (!paths.size) return
    for (const request of native.list())
      if (paths.has(request.input.path) && (request.status === "dispatching" || request.status === "queued")) throw new Error(ARCHIVE_BUSY)
    for (const path of paths) {
      const activity = external(path)
      if (nativeToken(path) || activity === "active" || activity === "needs-input") throw new Error(ARCHIVE_BUSY)
    }
  }

  archive(command: ArchiveCommand) {
    const rows = this.dependencies.live.summaries()
    const owner = this.owner(command.target, false, rows)
    const ref = this.ref(command.target)
    if (command.archived) this.assertIdle(command.target, owner, ref, rows)
    const keys = this.keys(command.target, ref)
    const receipt = this.dependencies.archives.set(command, keys, ref)
    const hidden = keys.some(key => receipt.keys.includes(key))
    if (owner) this.dependencies.live.setArchived(owner.session.id, hidden)
    if (command.archived && hidden) this.dependencies.archivedThread?.(this.identity(command.target))
    return receipt
  }

  /**
   * Forget restores a harness has moved past. A Session restored here after
   * its harness archived it stays shown only for that archive: once the
   * harness brings it out, the next archive there archives it here too.
   * Mako's saved copy of a record its store dropped says nothing about the
   * harness, so it's never taken as a sign.
   */
  reconcileNativeArchives(refs: readonly ThreadRef[]): ThreadArchiveSnapshot | null {
    const markers = this.dependencies.archives.shown()
    if (markers.size === 0) return null
    // A restore through a live conversation marks its live key too, and a
    // row reaches that key only through the conversation that owns it.
    const throughLive = [...markers.keys()].some((key) => key.startsWith("live:"))
    const marked = (ref: ThreadRef) =>
      throughLive ||
      markers.has(threadArchiveKey({ kind: "file", path: ref.path })) ||
      (ref.nativeId !== undefined && markers.has(threadArchiveKey({ kind: "native", provider: ref.harness, nativeId: ref.nativeId })))
    const stale = refs
      .filter((ref) => !ref.archived && marked(ref))
      .flatMap((ref) => staleShownMarkers(this.keys({ kind: "file", path: ref.path }, ref), ref, markers))
    return this.dependencies.archives.forget(stale)
  }

  /** A path the catalog dropped can't show anything; Codex may archive to it again. */
  forgetRemovedPath(path: string): ThreadArchiveSnapshot | null {
    const markers = this.dependencies.archives.shown().get(threadArchiveKey({ kind: "file", path }))
    return markers ? this.dependencies.archives.forget(markers) : null
  }

  async stop(target: StopTarget): Promise<boolean> {
    if (target.kind === "live") return this.dependencies.live.stopRequest(target.id, target.requestId)
    if (this.dependencies.nativeToken(target.path) !== target.token) return false
    for (const request of this.dependencies.native.list())
      if (request.input.path === target.path && request.status === "queued")
        this.dependencies.native.editQueued({ requestId: request.input.id, expectedText: request.input.text, change: { kind: "pause" } })
    this.dependencies.abortNative(target.path, target.token)
    return true
  }
}

/**
 * Keep restores honest while the catalog reports: each row the host lists
 * or updates can end a restore, and every window hears the new snapshot.
 */
export function followNativeArchives(
  lifecycle: Pick<ThreadLifecycle, "reconcileNativeArchives" | "forgetRemovedPath">,
  subscribe: (subscriber: (event: HostEvent) => void) => () => void,
  emit: (event: HostEvent) => void
): () => void {
  return subscribe((event) => {
    const snapshot =
      event.type === "threads" ? lifecycle.reconcileNativeArchives(event.threads)
      : event.type === "thread-ref" ? lifecycle.reconcileNativeArchives([event.ref])
      : event.type === "thread-removed" ? lifecycle.forgetRemovedPath(event.path)
      : null
    if (snapshot) emit({ type: "thread-archives", snapshot })
  })
}
