import { createHash } from "node:crypto"
import { lstatSync } from "node:fs"
import { join } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import { isDeepStrictEqual } from "node:util"
import { openReadOnly, readOnlyVersion } from "@mako/sessions/read-only-sqlite"
import { z } from "zod"
import { ConversationControlSchema, type ConversationControl } from "../contracts/conversation-control.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import { NewerJournalLayout, coldJournalManifest, type ColdJournalManifest } from "./cold-journal-manifest.js"
import { journalActivity } from "./last-moved.js"
import { LiveRequestSchema } from "./live-journal.js"
import { SYNC_WINDOW_MS } from "./sync-window.js"

export interface ColdJournalInput {
  root: string
  conversation: string
  store: ThreadStore
  /** The current publication owner (service origin and account) and device enrollment. */
  owner: string | undefined
  enrollment: string | undefined
  /** Last work across the whole Thread. Return undefined for unknown, open, busy or held work, including Fins. */
  quietAt(thread: ThreadId): number | undefined
  now: number
}

type ColdJournalPlan =
  | { state: "keep"; reason: "unowned" | "active" | "unsupported" | "unreadable" | "newer-layout" }
  | { state: "keep"; reason: "no-journal-backup"; manifest: ColdJournalManifest }

const Conversation = z.uuid()
const Revision = z.int().nonnegative()
const Metadata = z.lazy(() => z.object({
  revision: Revision,
  createdAt: z.int().positive(),
  session: z.object({ id: z.uuid(), harness: z.string(), nativeId: z.string().min(1), status: z.string(), connection: z.string() }),
  control: ConversationControlSchema,
  permissions: z.array(z.unknown()),
  nativeAgents: z.unknown().optional(),
  goal: z.unknown().optional(),
  baseSource: z.unknown().optional(),
}))

function settled(db: DatabaseSync, control: ConversationControl) {
  if (control.questions?.length || control.asks?.length || control.compactionRecovery ||
    control.approvalObservations?.length || control.approvalResponses?.length ||
    control.actions?.some(action => action.state.kind !== "completed")) return false
  if (db.prepare("SELECT 1 FROM block_appends LIMIT 1").get()) return false
  for (const row of db.prepare("SELECT id, value FROM requests").iterate()) {
    const request = LiveRequestSchema.parse(JSON.parse(String(row.value)))
    if (request.id !== row.id || request.status !== "completed" || request.wake || request.retry || request.carried ||
      request.signIn || request.ownerCheck || request.folder || request.accountSwitch || request.editing) return false
  }
  return true
}

function closed(path: string) {
  return lstatSync(path).isFile() && !["-wal", "-shm", "-journal"].some(suffix => lstatSync(path + suffix, { throwIfNoEntry: false }))
}

/**
 * A diagnostic for one closed journal, off the host loop. No current Session capture or
 * reading page proves the exact host entries. There is deliberately no reclaimable result.
 */
export function planColdJournal(input: ColdJournalInput): ColdJournalPlan {
  const { root, conversation, owner, enrollment, store, now } = input
  try {
    if (!owner || !enrollment || !Conversation.safeParse(conversation).success) return { state: "keep", reason: "unowned" }
    const storeVersion = store.version()
    const placement = store.journalPlacement(conversation)
    if (!placement) return { state: "keep", reason: "unowned" }
    const { thread, session } = placement
    const publication = store.publication(owner)
    const execution = store.execution(session)
    if (!publication.conversations.has(conversation) || !publication.sessions.has(session) || !publication.threads.has(thread) ||
      execution?.state !== "here" || execution.owner.kind !== "device") return { state: "keep", reason: "unowned" }
    const journals = store.conversationsOf(session)
    if (journals.length !== 1 || journals[0] !== conversation || execution.generation !== 1 || store.forksOf([session]).has(session))
      return { state: "keep", reason: "unsupported" }
    const quiet = input.quietAt(thread)
    if (!Number.isSafeInteger(now) || !quiet || !Number.isSafeInteger(quiet) || quiet < 0 || now - quiet <= SYNC_WINDOW_MS)
      return { state: "keep", reason: "active" }

    const path = join(root, conversation + ".sqlite")
    if (!closed(path)) return { state: "keep", reason: "active" }
    const { database: db, access, version } = openReadOnly(path)
    try {
      if (access !== "snapshot") return { state: "keep", reason: "active" }
      db.exec("BEGIN")
      const activity = journalActivity(db)
      if (!activity.ready || !activity.at || now - activity.at <= SYNC_WINDOW_MS) return { state: "keep", reason: "active" }
      const saved = Metadata.parse(JSON.parse(String(db.prepare("SELECT value FROM metadata WHERE id=1").get()?.value)))
      const { control, session: local } = saved
      const native = control.bindings[0]
      if (local.id !== conversation || control.bindings.length !== 1 || native?.id !== control.activeBindingId ||
        native.id !== conversation || !native.path || native.provider !== local.harness || native.nativeId !== local.nativeId ||
        publication.natives.get(local.harness + "\n" + local.nativeId) !== session) return { state: "keep", reason: "unowned" }
      if (saved.baseSource !== undefined || control.ancestry || control.merges.length || control.transfers.length || native.seeded ||
        native.lost || native.resumed || control.session && control.session !== session) return { state: "keep", reason: "unsupported" }
      if (now - saved.createdAt <= SYNC_WINDOW_MS || !["ready", "closed"].includes(local.status) ||
        !["hibernated", "disconnected"].includes(local.connection) || saved.permissions.length || saved.nativeAgents !== undefined || saved.goal !== undefined ||
        !settled(db, control)) return { state: "keep", reason: "active" }
      const revision = Revision.parse(db.prepare("SELECT revision FROM progress WHERE id=1").get()?.revision)
      if (revision < saved.revision) return { state: "keep", reason: "unreadable" }
      const binding = createHash("sha256").update(JSON.stringify([
        owner, enrollment, execution.owner.device, execution.generation, thread, session, conversation, quiet,
      ])).digest("hex")
      const manifest = coldJournalManifest(db, binding, revision)
      if (!closed(path) || readOnlyVersion(path) !== version || store.version() !== storeVersion) return { state: "keep", reason: "active" }
      return { state: "keep", reason: "no-journal-backup", manifest }
    } finally {
      db.close()
    }
  } catch (error) {
    // A later build's tables: the journal reads, this build just can't vouch for all of it.
    if (error instanceof NewerJournalLayout) return { state: "keep", reason: "newer-layout" }
    // SQLite and schema errors can include content. Do not forward them to a log or report.
    return { state: "keep", reason: "unreadable" }
  }
}

/** Compare an isolated reconstruction with the owner's local manifest. Equality grants no authority. */
export function validateColdJournalRestore(expected: ColdJournalManifest, staged: ColdJournalInput): boolean {
  const plan = planColdJournal(staged)
  return plan.reason === "no-journal-backup" && isDeepStrictEqual(expected, plan.manifest)
}
