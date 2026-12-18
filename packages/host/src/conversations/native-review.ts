import { lstatSync, realpathSync } from "node:fs"
import { basename, isAbsolute, normalize, relative, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { nativeFileOf, SAVED_HISTORY_READERS, type ReaderPlace, type ThreadRef } from "@mako/sessions"
import { NativeStores, readOnlyVersion } from "@mako/sessions/read-only-sqlite"

interface Locator {
  path: string
  alternate?: { path: string; origin: "journal" | "catalog" }
}

export interface RecordProof {
  evidence: readonly unknown[]
  mismatch(now: ThreadRef, locator: Locator): "provider" | "primary" | "shared" | undefined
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
    async check(ref: ThreadRef, locator: Locator): Promise<RecordProof | undefined> {
      try {
        const { path } = ref
        const owners = readers.filter(reader => reader.harness === ref.harness && reader.roots().some(root => within(root, path)))
        const reader = owners[0]
        if (!reader || owners.length !== 1 || !isAbsolute(path)) return
        const paths = reader.observationPaths?.(path).slice() ?? [path]
        const primary = paths[0]
        const before = stamp(paths)
        const real = before[0]?.[0]
        if (!primary || !real || (path !== primary && !path.startsWith(primary + "#"))) return
        const root = reader.roots().find(dir => within(dir, path) && within(realpathSync.native(dir), real))
        if (!root) return
        const expected = real + path.slice(primary.length)
        if (locator.path !== expected && locator.alternate?.path !== expected) return
        // Anchor the selected row before yielding. A change during peek must
        // not be mistaken for unrelated activity in the shared index.
        const revision = reader.reviewSidecarRevision?.(ref)
        if (locator.alternate) {
          const other = locator.path === expected ? locator.alternate.path : locator.path
          if (path !== primary || path.includes("#") || other.includes("#") || !isAbsolute(other) ||
            normalize(other) !== other || !within(realpathSync.native(root), other)) return
          // A directory alias must resolve to the same single-link file. A
          // missing file needs an indexed, in-place change of encoding.
          const encoding = revision !== undefined && reader.reviewAlternate?.(real) === other
          if (!encoding && basename(other) !== basename(real)) return
          const observed = stamp([other])[0]
          if (encoding ? observed !== null : !isDeepStrictEqual(observed, before[0])) return
          paths.push(other)
          before.push(observed)
        }
        const file = await nativeFileOf(reader, path)
        if (!file || file.locked || file.path !== path || (ref.bytes !== undefined && file.bytes !== ref.bytes) ||
          (ref.revision !== undefined && file.revision !== ref.revision)) return
        const found = await reader.peek(file)
        if (!found || found.path !== path || found.harness !== ref.harness || found.nativeId !== ref.nativeId ||
          !standaloneRecord(found) || (ref.cwd && found.cwd && ref.cwd !== found.cwd)) return
        const primaryStamp = JSON.stringify(before[0])
        const auxiliary = paths.slice(1)
        const shared = before.slice(1)
        const identities = (parts: ReturnType<typeof stamp>) => parts.map(part => part?.slice(0, 3))
        const evidence = revision === undefined ? JSON.stringify(before) : [before[0], identities(shared), revision]
        return {
          evidence: [evidence, file, found.startedAt, found.updatedAt, found.cwd, found.title],
          mismatch(now: ThreadRef, stored: Locator) {
            if (!isDeepStrictEqual(stored, locator) || now.path !== path || now.nativeId !== found.nativeId || now.harness !== found.harness)
              return "provider"
            try {
              if (JSON.stringify(stamp([primary])[0]) !== primaryStamp) return "primary"
            } catch { return "primary" }
            if (!auxiliary.length) return
            try {
              const initial = stamp(auxiliary)
              if (revision === undefined)
                return JSON.stringify(initial) === JSON.stringify(shared) ? undefined : "shared"
              // Compare the exact record under the write lock, bounded by
              // physical observations. A replacement or an unstable lookup
              // cannot prove this selection, even if it returns the same row.
              if (JSON.stringify(identities(initial)) !== JSON.stringify(identities(shared)) ||
                reader.reviewSidecarRevision?.(found, file) !== revision) return "shared"
              const after = stamp(paths)
              if (JSON.stringify(after[0]) !== primaryStamp) return "primary"
              if (JSON.stringify(initial) !== JSON.stringify(after.slice(1))) return "shared"
            } catch { return "shared" }
          },
        }
      } catch {
        // A missing or unreadable record cannot establish ownership.
        return
      }
    },
  }
}
