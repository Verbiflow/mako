import type { Git } from "@mako/git"
import { homedir, tmpdir } from "node:os"
import { join, relative, resolve, sep } from "node:path"
import { chatsRoot } from "../base/chats.js"
import { QUIET_FOLDERS } from "../base/quiet-folders.js"
import { CALM_POLL_MS } from "../contracts/watcher-child.js"
import { pollTree, type TreePoll } from "./tree-poll.js"
import type { WatchBackend, WatchSubscription } from "./watch-backend.js"
import { onMac } from "../base/platform.js"
import { disk } from "../base/physical-files.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { existsSync, readdirSync, realpathSync } = disk

export const QUIET = new RegExp(`(^|/)(${QUIET_FOLDERS.map((name) => name.replace(".", "\\.")).join("|")})(/|$)`)
/** FSEventStreamSetExclusionPaths ignores the whole list when it holds more than eight. */
const MAX_EXCLUSIONS = 8
/** Enough packages to find a monorepo's dependency folders without reading a large folder's listing. */
const MAX_PACKAGES = 64
const QUIET_GLOBS = [`**/{${QUIET_FOLDERS.join(",")}}`, `**/{${QUIET_FOLDERS.join(",")}}/**`]
/**
 * How long a replaced subscription keeps delivering. A new FSEvents stream
 * starts from now, so what fseventsd had queued for the old one but not yet
 * sent, seconds of it on a busy Mac, comes from the old one alone; a longer
 * wait is a silence the watcher's canary answers by polling.
 */
const REPLACED_KEPT_MS = 30_000

function isQuietFolder(path: string): boolean {
  const segments = path.split("/")
  return segments.length <= 3 && QUIET_FOLDERS.some((name) => name === segments.at(-1))
}

export interface TreeWatch {
  /** Settles once changes are being heard; earlier ones may not be. */
  readonly ready: Promise<void>
  close(): void
}

/**
 * The quiet folders of `root` that exist now, most expensive first: its own,
 * then those of the packages directly inside it or inside `packages/`,
 * `apps/` and similar. At most eight, the most FSEvents excludes; with room
 * left, its own that don't exist yet: an exclusion holds for a folder made
 * later, so a new worktree's first install is never delivered at all.
 */
export function quietFoldersOf(root: string): string[] {
  const found: string[] = []
  const add = (folder: string) => {
    if (found.length < MAX_EXCLUSIONS && existsSync(folder)) found.push(folder)
  }
  for (const name of QUIET_FOLDERS) add(join(root, name))
  const packages: string[] = []
  for (const parent of [root, ...["packages", "apps", "libs"].map((name) => join(root, name))]) {
    let entries: string[]
    try {
      entries = readdirSync(parent, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !QUIET.test(entry.name))
        .map((entry) => join(parent, entry.name))
    } catch {
      continue
    }
    packages.push(...entries.slice(0, MAX_PACKAGES - packages.length))
  }
  for (const folder of packages) add(join(folder, "node_modules"))
  const later = QUIET_FOLDERS.map((name) => join(root, name)).filter((folder) => !found.includes(folder))
  return [...found, ...later].slice(0, MAX_EXCLUSIONS)
}

/** The machine's temporary folders as real paths: this process's `$TMPDIR` and the shared `/tmp` (`/private/tmp` on a Mac). */
function temporaryFolders(): string[] {
  const real = (path: string) => {
    try {
      return realpathSync(path)
    } catch {
      return resolve(path)
    }
  }
  return [...new Set([real(tmpdir()), real("/tmp")])]
}

/**
 * Whether `real` (a real path) is a temporary folder or a folder holding one. A folder inside one, such as a scratch
 * checkout, is not. Every process and test on the machine makes and deletes trees there, and @parcel/watcher's
 * FSEvents backend keeps each path a watch hears created in one map, walking all of it for every folder deleted: a
 * watch of the temporary folders (2026-11-18) spent a whole core in those walks, dropped the events it fell behind
 * on, and grew past a gigabyte in an hour and a half. `scripts/bench-temp-watch.ts` measures it.
 */
export function holdsTemporaryFolder(real: string): boolean {
  return temporaryFolders().some((folder) => folder === real || folder.startsWith(real === sep ? sep : real + sep))
}

/**
 * Report changes under `root`, as paths relative to it, without hearing
 * dependency or build folders at all: on macOS FSEvents drops the eight
 * largest before they leave `fseventsd`, on Linux inotify never watches
 * inside any of them. Node's recursive `fs.watch` can do neither; an
 * `npm install` delivered every file it wrote, to be filtered here.
 *
 * A quiet folder created after the watch starts and not excluded yet (the
 * first install of a package in it) makes it start over so the folder is
 * excluded too. The filesystem root, the home
 * folder, the Chats folder and the temporary folders (or a folder holding
 * one, see `holdsTemporaryFolder`) aren't watched: their churn is never one
 * project's.
 *
 * When the system drops events (FSEvents under load says "must be
 * re-scanned"), the watch keeps going and `onDropped("dropped")` says
 * anything may have changed. When nothing is delivered at all (a silent
 * fseventsd, a stalled watcher), changes are found by polling instead (see
 * `pollTree`), with `onDropped("polling")` on the way in and
 * `onDropped("listening")` on the way back out. When the watch can't start
 * or stops while the folder is still there (inotify out of watches, the
 * watcher child giving up), it's polling for good, after
 * `onDropped("dropped")`. `onError` means the folder went away.
 */
