import { existsSync, readdirSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import { agyFolder, agyMadeIn, agyMovedMetadata, agySubagentsFolder } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { errorMessage } from "../../base/error-message.js"
import { hostWarn } from "../../base/host-log.js"
import { sameFolder, withinFolder } from "../../base/real-folders.js"
import { movedFolder } from "../moved-folder.js"

const Metadata = z.lazy(() => z.object({ data: z.instanceof(Uint8Array) }))
/** How long this waits for whoever else writes the conversation, such as a reader's checkpoint. */
const BUSY_MS = 2_000

/**
 * Points the conversation at `path` at `cwd`, before agy opens it there. agy keeps the folder a conversation was made in
 * and, opened in another, lists both to its model as the workspaces "files relating to the user's requests should be
 * written in": a Thread moved into its worktree was told it could write in the checkout it left, and one from another
 * machine in a folder that isn't there. Builds before 1.6.4 ran its commands in the first folder too. With the folder
 * replaced in agy's own metadata (`agyMovedMetadata`), the model is told `cwd` alone, and agy's list of conversations,
 * which Mako's rail reads, has it under `cwd`. What the turns said and did stays as it happened.
 *
 * Its subagents are conversations of their own with that folder in their own metadata: one the moved conversation sent
 * a message worked on in the first folder. So each that shared the folder moves with it. The conversation itself is
 * written last, so a move cut short is finished by the next opening.
 *
 * A conversation already in `cwd` is only read. One whose metadata can't be read or written opens as it is: agy still
 * loads it, and the next opening tries again.
 */
export function moveAgyConversation(path: string, cwd: string): void {
  try {
    const from = agyMadeIn(metadataOf(path) ?? new Uint8Array())
    if (!from || sameFolder(agyFolder(from), cwd)) return
    for (const each of [...subagentsOf(path), path]) moveFolder(each, from, cwd)
  } catch (error) {
    hostWarn("antigravity", "a conversation keeps the folder it was made in", { path, error: errorMessage({ error }) })
  }
}

/** The conversations `path`'s subagents ran in, those they started included, from the records agy keeps beside them. */
function subagentsOf(path: string, seen = new Set([path])): string[] {
  const records = agySubagentsFolder(dirname(dirname(path)), basename(path, ".db"))
  const children = (existsSync(records) ? readdirSync(records) : [])
    .filter((name) => name.endsWith(".json")).map((name) => join(dirname(path), `${basename(name, ".json")}.db`))
    .filter((child) => existsSync(child) && !seen.has(child))
  for (const child of children) seen.add(child)
  return children.flatMap((child) => [...subagentsOf(child, seen), child])
}

function metadataOf(path: string): Uint8Array | undefined {
  const db = new NativeStores(false).open(path, { timeout: BUSY_MS })
  try {
    return Metadata.safeParse(db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get()).data?.data
  } finally {
    db.close()
  }
}

/** Puts `cwd` in place of `from` in one conversation's metadata; one made in a folder of its own keeps it. */
function moveFolder(path: string, from: string, cwd: string): void {
  const metadata = metadataOf(path)
  if (!metadata || agyMadeIn(metadata) !== from) return
  const first = agyFolder(from)
  const moved = (first !== undefined && movedFolder(first, cwd)) || ((text: string) => text)
  // An added folder stays while it's on this machine. The first one's other spelling (`/tmp` beside `/private/tmp`), and
  // what lies inside it, go with it.
  const keeps = (uri: string) => {
    const folder = agyFolder(uri)
    return folder !== undefined && existsSync(folder) && !withinFolder(folder, first) && !sameFolder(folder, cwd)
  }
  const db = new NativeStores(false).openForWriting(path)
  try {
    db.exec(`PRAGMA busy_timeout=${BUSY_MS}`)
    db.prepare("UPDATE trajectory_metadata_blob SET data = ? WHERE id = 'main'").run(agyMovedMetadata(metadata, from, pathToFileURL(cwd).href, { keeps, moved }))
  } finally {
    db.close()
  }
}
