import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import type { Git } from "@mako/git"
import type { WatchBackend, WatchListener, WatchSubscription } from "./watch-backend.js"

/** A position in what was heard: a number that only grows while the process runs. */
export type HistoryMark = number

export interface HistoryRead {
  paths: string[]
  lost: string[]
}

/** What changed on disk since a position. */
export interface FileHistory {
  /** Where the history stands now. */
  mark(): HistoryMark
  /**
   * Every path under `roots` changed after `mark` and before the call, but for those under an `exclude` folder; `lost`
   * roots may have changes it missed.
   */
  since(mark: HistoryMark, roots: readonly string[], options?: { exclude?: readonly string[] }): Promise<HistoryRead>
  /** Starts hearing `roots` now, so a later mark covers them. */
  follow(roots: readonly string[]): void
}

/**
 * What changed in a checkout since its last checkpoint, where reading the whole working tree again is slow: a woken
 * cloud machine reads it from a cold page cache, 4.7 s for Mako's 6,738 files against 42 ms warm, and the turn waited
 * for it before its model was asked. A person's own computer reads it warm, so there every checkpoint looks at the
 * working tree itself (`docs/files.md`).
 *
 * This history is what live watches heard, kept for as long as the process runs. A repository a checkpoint is taken
 * of is watched from then on (`follow`), through the host's watcher child, its Git-ignored folders and `.git` left
 * unwatched (inotify spends one watch on each folder it watches). A mark is a position in what was heard; a read
 * names every path heard after it. A pause of the machine pauses the kernel and this process together, so a watch
 * kept across it misses nothing; a copy of the machine copies both.
 *
 * Correctness comes first: a change missed must never let a checkpoint be reused, so a root reads as `lost` (and its
 * turn captures whole, as before) unless its watch was live at the mark and nothing since could have dropped an
 * event. parcel's inotify backend drops a kernel queue overflow without a word, and the queue is the watcher child's,
 * shared by every watch in it. An overflow needs 16,384 queued events, and whoever's they were, their watch hears
 * them all once the queue is read: so a delivery of `BURST_EVENTS` or more to any watch in the child (`over`), a
 * drop, a silence or a restart counts as lost for every root. The same burst on a watched root's own folder
 * (an install, a large checkout) also has Git asked again, at most once a minute, which folders it ignores; when
 * those changed, the root is watched again without them, so the watches an install's folders took are given back.
 *
 * A read waits until everything that happened before it has been heard: it writes a sentinel into a scratch folder of
 * its own, watched in the same child, and waits to hear it, twice, so the second is in a later delivery than any
 * event queued before the read began.
 */

/** A delivery this large to any watch may follow a kernel queue overflow, which parcel's inotify backend doesn't say. */
export const BURST_EVENTS = 512
/** Paths kept per root; past it the oldest go, and a mark older than them reads as lost. Above `MAX_INCREMENT`. */
const KEPT_PATHS = 4_096
/** Roots watched at once; the least recently asked goes past it. */
const ROOTS_KEPT = 16
/** Git-ignored folders left unwatched per root: the first, which hold the most. Past it, more watches, never less heard. */
const IGNORED_KEPT = 256
/** How long a read waits to hear each sentinel: within the checkpoint's own wait for history. */
const SENTINEL_MS = 400
/** A root that couldn't be watched is tried again no sooner than this, and its ignored folders read again no sooner. */
const RETRY_MS = 60_000

interface Root {
  /** The real path watched, which events name; the root as asked may differ by a link. */
  real: string
  subscription?: Promise<WatchSubscription | undefined>
  /** The position at which its watch was live; undefined until it is. */
  liveSince?: number
  /** The last position at which it may have missed something. */
  brokenAt: number
  muted: boolean
  /** Each path heard, at the position it was last heard, oldest first. */
  changed: Map<string, number>
  /** The newest position a path was dropped from `changed` at, past `KEPT_PATHS`. */
  trimmedThrough: number
  askedAt: number
  failedAt?: number
  /** The Git-ignored folders its watch leaves out, and when Git was last asked for them after a burst. */
  ignored: string[]
  ignoredReadAt: number
}

export class LiveHistory implements FileHistory {
  private position = 0
  /** The last position any watch in the child may have missed something at. */
  private brokenAt = 0
  private readonly roots = new Map<string, Root>()
  private backend: WatchBackend | undefined
  private sentinels: { folder: string; subscription: Promise<WatchSubscription | undefined>; next: number; waiting: Map<string, () => void> } | undefined
  private closed = false

