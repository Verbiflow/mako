import { lstatSync, realpathSync } from "node:fs"
import { isAbsolute, relative, sep } from "node:path"
import { nativeFileOf, SAVED_HISTORY_READERS, type ReaderPlace, type ThreadRef } from "@mako/sessions"
import { NativeStores, readOnlyVersion } from "@mako/sessions/read-only-sqlite"

export interface RecordProof {
  evidence: readonly unknown[]
  current(now: ThreadRef, locator: string): boolean
}

export function standaloneRecord(ref: ThreadRef): boolean {
  return !ref.archived && !ref.copyOnly && !ref.nativeArchived && !ref.locked && !ref.active && !ref.parentNativeId &&
    !ref.nativeAgent && !ref.childOf && !ref.heldBy && !ref.clientCopy && !ref.lineage?.length &&
    (!ref.identity || ref.identity === ref.nativeId)
}

// A provider's logical path can contain literal hashes. Only its reader knows which files back that path.
function within(root: string, path: string) {
  const part = relative(root, path)
  return part.length > 0 && !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep)
}

function stamp(paths: string[]) {
  return paths.map(path => {
    const info = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    if (!info) return null
    if (!info.isFile() || info.nlink !== 1n) throw new Error("Ambiguous native record")
    if (path.endsWith("-wal") && info.size && readOnlyVersion(path.slice(0, -4)) !== "live")
      throw new Error("The database has an unreadable write log")
    return [realpathSync.native(path), info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String)
  })
}

/** Only a Settings review opens these readers. Never refresh the catalog or restore missing records here. */
export function reviewReaders(place: ReaderPlace) {
  const stores = new NativeStores(true)
  const readers = SAVED_HISTORY_READERS.map(make => make(stores, place))
  return {
    close() { for (const reader of readers) reader.close?.() },
    async check(ref: ThreadRef, locator: string): Promise<RecordProof | undefined> {
      try {
        const { path } = ref
        const owners = readers.filter(reader => reader.harness === ref.harness && reader.roots().some(root => within(root, path)))
        const reader = owners[0]
        if (!reader || owners.length !== 1 || !isAbsolute(path)) return
        const paths = reader.observationPaths?.(path) ?? [path]
        const primary = paths[0]
        const before = stamp(paths)
        const real = before[0]?.[0]
        if (!primary || !real || (path !== primary && !path.startsWith(primary + "#")) ||
          !reader.roots().some(root => within(root, path) && within(realpathSync.native(root), real)) ||
          locator !== real + path.slice(primary.length)) return
        const file = await nativeFileOf(reader, path)
        if (!file || file.locked || file.path !== path || (ref.bytes !== undefined && file.bytes !== ref.bytes) ||
          (ref.revision !== undefined && file.revision !== ref.revision)) return
        const found = await reader.peek(file)
        if (!found || found.path !== path || found.harness !== ref.harness || found.nativeId !== ref.nativeId ||
          !standaloneRecord(found) || (ref.cwd && found.cwd && ref.cwd !== found.cwd)) return
        const observed = JSON.stringify(before)
        // Between reviews a shared index can move for another Session. Keep
        // the primary stamp and every file identity. Within either review
        // the entire observation, including the write log, must stay still.
        const revision = reader.reviewSidecarRevision?.(found, file)
        const evidence = revision === undefined ? observed :
          [before[0], before.slice(1).map(part => part?.slice(0, 3)), revision]
        return {
          evidence: [evidence, file, found.startedAt, found.updatedAt, found.cwd, found.title],
          current(now: ThreadRef, stored: string) {
            if (stored !== locator || now.path !== path || now.nativeId !== found.nativeId || now.harness !== found.harness) return false
            try { return JSON.stringify(stamp(paths)) === observed } catch { return false }
          },
        }
      } catch {
        // A missing or unreadable record cannot establish ownership.
        return
      }
    },
  }
}
