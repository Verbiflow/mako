import { parseDiffFromFile, type FileDiffMetadata } from "@pierre/diffs"
import type { GitDiff } from "@/lib/types"

/**
 * A diff read from both files, as the diff engine parses it for display,
 * so picked lines can be read from the same rows the person saw. Patches,
 * binaries and empty diffs have none.
 */
export function fileDiffOf(diff: GitDiff): FileDiffMetadata | null {
  if (diff.binary || diff.preview || (!diff.oldFile && !diff.newFile)) return null
  return parseDiffFromFile(diff.oldFile, diff.newFile)
}

const revisions = new WeakMap<FileDiffMetadata, string>()

/** Keep exactly what the person saw, independent of highlighting, writer notes and the lifetime of a parsed diff. */
export function draftRevision(diff: FileDiffMetadata): string {
  const known = revisions.get(diff)
  if (known) return known
  const revision = JSON.stringify([diff.isPartial ? diff.hunks.map((hunk) => hunk.hunkSpecs) : null, diff.deletionLines.join(""), diff.additionLines.join("")])
  revisions.set(diff, revision)
  return revision
}
