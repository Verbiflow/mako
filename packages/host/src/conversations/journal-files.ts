import { mkdirSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"

const UuidSchema = z.string().uuid()

/** Every conversation whose journal is saved under `root`, by its ID (`<id>.sqlite`). */
export function journalIds(root: string): string[] {
  mkdirSync(root, { recursive: true })
  return readdirSync(root).flatMap((name) => {
    if (!name.endsWith(".sqlite")) return []
    const id = UuidSchema.safeParse(name.slice(0, -7))
    return id.success ? [id.data] : []
  })
}

/**
 * A journal's files as they stand, without opening it: its database's and its log's size, change and modified times
 * and identity. A write to the journal grows its log or, at a checkpoint, rewrites the database, so a journal whose
 * stamp is the one taken when it was last listed still holds what that listing read (`listJournalsAhead`).
 */
export function journalStamp(root: string, id: string): string | undefined {
  const file = join(root, `${id}.sqlite`)
  const stamp = (path: string) => {
    const stat = statSync(path, { bigint: true, throwIfNoEntry: false })
    // An empty log holds nothing the database doesn't: reading a journal makes one (docs/storage.md), and it would
    // otherwise make every journal a start's thread index read look written.
    return stat?.size ? `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}` : undefined
  }
  const database = stamp(file)
  return database && `${database}/${stamp(`${file}-wal`) ?? "-"}`
}
