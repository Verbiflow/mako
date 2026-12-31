import { getSingularPatch, parseDiffFromFile, type FileDiffMetadata } from "@pierre/diffs"
import type { TurnFileWriters } from "@mako/host/contracts/turn-review"
import type { GitDiff } from "@/lib/types"
import { writerNotes, type WriterNote } from "@/lib/turn-writers"

export type Loaded =
  | { kind: "deferred" }
  | { kind: "diff"; fileDiff: FileDiffMetadata; signature: string; lines: number; limited: boolean }
  | { kind: "binary"; diff: GitDiff }
  | { kind: "unavailable"; reason: string }

export function fingerprint(text: string, seed = 2166136261): number {
  let hash = seed
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function toLoaded(diff: GitDiff): Loaded {
  if (diff.binary) return { kind: "binary", diff }
  if (diff.preview?.kind === "unavailable") return { kind: "unavailable", reason: diff.preview.reason }
  if (diff.preview?.kind === "patch") {
    const fileDiff = getSingularPatch(diff.preview.contents)
    const signature = `p${diff.preview.contents.length}:${fingerprint(diff.preview.contents)}`
    fileDiff.cacheKey = `${diff.path}:${signature}`
    return { kind: "diff", fileDiff, signature, lines: lineCount(fileDiff), limited: diff.preview.limited }
  }
  if (!diff.oldFile && !diff.newFile) return { kind: "unavailable", reason: "No text content to compare." }
  const before = diff.oldFile?.contents
  const after = diff.newFile?.contents
  const signature = `f${before?.length ?? -1}:${after?.length ?? -1}:${fingerprint(after ?? "", fingerprint(before ?? ""))}`
  const fileDiff = parseDiffFromFile(
    diff.oldFile ? { ...diff.oldFile, cacheKey: `${diff.path}:${signature}:before` } : null,
    diff.newFile ? { ...diff.newFile, cacheKey: `${diff.path}:${signature}:after` } : null,
  )
  return { kind: "diff", fileDiff, signature, lines: lineCount(fileDiff), limited: false }
}

function lineCount(fileDiff: FileDiffMetadata): number {
  return fileDiff.hunks.reduce((sum, hunk) => sum + hunk.additionLines + hunk.deletionLines, 0)
}

/** Who wrote each changed line of a file's diff, for a turn: read beside the diff. */
export type Writers = (path: string) => Promise<TurnFileWriters | null>

export interface ReviewRead {
  revision: symbol
  loaded: Loaded
  writers?: ReadonlyMap<string, WriterNote>
}

interface Source {
  revision: symbol
  load: (path: string) => Promise<GitDiff>
  writers?: Writers
  folded?: string
}

/** A wanted path has a mounted header. Leave it in line behind its own older read, just once however many
 * statuses arrive. A new status replaces the waiting list when its headers ask again. */
export function diffQueue(publish: (path: string, read: ReviewRead) => void) {
  const wanted = new Set<string>()
  const reading = new Map<string, symbol>()
  let source: Source | undefined
  let deferred: GitDiff | undefined

  // Bound both reads together. An optional lookup may fail but must never replace a readable body.
  async function read(path: string, { revision, load, writers }: Source) {
    const notes = writers ? Promise.resolve().then(() => writers(path)).catch(() => null) : undefined
    let loaded: Loaded
    try {
      const saved = deferred?.path === path ? deferred : undefined
      if (saved) deferred = undefined
      const diff = saved ?? await load(path)
      // A patch, failure or binary has header feedback even when closed. Keep just
      // this revision's full text so revealing it never makes a second trip.
      if (source?.revision === revision && source.folded === path && !writers && diff.path === path &&
          !diff.binary && !diff.preview && (diff.oldFile || diff.newFile)) {
        deferred = diff
        publish(path, { revision, loaded: { kind: "deferred" } })
        return
      }
      if (source?.revision !== revision) return
      loaded = toLoaded(diff)
    } catch (error) {
      if (source?.revision !== revision) return
      loaded = { kind: "unavailable", reason: error instanceof Error && error.message || "The diff could not be read." }
    }
    publish(path, { revision, loaded })
    if (!notes || loaded.kind !== "diff") return
    const found = await notes
    if (source?.revision !== revision || found?.path !== path || !found.runs.length) return
    const rows = writerNotes(loaded.fileDiff, found.runs)
    if (rows.size) publish(path, { revision, loaded, writers: rows })
  }

  function pump() {
    if (!source) return
    const { revision } = source
    for (const path of wanted) {
      if (reading.size >= 4) break
      if (reading.has(path)) continue
      wanted.delete(path)
      reading.set(path, revision)
      void read(path, source).finally(() => {
        reading.delete(path)
        pump()
      })
    }
  }

  return {
    use(revision: symbol, load: Source["load"], writers?: Writers, folded?: string) {
      if (source?.revision !== revision) {
        wanted.clear()
        deferred = undefined
      }
      source = { revision, load, writers, folded }
    },
    need(path: string) {
      if (!source || reading.get(path) === source.revision) return
      wanted.add(path)
      pump()
    },
    drop(path: string) {
      wanted.delete(path)
    },
    close() {
      source = undefined
      wanted.clear()
      deferred = undefined
    },
  }
}
