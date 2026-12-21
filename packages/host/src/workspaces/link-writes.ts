import { stat } from "node:fs/promises"
import { join } from "node:path"
import type { AppKey } from "../contracts/thread-environments.js"
import type { WatchBackend, WatchSubscription } from "./watch-backend.js"
import { throughLinks, type LinkReach } from "./worktree-carry.js"

/** What changed in the main checkout inside what a worktree's links reach; `lost` when some of it may not have been heard. */
export interface LinkWritten {
  root: string
  paths: string[]
  lost: boolean
}

/** Changed paths kept for each app: a report names a few and counts the rest. */
const PATHS_KEPT = 1_000

interface Following {
  reach: LinkReach
  paths: Set<string>
  lost: boolean
  /** A linked file as it was; a folder is watched instead. */
  files: Map<string, string>
  watches: WatchSubscription[]
  ended: boolean
}

/**
 * Hears what is written into the main checkout through a worktree's links while its app runs: a linked folder by a live
 * watch, a linked file by comparing it with how it was. Both cost nothing while nothing changes, and stop with the app.
 */
export class LinkWrites {
  private readonly following = new Map<AppKey, Following>()
  private readonly watch: WatchBackend

  constructor(watch: WatchBackend) {
    this.watch = watch
  }

  /** Follows what `reach` names from now on, in place of what this app followed before; nothing linked follows nothing. */
  async begin(app: AppKey, reach: LinkReach): Promise<void> {
    this.end(app)
    if (!reach.entries.length) return
    const followed: Following = { reach, paths: new Set(), lost: false, files: new Map(), watches: [], ended: false }
    this.following.set(app, followed)
    const lose = () => { followed.lost = true }
    await Promise.all(reach.entries.map(async ({ entry, folder }) => {
      const path = join(reach.root, entry)
      if (!folder) return void followed.files.set(path, await versionOf(path))
      try {
        const watching = await this.watch(path, [], {
          events: (events) => this.heard(followed, events.map((event) => event.path)),
          dropped: lose,
          gone: lose,
          muted: (muted) => { if (muted) lose() },
        })
        if (followed.ended) await watching.unsubscribe()
        else followed.watches.push(watching)
      } catch {
        lose()
      }
    }))
  }

  /** What was written so far; undefined for an app with nothing linked. */
  async written(app: AppKey): Promise<LinkWritten | undefined> {
    const followed = this.following.get(app)
    if (!followed) return undefined
    for (const [path, before] of followed.files) if (await versionOf(path) !== before) this.heard(followed, [path])
    return { root: followed.reach.root, paths: [...followed.paths].sort(), lost: followed.lost }
  }

  end(app: AppKey): void {
    const followed = this.following.get(app)
    if (!followed) return
    this.following.delete(app)
    followed.ended = true
    for (const watching of followed.watches) void watching.unsubscribe().catch(() => {})
  }

  private heard(followed: Following, paths: readonly string[]): void {
    for (const path of throughLinks(followed.reach, paths)) if (followed.paths.size < PATHS_KEPT) followed.paths.add(path)
  }
}

/** A file's identity and content as its stat tells them; empty while it isn't there. */
async function versionOf(path: string): Promise<string> {
  const found = await stat(path).catch(() => undefined)
  return found ? `${found.ino}:${found.size}:${found.mtimeMs}` : ""
}
