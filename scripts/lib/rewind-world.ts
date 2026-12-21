import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { ConversationControlSchema } from "@mako/host/contracts/conversation-control"
import type { LiveRequest, LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { RunSnapshots } from "@mako/host/contracts/workspace-snapshots"
import type { SnapshotSettlement } from "@mako/host/contracts/snapshot-budget"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { auditSnapshot } from "../performance-audit-fixtures"

/** Evidence that every conversation was read, and names these points (each as of its own age). */
export const settledEvidence = (ids: Iterable<string>, more: Partial<SnapshotSettlement> = {}): SnapshotSettlement =>
  ({ valid: true, named: new Map([...ids].map((id) => [id, 0])), held: new Set(), unread: [], read: new Map([["fixture", true]]), complete: true, ...more })

/**
 * A rewind store and its conversations shaped like a heavy user's, made without Git: thousands of checkpoints of
 * hundreds of worktrees under one project folder, most of a project of two repositories (a group of two parts), a
 * conversation running in the home folder above them all, others with an old open question or a request nobody can say
 * arrived, checkpoints no turn names, and group rows whose parts are gone. Each checkpoint's folder holds one small
 * file; its record says `bytes`. `above`: conversations work in the folders above every worktree (the home folder, the
 * project's top).
 */
export interface RewindWorld {
  home: string
  /** Every conversation's id, by what it is. */
  conversations: { running: string; asking: string[]; uncertain: string[]; settled: string[] }
  /** The record ids no turn names. */
  unnamed: Set<string>
  /** The record ids each unsettled request names. */
  open: Set<string>
}

const HOUR = 60 * 60_000

export function makeRewindWorld(root: string, options: { records: number; journals: number; bytes: number; deadGroups: number; above: boolean; newest: number }): RewindWorld {
  const home = join(root, "home"), storage = join(root, "workspace-snapshots"), journals = join(root, "conversations")
  mkdirSync(storage, { recursive: true })
  mkdirSync(home, { recursive: true })
  const db = new DatabaseSync(join(storage, "snapshots.sqlite"))
  db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS restores (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, value TEXT NOT NULL); BEGIN`)
  const insert = db.prepare("INSERT INTO snapshots VALUES (?, ?)"), insertGroup = db.prepare("INSERT INTO groups VALUES (?, ?)")
  const world: RewindWorld = { home, conversations: { running: randomUUID(), asking: [], uncertain: [], settled: [] }, unnamed: new Set(), open: new Set() }
  const record = (scope: string, createdAt: number) => {
    const id = randomUUID()
    insert.run(id, JSON.stringify({ id, scope, gitDir: join(scope, ".git"), createdAt, files: 10, head: `refs/heads/main:${"a".repeat(40)}`,
      tree: "b".repeat(40), indexDigest: "c".repeat(64), storage: { kind: "private", bytes: options.bytes } }))
    mkdirSync(join(storage, id))
    writeFileSync(join(storage, id, "capture-owner.json"), JSON.stringify({ owner: "mako-checkpoint", scope, pid: 1, state: "committed" }))
    return { id, scope, createdAt, files: 10 }
  }
  /** One rewind point: a repository's checkpoint, or a project folder's group of two. */
  const point = (folder: string, createdAt: number, grouped: boolean) => {
    if (!grouped) {
      const only = record(folder, createdAt)
      return { snapshot: only, parts: [only.id] }
    }
    const parts = ["app", "api"].map((path) => ({ path, id: record(join(folder, path), createdAt).id }))
    const group = { id: randomUUID(), scope: folder, createdAt, files: 20, parts }
    insertGroup.run(group.id, JSON.stringify(group))
    return { snapshot: { id: group.id, scope: folder, createdAt, files: 20 }, parts: parts.map((part) => part.id) }
  }
  for (let index = 0; index < options.deadGroups; index++) {
    const id = randomUUID()
    insertGroup.run(id, JSON.stringify({ id, scope: join(home, "project", `old-${index % 300}`), createdAt: options.newest - 90 * 24 * HOUR, files: 20, parts: [{ path: "app", id: randomUUID() }, { path: "api", id: randomUUID() }] }))
  }
  const journal = (id: string, cwd: string, requests: LiveRequest[], more: { status?: LiveSnapshot["session"]["status"]; control?: LiveSnapshot["control"] } = {}) => {
    const base = auditSnapshot(0, "fixture", 0, 0)
    const written = new LiveJournal(journals, id)
    written.commit({ ...base, session: { ...base.session, id, cwd, status: more.status ?? "closed", connection: "disconnected" }, requests, ...(more.control && { control: more.control }) })
    void written.close()
  }
  const question = () => {
    const bindingId = randomUUID()
    return ConversationControlSchema.parse({ activeBindingId: bindingId, bindings: [], transfers: [], questions: [{
      id: randomUUID(), bindingId, native: { sessionId: "fixture", turnId: "fixture", itemId: "fixture", questions: [{ id: "choice", header: "Fixture", question: "Continue?", isSecret: false, allowOther: false, options: [] }] },
    }] })
  }
  if (options.above) journal(world.conversations.running, home, [{ id: randomUUID(), createdAt: options.newest, status: "dispatching", text: "a turn at work", attachments: [] }], { status: "running" })
  // A quarter of the checkpoints are named by no turn; the rest are the before and after of each conversation's turns.
  const per = Math.max(2, Math.round((options.records * 0.75) / (options.journals - 1)))
  const every = Math.floor((60 * 24 * HOUR) / options.journals)
  for (let index = 0; index < options.journals - 1; index++) {
    const id = randomUUID(), folder = join(home, "project", `worktree-${index % 400}`), grouped = index % 2 === 0
    const at = options.newest - (options.journals - index) * every, requests: LiveRequest[] = []
    // Conversations are of very different lengths, as people's are.
    for (let left = Math.max(1, Math.round((per * (1 + (index % 5) / 2)) / 2)), turn = 0; left > 0; left -= (grouped ? 2 : 1) * 2, turn++) {
      const before = point(folder, at + turn * 60_000, grouped), after = point(folder, at + turn * 60_000 + 30_000, grouped)
      const uncertain = index % 24 === 5 && turn === 0
      if (uncertain) for (const part of before.parts) world.open.add(part)
      if (uncertain) for (const part of after.parts) world.unnamed.add(part)
      const snapshots: RunSnapshots = { before: { kind: "ready", snapshot: before.snapshot }, ...(!uncertain && { after: { kind: "ready" as const, snapshot: after.snapshot } }) }
      requests.push({ id: randomUUID(), createdAt: at + turn * 60_000, dispatchedAt: at + turn * 60_000, status: uncertain ? "uncertain" : "completed", text: "a turn", attachments: [], snapshots })
    }
    const asking = index % 32 === 7
    world.conversations[asking ? "asking" : index % 24 === 5 ? "uncertain" : "settled"].push(id)
    journal(id, asking && options.above && index % 64 === 7 ? join(home, "project") : folder, requests, asking ? { control: question() } : {})
  }
  const taken = Number(db.prepare("SELECT count(*) AS n FROM snapshots").get()?.["n"])
  for (let index = 0, left = options.records - taken; index < left; index++)
    world.unnamed.add(record(join(home, "project", `worktree-${index % 500}`), options.newest - Math.round(((index + 1) / left) * 60 * 24 * HOUR)).id)
  db.exec("COMMIT")
  db.close()
  return world
}
