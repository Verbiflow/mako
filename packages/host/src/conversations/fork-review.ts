import { lstatSync, realpathSync } from "node:fs"
import { join } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import { EntrySchema } from "@mako/sessions/entries"
import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import { inSlices, type Steps } from "@mako/sessions/slices"
import { ForkPointSchema } from "../contracts/conversation-control.js"
import type { LiveSnapshot } from "../contracts/live-conversations.js"
import { forkHistory } from "./live-forks.js"
import { forkReviewSource } from "./live-journal.js"
import { MAKO_LOG_SCHEMA } from "./mako-log.js"

const Origin = z.lazy(() => z.object({
  kind: z.literal("fork"), provider: z.string().min(1), parentId: z.uuid(), sourceRevision: z.int().positive(),
  point: z.string(), placement: z.literal("parent-thread"), move: z.literal(true).optional(), session: z.uuid().optional(),
}).strict())
const Launch = z.lazy(() => z.object({ set: z.object({ ancestry: Origin }).strict() }).strict())
const Current = z.lazy(() => Origin.unwrap().extend({ firstRequest: z.string().optional() }))
const Key = z.uuid()
const Text = z.string()
const Header = z.lazy(() => z.object({
  start: z.literal(0), hasEarlier: z.literal(false), entryRows: z.int().positive(),
}))
const EntryRow = z.lazy(() => z.object({ id: z.int(), value: z.string() }))

function version(file: string) {
  return [file, file + "-wal"].map((path, index) => {
    const info = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    if (index && !info) return null
    if (!info?.isFile() || info.nlink !== 1n) throw new Error("Missing or aliased journal")
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String)
  })
}

function* read<T>(path: string, steps: (db: DatabaseSync) => Steps<T>): Steps<T> {
  const { database, access } = openReadOnly(path)
  try {
    if (access !== "live" && lstatSync(path + "-wal", { throwIfNoEntry: false })?.size)
      throw new Error("Unreadable journal write log")
    database.exec("BEGIN")
    return yield* steps(database)
  } finally { database.close() }
}

/** The host wrote the initial activation and ancestry before a fork had
 * bindings. A later summary or an imported event cannot stand in. */
function* inherited(db: DatabaseSync, id: string, session: string, source: LiveSnapshot): Steps<boolean> {
  const initial = db.prepare(`SELECT seq,kind,value FROM log WHERE seq IN (1,2) AND origin='host' AND schema=? ORDER BY seq`).all(MAKO_LOG_SCHEMA)
  const [first, second] = initial
  if (first?.kind !== "activeBinding" || second?.kind !== "ancestry" ||
    db.prepare("SELECT json_extract(value,'$.set.activeBindingId') AS id FROM log WHERE seq=1").get()?.id !== id) return false
  const logged = Launch.parse(JSON.parse(Text.parse(second.value))).set.ancestry
  const current = db.prepare(`SELECT json_extract(value,'$.control.ancestry') AS ancestry,
    json_extract(value,'$.baseLiveStart') AS start, json_extract(value,'$.baseCoveredBlocks') AS covered
    FROM metadata WHERE id=1`).get()
  const ancestry = Current.parse(JSON.parse(Text.parse(current?.ancestry)))
  const { firstRequest, ...original } = ancestry
  if (!isDeepStrictEqual(logged, original) || logged.parentId !== source.session.id ||
    logged.sourceRevision > source.revision || (logged.session && logged.session !== session)) return false
  const point = ForkPointSchema.parse(JSON.parse(logged.point))
  if (point.kind !== "run" || source.requests.filter(r => r.id === point.requestId).length !== 1 ||
    source.blocks.filter(b => b.type === "user" && b.requestId === point.requestId).length !== 1) return false
  const entries = forkHistory(source, point)
  const header = Header.parse(JSON.parse(Text.parse(db.prepare("SELECT value FROM base WHERE id=1").get()?.value)))
  if (!entries.length || entries.length > header.entryRows) return false
  // An older checkpoint can omit the boundary. Require the first local
  // prompt immediately after the exact inherited span in that case.
  if (current?.start !== null && current?.start !== entries.length) return false
  if (entries.length !== header.entryRows) {
    const next = db.prepare("SELECT value FROM base_entries WHERE id=?").get(entries.length)
    const prompt = EntrySchema.parse(JSON.parse(Text.parse(next?.value)))
    const local = EntrySchema.parse(JSON.parse(Text.parse(db.prepare("SELECT value FROM blocks WHERE id=0").get()?.value)))
    if (!current?.covered || local.type !== "user" || !local.requestId || (firstRequest && firstRequest !== local.requestId) ||
      prompt.type !== "user" || prompt.requestId !== local.requestId || prompt.text !== local.text) return false
  } else if (current?.covered) return false
  let index = 0
  for (const row of db.prepare("SELECT id,value FROM base_entries WHERE id>=0 AND id<? ORDER BY id").iterate(entries.length)) {
    const entry = EntryRow.parse(row)
    if (entry.id !== index || !isDeepStrictEqual(EntrySchema.parse(JSON.parse(entry.value)), entries[index])) return false
    if (++index % 32 === 0) yield
  }
  return index === entries.length
}

/** Never scan history at startup or in the Thread store write transaction.
 * Prepare a fresh proof on each call and bind it to both exact SQLite generations. */
export async function reviewFork(root: string, parent: string, id: string, session: string) {
  try {
    const directory = realpathSync(root)
    const files = [parent, id].map(key => join(directory, Key.parse(key) + ".sqlite"))
    const stamp = () => JSON.stringify(files.map(version))
    const evidence = stamp()
    const source = await inSlices(read(files[0]!, forkReviewSource))
    if (!source || source.session.id !== parent || !await inSlices(read(files[1]!, db => inherited(db, id, session, source)))) return
    const current = () => {
      try { return evidence === stamp() } catch { return false }
    }
    if (current()) return { parent, session, evidence, current }
  } catch {
    // Missing, partly checkpointed or legacy history cannot prove the inherited span.
  }
}
