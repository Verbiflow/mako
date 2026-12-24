/** A reader the host watches Sessions' writes on: the sync daemon or the catalog worker over their wire, or a catalog in this process. */
export interface WritesReader {
  /** Watches `path` until the returned stop. The reader says each change through `WriteWatches.written`. */
  watch(path: string): () => void
}

/**
 * The Sessions agent runs watch for writes on the reader serving the host (`ThreadCatalog.watchWrites`). The reader
 * only says a Session's files changed, and each run reads its own tail; nothing is decoded or sent for it, and its row
 * keeps the pace of a Session nobody reads. Each path is watched once on the reader, however many runs ask, and the
 * watches go on from a new reader as they were: a watch has no place in the file to go on from, so a reader that
 * doesn't list the Session yet, or a store a follow would page again whole, costs it nothing.
 */
export class WriteWatches {
  private reader: WritesReader | null = null
  /** Each watched path, with every run's callback. */
  private readonly watchers = new Map<string, Set<() => void>>()
  /** Each path watched on the reader, with what ends that watch. */
  private readonly served = new Map<string, () => void>()

  /** `reader` serves from now, or none does: the last reader's watches went with it, and each goes on from this one. */
  adopt(reader: WritesReader | null): void {
    if (reader === this.reader) return
    this.reader = reader
    this.served.clear()
    if (reader) for (const path of this.watchers.keys()) this.served.set(path, reader.watch(path))
  }

  /** Calls `onWrite` when `path` changes, until the returned stop, which is safe to call twice. */
  watch(path: string, onWrite: () => void): () => void {
    const listener = () => onWrite()
    const listeners = this.watchers.get(path) ?? new Set<() => void>()
    listeners.add(listener)
    this.watchers.set(path, listeners)
    if (this.reader && !this.served.has(path)) this.served.set(path, this.reader.watch(path))
    return () => {
      if (!listeners.delete(listener) || listeners.size > 0 || this.watchers.get(path) !== listeners) return
      this.watchers.delete(path)
      this.served.get(path)?.()
      this.served.delete(path)
    }
  }

  /** The reader says `path` changed. */
  written(path: string): void {
    for (const listener of [...(this.watchers.get(path) ?? [])]) listener()
  }

  /** The reader stopped, and its watches with it; each goes on from the next one (`adopt`). */
  stop(): void {
    this.reader = null
    this.served.clear()
  }
}
