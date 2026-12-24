import type { Entry } from "@mako/sessions"

/** A reader the host follows Sessions on: the sync daemon or the catalog worker over their wire, or a catalog in this process. */
export interface FollowReader {
  /**
   * Follows `path` from `fromByte`, in place of any follow of it there, until the returned stop. The reader says what
   * follows through `ReaderFollows.entries`, and that it ended the follow through `ReaderFollows.ended`.
   */
  follow(path: string, fromByte: number): () => void
}

interface ReaderFollowsDeps {
  /** The viewer's Session grew: its entries since the last, or all of them again from `replaceFrom` when `replace`. */
  entries(path: string, entries: Entry[], replace: boolean, replaceFrom?: number): void
  /** The viewer's Session is to be paged again: a new reader serves it, or the reader ended its follow. */
  reset(path: string): void
  /** Where a Session's row says it ends now, which an agent run's follow goes on from. */
  bytes(path: string): number
}

/**
 * The Sessions the host follows on the reader serving it: the one open in the viewer, whose entries go to the desk,
 * and those agent runs follow (`followWrites`), whose entries go nowhere. A follow makes the catalog read each write as
 * it lands, where a Session nobody follows is looked at once a pace. Each path is followed once on the reader, whoever
 * asks: the sync daemon keeps one follow a path for this host, so a second follow of a path took the first's place, and
 * its end ended both.
 */
export class ReaderFollows {
  private reader: FollowReader | null = null
  private viewer: string | null = null
  /** How many agent runs follow each path. */
  private readonly writers = new Map<string, number>()
  /** Each path followed on the reader, with what ends that follow. */
  private readonly served = new Map<string, () => void>()

  private readonly deps: ReaderFollowsDeps

  constructor(deps: ReaderFollowsDeps) {
    this.deps = deps
  }

  /** Whether `path` is followed on the reader now. */
  serves(path: string): boolean {
    return this.served.has(path)
  }

  /**
   * `reader` serves from now, or none does. The last reader's follows went with it: a viewer it served pages its Session
   * again from the new one, and the agent runs' are followed there from where their rows stand.
   */
  adopt(reader: FollowReader | null): void {
    const last = this.reader
    if (reader === last) return
    this.reader = reader
    this.served.clear()
    if (!reader) return
    // A viewer that followed while no reader served is followed once one does, by whoever asked (`followThread`).
    if (this.viewer && last) this.deps.reset(this.viewer)
    for (const path of this.writers.keys()) this.serve(path, this.deps.bytes(path))
  }

  /** The viewer opened `path` from `fromByte`, in place of what it followed before. */
  followViewer(path: string, fromByte: number): void {
    const previous = this.viewer
    this.viewer = path
    if (previous && previous !== path) this.release(previous)
    this.serve(path, fromByte)
  }

  unfollowViewer(): void {
    const previous = this.viewer
    this.viewer = null
    if (previous) this.release(previous)
  }

  /** Follows `path` for an agent run until the returned stop. Several may follow one path, the viewer too. */
  followWrites(path: string): () => void {
    const count = this.writers.get(path) ?? 0
    this.writers.set(path, count + 1)
    if (!this.served.has(path)) this.serve(path, this.deps.bytes(path))
    let stopped = false
    return () => {
      if (stopped) return
      stopped = true
      const left = (this.writers.get(path) ?? 1) - 1
      if (left > 0) return void this.writers.set(path, left)
      this.writers.delete(path)
      this.release(path)
    }
  }

  /** What the reader read of a followed Session: the viewer's goes to the desk, an agent run's nowhere. */
  entries(path: string, entries: Entry[], replace: boolean, replaceFrom?: number): void {
    if (path === this.viewer) this.deps.entries(path, entries, replace, replaceFrom)
  }

  /**
   * The reader ended its follow of `path` for its reader to page the Session again (a rewrite only a whole read could
   * follow): the viewer is told, and follows again; an agent run's goes on from the Session's end.
   */
  ended(path: string): void {
    this.served.delete(path)
    if (path === this.viewer) this.deps.reset(path)
    if (this.writers.has(path)) this.serve(path, this.deps.bytes(path))
  }

  /** Every follow ends with the reader; the agent runs' are followed again on the next one. */
  stop(): void {
    this.viewer = null
    this.reader = null
    this.served.clear()
  }

  private serve(path: string, fromByte: number): void {
    this.served.get(path)?.()
    this.served.delete(path)
    if (this.reader) this.served.set(path, this.reader.follow(path, fromByte))
  }

  /** Ends the follow of `path` once neither the viewer nor any agent run follows it. */
  private release(path: string): void {
    if (path === this.viewer || this.writers.has(path)) return
    this.served.get(path)?.()
    this.served.delete(path)
  }
}
