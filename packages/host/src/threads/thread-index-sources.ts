import { statSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import type { ThreadIndexPatch } from "./thread-index-store.js"
import { journalExcerpt, type JournalExcerpt } from "./thread-index-text.js"

/**
 * What the Thread index reads of this device's own stores, on its worker: the Thread store (`threads.sqlite`) for every
 * Thread's name, creation, Fin parent and which journals and native files are its, and each journal for its excerpt.
 * Both are opened read-only (`openReadOnly`), so the index never takes a lock their writers wait on.
 */
interface LocalThreads {
  patches: ThreadIndexPatch[]
  /** Each journal's Thread, by conversation ID. */
  journals: Map<string, string>
  /** Each native session file's Thread, by path. */
  paths: Map<string, string>
}

const ThreadRowSchema = z.lazy(() => z.object({
  id: z.string(), title: z.string().nullable(), created_at: z.number(), parent_thread: z.string().nullable(),
  placed_device: z.string().nullable(), placed_conversation: z.string().nullable(), placed: z.number().nullable(),
}))
const JournalRowSchema = z.lazy(() => z.object({ conversation_id: z.string(), thread_id: z.string() }))
const LocatorRowSchema = z.lazy(() => z.object({ path: z.string(), thread_id: z.string() }))

/**
 * Every Thread the Thread store holds that wasn't merged into another, with its journals and this device's native files.
 * A Fin this device placed on another (`ThreadParent.placed`) has a Thread here and nothing else: its row names the
 * device it runs on and its conversation there, as that device's own row would, so it opens from here. One moved on to
 * the cloud names neither, so it opens by the account's list, never by a conversation it left. A Fin that runs here
 * names no device.
 */
export function readLocalThreads(storePath: string, deviceId: string | undefined): LocalThreads {
  const { database } = openReadOnly(storePath, { timeout: 2_000 })
  try {
    const patches = database.prepare(`SELECT t.id, t.title, t.created_at, p.parent_thread,
        json_extract(p.record, '$.placed.target.device') AS placed_device,
        CASE WHEN json_extract(p.record, '$.placed.target.kind') = 'device' THEN json_extract(p.record, '$.placed.conversation') END AS placed_conversation,
        json_type(p.record, '$.placed') IS NOT NULL AS placed
        FROM threads t LEFT JOIN thread_parents p ON p.child_thread = t.id WHERE t.merged_into IS NULL`).all()
      .map((row) => ThreadRowSchema.parse(row))
      .map((row): ThreadIndexPatch => ({
        thread: row.id, title: row.title, createdAt: row.created_at, parent: row.parent_thread, origin: "local",
        // A Fin's says whether placed or not, so one that moves on, to the cloud or back here, leaves no other device's word
        // behind. A Thread that's no Fin here says nothing of a device: one the account's list named keeps the device it
        // gave (on a placed Fin's device, the Thread of its Apex).
        ...row.parent_thread !== null && { device: row.placed ? row.placed_device : null },
        ...row.placed && { state: "remote", conversation: row.placed_conversation },
      }))
    // A merged Thread's sessions are the Thread it went into's.
    const journals = new Map(database.prepare(`SELECT j.conversation_id, coalesce(t.merged_into, m.thread_id) AS thread_id FROM journals j
        JOIN memberships m ON m.session_id = j.session_id JOIN threads t ON t.id = m.thread_id`).all()
      .map((row) => JournalRowSchema.parse(row)).map((row) => [row.conversation_id, row.thread_id] as const))
    const paths = new Map(database.prepare(`SELECT l.path, coalesce(t.merged_into, m.thread_id) AS thread_id FROM locators l
        JOIN memberships m ON m.session_id = l.session_id JOIN threads t ON t.id = m.thread_id WHERE ? IS NULL OR l.device_id = ?`).all(deviceId ?? null, deviceId ?? null)
      .map((row) => LocatorRowSchema.parse(row)).map((row) => [row.path, row.thread_id] as const))
    return { patches, journals, paths }
  } finally {
    database.close()
  }
}

/** A journal's file and its write-ahead log, as sizes and times: what changes whenever anything is written to it. */
export function journalVersion(root: string, conversation: string): string | undefined {
  const main = statSync(join(root, `${conversation}.sqlite`), { throwIfNoEntry: false })
  if (!main) return undefined
  const wal = statSync(join(root, `${conversation}.sqlite-wal`), { throwIfNoEntry: false })
  return `${main.size}:${Math.round(main.mtimeMs)}:${wal?.size ?? 0}:${Math.round(wal?.mtimeMs ?? 0)}`
}

/** The excerpt of the journal saved for `conversation` under `root`. */
export function readJournal(root: string, conversation: string): JournalExcerpt {
  const { database } = openReadOnly(join(root, `${conversation}.sqlite`), { timeout: 2_000 })
  try {
    return journalExcerpt(database)
  } finally {
    database.close()
  }
}
