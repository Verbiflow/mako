import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { ArchiveSessionSchema, type ArchiveSession } from "@mako/protocol/session-history"
import { z } from "zod"
import { SYNC_WINDOW_MS } from "../contracts/sync-window.js"
import { maskWritten } from "../base/written-mask.js"

const RecordSchema = z.lazy(() => z.strictObject({
  item: ArchiveSessionSchema, name: z.string().max(200).optional(), title: z.string().max(200).optional(), folder: z.string().length(64).optional(),
}))
export type HistoryRecord = z.infer<typeof RecordSchema>
const Snapshot = z.lazy(() => z.strictObject({ scope: z.string(), rows: z.array(RecordSchema) }))

export function historyKey(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

interface Label {
  session: string
  threadTitle?: string
  project?: { folder: string }
  localFolder?: string
}

function catalog(rows: HistoryRecord[]) {
  const bySession = new Map(rows.map(row => [row.item.session, row]))
  return { rows, bySession }
}

/** A disposable projection of the last acknowledged desktop inventory. It grants no rights.
 * A single file replaces the previous enrollment. Never serialize a listing or a native ref. */
export class HistoryIndex {
  readonly #file: string
  #held?: { scope: string; data: ReturnType<typeof catalog> }

  constructor(root: string) {
    this.#file = join(root, "history-index-v1.json")
  }

  async read(enrollment: string) {
    const scope = historyKey(enrollment)
    if (!this.#held) {
      const saved = await readFile(this.#file, "utf8").then(text => Snapshot.parse(JSON.parse(text))).catch(() => undefined)
      this.#held ??= { scope: saved?.scope ?? scope, data: catalog(saved?.rows ?? []) }
    }
    return this.#held.scope === scope ? this.#held.data : undefined
  }

  current(enrollment: string, chain: HistoryRecord[]) {
    const held = this.#held
    return held?.scope === historyKey(enrollment) && chain.every(record => held.data.bySession.get(record.item.session) === record)
  }

  /** QuietSessions serializes writes. Unchanged reports and title edits need no further account traffic. */
  async replace(enrollment: string, inventory: ReadonlyMap<string, ArchiveSession>, missing: ReadonlySet<string>, labels: readonly Label[]) {
    const scope = historyKey(enrollment)
    const prior = this.#held?.scope === scope ? this.#held.data : undefined
    const rows: HistoryRecord[] = []
    let changed = false
    // A live turn must not rewrite years of history. Keep older Sessions and any parent needed to verify them.
    const cutoff = Date.now() - SYNC_WINDOW_MS
    const ancestors = new Set<string>()
    for (const row of inventory.values()) {
      if (row.activity >= cutoff) continue
      for (let parent = row.parent; parent && !ancestors.has(parent.session); parent = inventory.get(parent.session)?.parent)
        ancestors.add(parent.session)
    }
    const folders = new Map<string, string>()
    for (const label of labels) {
      const item = inventory.get(label.session)
      if (!item?.kind || missing.has(item.session) || (item.activity >= cutoff && !ancestors.has(item.session))) continue
      const old = prior?.bySession.get(item.session)
      const path = label.project?.folder ?? label.localFolder
      const folder = path ? folders.get(path) ?? historyKey(path) : undefined
      if (path && folder) folders.set(path, folder)
      // Session titles may be a first prompt. Only keep the Thread's name.
      const title = label.threadTitle && maskWritten(label.threadTitle).slice(0, 200)
      if (old && (old.item === item || sameCoordinates(old.item, item)) && old.folder === folder && old.title === title) rows.push(old)
      else {
        changed = true
        rows.push({ item, title, folder, name: path ? maskWritten(basename(path)).slice(0, 200) : undefined })
      }
    }
    if (!changed && rows.length === prior?.rows.length) return
    rows.sort((a, b) => b.item.activity - a.item.activity || a.item.session.localeCompare(b.item.session))
    const next = { scope, data: catalog(rows) }
    this.#held = next
    try {
      await writeFileAtomically(this.#file, JSON.stringify({ scope, rows }), { mode: 0o600 })
    } catch (error) {
      // Retry the projection on the next report without replaying a publication.
      this.#held = undefined
      throw error
    }
  }
}

/** Limit an exact lookup to the selected Session and seven ancestors, even on corrupt input. */
export function historyChain(index: ReturnType<typeof catalog>, record: HistoryRecord) {
  const chain = [record]
  let parent = record.item.parent
  while (parent) {
    const entry = index.bySession.get(parent.session)
    if (!entry || entry.item.thread !== parent.thread || chain.length >= 8 || chain.includes(entry)) return
    chain.push(entry)
    parent = entry.item.parent
  }
  return chain
}

/** Titles and activity may change. A move, reparenting or new enrollment invalidates a draft reference. */
export function mentionId(enrollment: string, row: ArchiveSession) {
  const owner = historyKey(JSON.stringify([enrollment, row.session, row.thread, row.conversation, row.generation,
    row.harness, row.nativeId, row.kind, row.parent?.thread, row.parent?.session]))
  return `saved-v1:${row.session}:${owner}`
}

export function sameCoordinates(left: ArchiveSession, right: ArchiveSession) {
  return left.session === right.session && left.thread === right.thread && left.generation === right.generation &&
    left.conversation === right.conversation && left.harness === right.harness && left.nativeId === right.nativeId &&
    left.project === right.project && left.activity === right.activity && left.kind === right.kind &&
    left.parent?.session === right.parent?.session && left.parent?.thread === right.parent?.thread
}
