import { statSync, watch, type FSWatcher } from "node:fs"
import { dirname, parse } from "node:path"
import { hostWarn } from "./host-log.js"
import { localProjectPath } from "../contracts/local-folder.js"
import { nodePlatform, onWindows } from "./platform.js"

/** Check the root before stat or realpath can add the current drive. */
export const localFolderPath = (path: string): boolean => localProjectPath(path, onWindows())

/** Whether `path` is a folder now. */
export function isFolder(path: string): boolean {
  return localFolderPath(path) && statSync(path, { throwIfNoEntry: false })?.isDirectory() === true
}

/**
 * Where removable and network disks are mounted: macOS's `/Volumes/<name>`, and on Linux udisks' `/media/<user>/<name>`
 * and `/run/media/<user>/<name>`, and `/mnt/<name>`. Each pattern's match is the disk's own folder.
 */
const VOLUME_ROOTS = [/^\/Volumes\/[^/]+/, /^\/run\/media\/[^/]+\/[^/]+/, /^\/media\/[^/]+\/[^/]+/, /^\/mnt\/[^/]+/]

/**
 * The disk a missing `path` is on, when that disk isn't mounted now: its folder is gone (macOS takes `/Volumes/<name>`
 * away as the disk goes), or what's there is the folder it mounts over, on the same device as the one above it. On
 * Windows, a drive letter that isn't there. Undefined for a path on a disk that's mounted, or on none of those.
 */
export function unmountedVolume(path: string, platform: NodeJS.Platform = nodePlatform()): string | undefined {
  if (platform === "win32") {
    const root = parse(path).root
    return /^[A-Za-z]:[\\/]?$/.test(root) && !isFolder(root) ? root.slice(0, 2) : undefined
  }
  for (const pattern of VOLUME_ROOTS) {
    const volume = pattern.exec(path)?.[0]
    if (!volume) continue
    const own = statSync(volume, { throwIfNoEntry: false })
    if (!own?.isDirectory()) return volume
    const above = statSync(dirname(volume), { throwIfNoEntry: false })
    return above && above.dev === own.dev ? volume : undefined
  }
  return undefined
}

/** The nearest folder of `path` that is there now: itself, or the first above it. */
export function nearestFolder(path: string): string {
  let at = path
  while (!isFolder(at)) {
    const up = dirname(at)
    if (up === at) return at
    at = up
  }
  return at
}

/**
 * Follows `path` until it's a folder again, and calls `back` once when it is: a disk mounted, a folder put back or
 * made again. It watches the nearest folder above it that is there (not the whole tree), and a step closer each time
 * one more of the folders between appears, so nothing polls. A disk's own folder is watched from the folder its
 * mounts appear in (`/Volumes`), where macOS and udisks add it. Returns how to stop following.
 */
export function followFolder(path: string, back: () => void): () => void {
  // A path on another OS can return only through Choose folder. Never watch the local drive for it.
  if (!localFolderPath(path)) return () => {}
  let watcher: FSWatcher | undefined
  let watched: string | undefined
  let stopped = false
  const stop = () => {
    stopped = true
    watcher?.close()
    watcher = undefined
  }
  const look = () => {
    if (stopped) return
    if (isFolder(path)) {
      stop()
      back()
      return
    }
    const volume = unmountedVolume(path)
    const at = volume ? dirname(volume) : nearestFolder(path)
    if (at === watched && watcher) return
    watcher?.close()
    watched = at
    try {
      watcher = watch(at, { persistent: false }, look)
      // The folder watched can go too (a parent renamed): look again from what's there then.
      watcher.on("error", () => {
        watcher?.close()
        watcher = undefined
        watched = undefined
        if (!stopped) setTimeout(look, 1_000).unref()
      })
    } catch (error) {
      watcher = undefined
      hostWarn("folders", "a missing folder can't be followed", { path, watched: at, error: error instanceof Error ? error.message : String(error) })
    }
  }
  look()
  return stop
}