export function watchTree(
  git: Git, backend: WatchBackend & { paced?(poll: symbol, spacingMs: number | undefined): void }, root: string, onChange: (paths: string[]) => void, onError: () => void,
  onDropped?: (why: "dropped" | "polling" | "listening") => void,
): TreeWatch | undefined {
  const target = resolve(root)
  if (target === sep || target === resolve(homedir()) || target === chatsRoot()) return undefined
  let real: string
  try {
    real = realpathSync(target)
  } catch {
    return undefined
  }
  if (holdsTemporaryFolder(real)) return undefined
  let closed = false
  let excluded: string[] = []
  let subscription: Promise<WatchSubscription | undefined> = Promise.resolve(undefined)
  let generation = 0
  let poll: TreePoll | undefined
  /** The watch itself is gone, so polling is all there is. */
  let lost = false
  /** Subscriptions replaced, delivering what was queued for them until `REPLACED_KEPT_MS` is up. */
  const replaced = new Map<WatchSubscription, NodeJS.Timeout>()
  const stop = (old: WatchSubscription) => {
    clearTimeout(replaced.get(old))
    replaced.delete(old)
    void old.unsubscribe().catch(() => {})
  }

  /** Events come late, so the stream may be holding some back. */
  let late = false
  /** While `late`, a poll every `CALM_POLL_MS` beside the watch, unless `poll` already runs. */
  let calm: TreePoll | undefined
  const polled = (paths: string[]) => {
    const heard = paths.filter((path) => !QUIET.test(path))
    if (!closed && heard.length) onChange(heard)
  }
  /** Each poll's pace, told to the backend under a key of its own, so the host can say whether polling keeps up. */
  const pacing = () => {
    const key = Symbol(real)
    return (spacingMs: number | undefined) => backend.paced?.(key, spacingMs)
  }
  const calmly = () => {
    const wanted = late && !poll && !closed
    if (wanted && !calm) calm = pollTree(git, real, QUIET, polled, CALM_POLL_MS, pacing())
    else if (!wanted && calm) {
      calm.close()
      calm = undefined
    }
  }

  const fallBack = (why: "dropped" | "polling") => {
    if (closed || poll) return
    poll = pollTree(git, real, QUIET, polled, undefined, pacing())
    calmly()
    onDropped?.(why)
  }
  const recover = () => {
    if (!poll || lost) return
    poll.close()
    poll = undefined
    calmly()
    if (!closed) onDropped?.("listening")
  }
  const failed = () => {
    if (closed) return
    if (!existsSync(real)) return onError()
    lost = true
    if (poll) onDropped?.("dropped")
    fallBack("dropped")
  }

  // The next subscription starts before the previous one stops, which is
  // `REPLACED_KEPT_MS` later, so nothing written in between is missed; a
  // change heard twice costs one more debounce.
  const start = () => {
    excluded = quietFoldersOf(real)
    const previous = subscription
    const current = ++generation
    subscription = backend(real, [...excluded, ...QUIET_GLOBS], {
      dropped: () => {
        if (!closed) onDropped?.("dropped")
      },
      gone: () => {
        if (current === generation) failed()
      },
      muted: (muted) => {
        if (muted) fallBack("polling")
        else recover()
      },
      late: (now) => {
        late = now
        calmly()
      },
      events: (events) => {
        if (closed) return
        const paths: string[] = []
        let appeared = false
        for (const event of events) {
          const path = relative(real, event.path).split(sep).join("/")
          if (!path || path.startsWith("..")) continue
          if (!QUIET.test(path)) paths.push(path)
          else if (event.type === "create" && !excluded.includes(event.path) && isQuietFolder(path)) appeared = true
        }
        if (appeared && onMac() && quietFoldersOf(real).some((folder) => !excluded.includes(folder))) start()
        if (paths.length) onChange(paths)
      },
    })
      .then(async (next) => {
        const old = await previous.catch(() => undefined)
        if (old && !closed) {
          const timer = setTimeout(() => stop(old), REPLACED_KEPT_MS)
          timer.unref()
          replaced.set(old, timer)
        } else if (old) stop(old)
        if (!closed) return next
        await next.unsubscribe()
        return undefined
      }, () => {
        if (current === generation) failed()
        return undefined
      })
  }
  start()
  return {
    ready: subscription.then(() => {}),
    close() {
      if (closed) return
      closed = true
      poll?.close()
      poll = undefined
      calmly()
      for (const old of replaced.keys()) stop(old)
      void subscription.then((current) => current?.unsubscribe()).catch(() => {})
    },
  }
}