  private readonly git: Git
  private readonly now: () => number

  constructor(git: Git, now: () => number = Date.now) {
    this.git = git
    this.now = now
  }

  /**
   * `inner`, with every tree watch made through it heard for bursts, drops and silences; and the backend this history
   * watches its roots and its sentinel through.
   */
  over<Backend extends WatchBackend>(inner: Backend): Backend {
    this.backend = inner
    const backend: WatchBackend = (root, ignore, listener, native) => native
      ? inner(root, ignore, listener, native)
      : inner(root, ignore, {
        events: (events) => {
          if (events.length >= BURST_EVENTS) this.broken()
          listener.events(events)
        },
        dropped: (reason) => {
          this.broken()
          listener.dropped(reason)
        },
        gone: () => listener.gone(),
        muted: (muted) => {
          this.broken()
          listener.muted(muted)
        },
        ...listener.late && { late: (late: boolean) => listener.late?.(late) },
      })
    return Object.assign(backend, inner)
  }

  /** Watches `roots` from now on, if they aren't already: a checkpoint of one is about to be taken. */
  follow(roots: readonly string[]): void {
    for (const root of roots) {
      const held = this.roots.get(root)
      if (held) {
        held.askedAt = this.now()
        if (held.subscription || (held.failedAt !== undefined && this.now() - held.failedAt < RETRY_MS)) continue
        this.watch(root, held)
        continue
      }
      let real: string
      try {
        real = realpathSync(root)
      } catch {
        continue
      }
      const entry: Root = { real, brokenAt: 0, muted: false, changed: new Map(), trimmedThrough: 0, askedAt: this.now(), ignored: [], ignoredReadAt: 0 }
      this.roots.set(root, entry)
      this.watch(root, entry)
      this.forgetOldest()
    }
  }

  mark(): HistoryMark {
    return this.position
  }

  async since(from: HistoryMark, roots: readonly string[], options?: { exclude?: readonly string[] }): Promise<HistoryRead> {
    await this.caughtUp()
    const paths: string[] = []
    const lost: string[] = []
    for (const root of roots) {
      const entry = this.roots.get(root)
      if (!entry || entry.liveSince === undefined || entry.liveSince > from || entry.muted || entry.brokenAt > from || this.brokenAt > from || entry.trimmedThrough > from) {
        lost.push(root)
        this.follow([root])
        continue
      }
      entry.askedAt = this.now()
      for (const [path, at] of entry.changed) {
        if (at <= from) continue
        const named = entry.real === root ? path : root + path.slice(entry.real.length)
        if (options?.exclude?.some((folder) => inside(named, folder))) continue
        paths.push(named)
      }
    }
    return { paths, lost }
  }

  async close(): Promise<void> {
    this.closed = true
    const subscriptions = [...this.roots.values()].map((entry) => entry.subscription)
    this.roots.clear()
    const sentinels = this.sentinels
    this.sentinels = undefined
    await Promise.all([...subscriptions, sentinels?.subscription].map((subscription) => subscription?.then((held) => held?.unsubscribe()).catch(() => {})))
    if (sentinels) rmSync(sentinels.folder, { recursive: true, force: true })
  }

  /** Any watch in the child may have missed something: every root's marks before now read as lost. */
  private broken(): void {
    this.brokenAt = ++this.position
  }

  /** Watches `root` with its Git-ignored folders left out (`ignored`, read now when not given). */
  private watch(root: string, entry: Root, ignored?: string[]): void {
    const backend = this.backend
    if (!backend || this.closed) return
    const previous = entry.subscription
    const subscribing: Promise<WatchSubscription | undefined> = (ignored ? Promise.resolve(ignored) : this.ignoredFolders(entry.real)).then((folders) => {
      entry.ignored = folders
      return backend(entry.real, [join(entry.real, ".git"), ...folders], {
        events: (events) => {
          if (entry.subscription !== subscribing) return
          if (events.length < BURST_EVENTS) {
            for (const event of events) this.heard(entry, event.path)
            return
          }
          entry.brokenAt = ++this.position
          this.ignoredChanged(root, entry)
        },
        dropped: () => {
          entry.brokenAt = ++this.position
        },
        gone: () => {
          if (this.roots.get(root) !== entry) return
          this.roots.delete(root)
          void subscribing.then((held) => held?.unsubscribe()).catch(() => {})
        },
        muted: (muted) => {
          entry.muted = muted
          entry.brokenAt = ++this.position
        },
      })
    }).then((subscription) => {
      if (entry.subscription !== subscribing || this.closed) {
        void subscription.unsubscribe().catch(() => {})
        return undefined
      }
      entry.liveSince = ++this.position
      entry.failedAt = undefined
      // The watch it replaces goes once this one hears: nothing written between them is missed.
      void previous?.then((held) => held?.unsubscribe()).catch(() => {})
      return subscription
    }, () => {
      if (entry.subscription === subscribing) {
        entry.subscription = undefined
        entry.liveSince = undefined
        entry.failedAt = this.now()
      }
      void previous?.then((held) => held?.unsubscribe()).catch(() => {})
      return undefined
    })
    entry.subscription = subscribing
    // Until it's live, nothing it would hear is trusted.
    entry.liveSince = undefined
  }

