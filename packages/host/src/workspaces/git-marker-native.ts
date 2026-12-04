import { existsSync, readdirSync, statSync, watch, type FSWatcher } from "node:fs"
import { dirname, join, relative, sep } from "node:path"

/**
 * How often a marker not there yet is looked for: one stat of its first missing part (`FETCH_HEAD` before a first
 * fetch, `refs/remotes/origin/<prefix>` before a first push to it).
 */
const MISSING_POLL_MS = 5_000

/**
 * Native Git-marker handles belong to the watcher child, never the host thread.
 *
 * A file's watch is a kqueue handle; a folder's is a path in libuv's one FSEvents stream, which libuv makes again each
 * time a path joins or leaves it. So a folder that's there stays watched across its changes rather than being watched
 * anew at each.
 *
 * A marker that isn't there yet is looked for by a stat of its first missing part, every `pollMs`, for as long as it's
 * missing, and moved to once that's there. Its nearest folder's watch hears it sooner, but can't be relied on to hear
 * it at all: libuv starts its stream on its own thread from "now", after the watch has said it's ready and again each
 * time a path joins it, and a busy fseventsd delivers late or never. On a Mac whose fseventsd held 10 GB, 1 of 30 first
 * pushes went unheard by that watch for 30 s, and the rest came 0.8 to 5.6 s late. A marker missing from the Git
 * directory itself is looked for alone: fseventsd hands a folder's watcher every change beneath it, and in a
 * repository's own Git directory that is every object Git writes. The look asks whether the part is there now, not
 * against `watchFile`'s first stat: that one, a moment after the arm on libuv's thread pool, takes a file that appeared
 * before it as where it began and never reports it, so a `FETCH_HEAD` written just after the arm went unheard.
 */
export function watchGitMarkersHere(gitDir: string, changed: () => void, markers: readonly string[], pollMs = MISSING_POLL_MS) {
  let closed = false
  const watchers = new Map<string, FSWatcher>()
  const polls = new Map<string, ReturnType<typeof setInterval>>()
  const repairs = new Map<string, ReturnType<typeof setImmediate>>()
  const nearest = (path: string) => {
    let found = path
    while (!stamp(found) && found !== gitDir) found = dirname(found)
    return found
  }
  const unpoll = (path: string) => {
    clearInterval(polls.get(path))
    polls.delete(path)
  }
  const arm = (path: string, previous?: string) => {
    clearImmediate(repairs.get(path))
    repairs.delete(path)
    watchers.get(path)?.close()
    watchers.delete(path)
    unpoll(path)
    if (closed) return
    try {
      let seen = stamp(path)
      // A first push creates its remote ref (and sometimes its parent directories). Follow the nearest
      // existing parent until that exact marker exists; unrelated index/lock events cannot invalidate PRs.
      const watched = nearest(path)
      const child = watched === path ? undefined : relative(watched, path).split(sep)[0]
      if (child !== undefined) {
        // Missing: its first missing part is looked for, and the marker armed again, deeper, once that's there.
        const part = join(watched, child)
        const poll = setInterval(() => {
          if (polls.get(path) === poll && existsSync(part)) arm(path, seen)
        }, pollMs)
        // Marker watches are non-persistent, so a reader CLI isn't held open by one.
        poll.unref()
        polls.set(path, poll)
        if (watched === gitDir) {
          if (previous !== undefined && seen !== previous) changed()
          return
        }
      }
      const folder = watched === path && statSync(path).isDirectory()
      const watcher = watch(watched, { persistent: false }, (_event, filename) => {
        if (watchers.get(path) !== watcher || child && filename && filename.toString() !== child) return
        const next = stamp(path)
        if (next === seen && watched === path) return
        // A folder's watch is by its path and outlasts what changes in it; a file's follows the file Git replaced.
        if (folder && next !== "") {
          seen = next
          changed()
          return
        }
        arm(path, next)
        if (next !== seen) changed()
      })
      watcher.on("error", () => {
        if (watchers.get(path) !== watcher) return
        watcher.close()
        watchers.delete(path)
      })
      watchers.set(path, watcher)
      // A first push can create the missing target after the callback's stamp, before rearming it.
      if (previous !== undefined && seen !== previous) changed()
      // Creation can also fall between that stamp and installing the replacement handle. Recheck both the
      // target and its nearest parent: a new intermediate directory needs a deeper watch even before the ref exists.
      if (!closed && watchers.get(path) === watcher && (stamp(path) !== seen || nearest(path) !== watched)) {
        const repair = setImmediate(() => {
          repairs.delete(path)
          if (!closed && watchers.get(path) === watcher) arm(path, seen)
        })
        repairs.set(path, repair)
        repair.unref() // Marker watches are non-persistent, including a repair queued as a CLI finishes reading.
      }
    } catch {
      // Not there yet (a checkout with no commits has no reflog) or no handles
      // left: the tree watch and explicit refreshes still cover it.
    }
  }
  for (const marker of markers) arm(join(gitDir, marker))
  return {
    ready: Promise.resolve(),
    close() {
      closed = true
      for (const repair of repairs.values()) clearImmediate(repair)
      repairs.clear()
      for (const watcher of watchers.values()) watcher.close()
      watchers.clear()
      // A snapshot: unpolling takes each path out of polls.
      for (const path of Array.from(polls.keys())) unpoll(path)
    },
  }
}

function stamp(path: string): string {
  try {
    const stats = statSync(path)
    const own = `${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`
    // Ref contents can change without their directory changing. Compare direct entries too, while ignoring
    // read-only access times and temporary Git locks; nested branches have their own directory marker.
    return stats.isDirectory() ? `${own}:${readdirSync(path).filter(name => !name.endsWith(".lock")).sort().map(name => {
      const entry = statSync(join(path, name))
      return `${name}:${entry.ino}:${entry.size}:${entry.mtimeMs}:${entry.ctimeMs}`
    }).join("|")}` : own
  } catch {
    return ""
  }
}