  /**
   * After a burst on `root`: whether Git ignores other folders now (an install made one), asked at most once in
   * `RETRY_MS`; if so, it's watched again without them. A burst that changed nothing Git ignores keeps its watch.
   */
  private ignoredChanged(root: string, entry: Root): void {
    if (this.now() - entry.ignoredReadAt < RETRY_MS) return
    entry.ignoredReadAt = this.now()
    void this.ignoredFolders(entry.real).then((folders) => {
      if (this.roots.get(root) !== entry || folders.join("\0") === entry.ignored.join("\0")) return
      this.watch(root, entry, folders)
    })
  }

  private heard(entry: Root, path: string): void {
    const at = ++this.position
    entry.changed.delete(path)
    entry.changed.set(path, at)
    if (entry.changed.size <= KEPT_PATHS) return
    const [oldest, was] = entry.changed.entries().next().value!
    entry.changed.delete(oldest)
    entry.trimmedThrough = Math.max(entry.trimmedThrough, was)
  }

  /** The folders Git ignores in `real`, at most `IGNORED_KEPT`: unwatched, since nothing in them is ever captured. */
  private async ignoredFolders(real: string): Promise<string[]> {
    const listed = await this.git.run({ cwd: real, args: ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], read: true, background: true }).catch(() => undefined)
    if (!listed) return []
    return listed.stdout.toString("utf8").split("\0").filter((path) => path.endsWith("/")).slice(0, IGNORED_KEPT).map((path) => join(real, path.slice(0, -1)))
  }

  private forgetOldest(): void {
    while (this.roots.size > ROOTS_KEPT) {
      let oldest: [string, Root] | undefined
      for (const each of this.roots) if (!oldest || each[1].askedAt < oldest[1].askedAt) oldest = each
      if (!oldest) return
      this.roots.delete(oldest[0])
      void oldest[1].subscription?.then((held) => held?.unsubscribe()).catch(() => {})
    }
  }

  /** Waits until everything before this call has been heard: two sentinels, each heard in its own delivery. */
  private async caughtUp(): Promise<void> {
    const sentinels = this.sentinel()
    await sentinels.subscription.then((held) => {
      if (!held) throw new Error("The history's sentinel folder isn't watched.")
    })
    for (let round = 0; round < 2; round++) {
      const path = join(sentinels.folder, `s-${sentinels.next++}`)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          sentinels.waiting.delete(path)
          reject(new Error(`The file system's history didn't catch up within ${SENTINEL_MS} ms.`))
        }, SENTINEL_MS)
        sentinels.waiting.set(path, () => {
          sentinels.waiting.delete(path)
          clearTimeout(timer)
          resolve()
        })
        writeFile(path, "").catch(reject)
      })
      await rm(path, { force: true })
    }
  }

  private sentinel(): NonNullable<LiveHistory["sentinels"]> {
    if (this.sentinels) return this.sentinels
    const backend = this.backend
    if (!backend) throw new Error("The history has no watcher to hear through.")
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "mako-live-history-")))
    const waiting = new Map<string, () => void>()
    const listener: WatchListener = {
      events: (events) => {
        for (const event of events) waiting.get(event.path)?.()
      },
      dropped: () => {},
      gone: () => {
        if (this.sentinels?.folder === folder) this.sentinels = undefined
      },
      muted: () => {},
    }
    const subscription = backend(folder, [], listener).catch(() => {
      if (this.sentinels?.folder === folder) this.sentinels = undefined
      rmSync(folder, { recursive: true, force: true })
      return undefined
    })
    this.sentinels = { folder, subscription, next: 0, waiting }
    return this.sentinels
  }
}

function inside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep)
}
