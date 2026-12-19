import { execFile, execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { lstat, readdir, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { promisify } from "node:util"
import { z } from "zod"
import { privateIgnored } from "@mako/host/workspaces/worktree-rebuildable"

/*
 * What Mako's storage model would free on this Mac, read only: nothing is written, removed or locked. Each store's
 * folders are classed as the host classes them (docs/storage.md): `waste` goes on every plan (`now` by itself, `ok`
 * with the person's OK), `cold` is history the account would hold for Threads quiet past the hot days, `hot` stays.
 *
 *   npx tsx scripts/storage-dry-run.ts [--days 3,7,14] [--out plan.json] [--user-root ~/.mako] [--data-root <app data>]
 *
 * Bytes are allocated bytes, as `du` counts them: a clone sharing blocks with another file counts in full, so installed
 * packages cloned from a main checkout overstate what goes. Git is only read (`--no-optional-locks`), SQLite opened
 * read-only, and ignored files compared by hash in this process.
 */
const run = promisify(execFile)
const argv = process.argv.slice(2)
const option = (name: string) => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : undefined }
const DAY = 86_400_000
const GIB = 1024 ** 3
const userRoot = option("--user-root") ?? join(homedir(), ".mako")
const dataRoot = option("--data-root") ?? join(homedir(), "Library", "Application Support", "mako")
const dayChoices = (option("--days") ?? "3,7,14").split(",").map(Number).filter((n) => n > 0)
const out = option("--out")
const now = Date.now()
const SCRATCH_IDLE_DAYS = 3
const WORKTREE_QUIET_DAYS = 7
const BUILD_COPY_IDLE_DAYS = 14
const REWIND_BUDGET = 8 * GIB
const RECENT_WRITE_MS = 2 * DAY

const SummariesSchema = z.object({ worktrees: z.record(z.string(), z.object({ summary: z.object({ landing: z.object({ kind: z.string() }).loose().optional() }).loose().optional() }).loose()) }).loose()
const CheckpointSchema = z.object({ scope: z.string(), createdAt: z.number() }).loose()

type Tier = "hot" | "cold" | "waste"
interface Item { store: string; path: string; thread?: string; label: string; bytes: number; tier: Tier; consent?: "now" | "ok"; reason: string }

const open = (path: string) => new DatabaseSync(path, { readOnly: true })
// SAFETY: each query below names its columns, and `T` is the shape of those columns.
const rows = <T>(db: DatabaseSync, sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as T[]

/** Allocated bytes of a tree, links not followed. */
async function bytesOf(path: string): Promise<number> {
  const info = await lstat(path).catch(() => null)
  if (!info) return 0
  if (!info.isDirectory()) return info.blocks * 512
  let total = info.blocks * 512
  for (const name of await readdir(path).catch((): string[] => [])) total += await bytesOf(join(path, name))
  return total
}

/** The newest write in a tree, links not followed, at most `limit` entries. */
async function newestWrite(path: string, limit = 20_000): Promise<number> {
  let newest = 0, seen = 0
  const walk = async (at: string): Promise<void> => {
    if (++seen > limit) return
    const info = await lstat(at).catch(() => null)
    if (!info) return
    newest = Math.max(newest, info.mtimeMs)
    if (info.isDirectory()) for (const name of await readdir(at).catch((): string[] => [])) await walk(join(at, name))
  }
  await walk(path)
  return newest
}

const git = async (cwd: string, ...args: string[]) => (await run("git", ["--no-optional-locks", "-C", cwd, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout.trim()
/** Which of `files` the repository holds as objects: hashed without writing (`hash-object` with no `-w`), then looked up. */
const heldBy = (cwd: string) => async (files: readonly string[]): Promise<ReadonlySet<string>> => {
  if (!files.length) return new Set()
  const hashes = (await git(cwd, "hash-object", "--no-filters", "--", ...files)).split("\n")
  const present = new Set(execFileSync("git", ["--no-optional-locks", "-C", cwd, "cat-file", "--batch-check=%(objectname)"], { input: `${hashes.join("\n")}\n`, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n"))
  return new Set(files.filter((_, index) => present.has(hashes[index] ?? "")))
}

// ── Threads: what each is, and when it was last worked in ──
const threads = open(join(userRoot, "threads.sqlite"))
const archives = open(join(dataRoot, "thread-archives.sqlite"))
const archived = new Set(rows<{ key: string }>(archives, "SELECT key FROM archives").map((row) => row.key))
const edges = new Map(rows<{ child_thread: string; parent_thread: string; closed_at: number | null }>(threads, "SELECT child_thread, parent_thread, closed_at FROM thread_parents").map((row) => [row.child_thread, row]))
const titles = new Map(rows<{ id: string; title: string | null; created_at: number }>(threads, "SELECT id, title, created_at FROM threads").map((row) => [row.id, row]))
const journalsOf = new Map<string, string[]>()
for (const row of rows<{ conversation_id: string; thread_id: string }>(threads, "SELECT j.conversation_id, m.thread_id FROM journals j JOIN memberships m ON m.session_id = j.session_id"))
  journalsOf.set(row.thread_id, [...journalsOf.get(row.thread_id) ?? [], row.conversation_id])
const nativeOf = new Map<string, string>()
for (const row of rows<{ harness: string; native_id: string; thread_id: string }>(threads, "SELECT c.harness, c.native_id, m.thread_id FROM native_claims c JOIN memberships m ON m.session_id = c.session_id"))
  nativeOf.set(`${row.harness}\0${row.native_id}`, row.thread_id)
for (const row of rows<{ harness: string; key: string; thread_id: string }>(threads, "SELECT s.harness, s.key, m.thread_id FROM sources s JOIN memberships m ON m.session_id = s.session_id"))
  if (!nativeOf.has(`${row.harness}\0${row.key}`)) nativeOf.set(`${row.harness}\0${row.key}`, row.thread_id)

const activity = new Map<string, number>()
const touch = (thread: string | undefined, at: number | null | undefined) => { if (thread && at) activity.set(thread, Math.max(activity.get(thread) ?? 0, at)) }
for (const [id, row] of titles) touch(id, row.created_at)

const journalBytes = new Map<string, number>()
const conversations = join(dataRoot, "conversations")
for (const [thread, ids] of journalsOf) for (const id of ids) {
  const file = join(conversations, `${id}.sqlite`)
  if (!existsSync(file)) continue
  for (const suffix of ["", "-wal", "-shm"]) journalBytes.set(thread, (journalBytes.get(thread) ?? 0) + await bytesOf(file + suffix))
  try {
    const journal = open(file)
    const at = Math.max(...rows<{ at: number | null }>(journal, "SELECT max(at) AS at FROM log").map((row) => row.at ?? 0), ...rows<{ at: number | null }>(journal, "SELECT max(at) AS at FROM prompted").map((row) => row.at ?? 0))
    touch(thread, at)
    journal.close()
  } catch { /* A journal another build's schema can't be read keeps its Thread's other times. */ }
}

// Mako's own copy of each harness session (records), with when it was last captured and whether the account holds it whole.
const records = open(join(userRoot, "records", "records.sqlite"))
const recordBytes = new Map<string, number>()
const sessions = rows<{ harness: string; native_id: string; bytes: number | null; at: number | null; head: number | null; pushed: number | null }>(records, `
  SELECT s.harness, s.native_id, c.bytes, c.at, c.head, p.pushed FROM sessions s
  LEFT JOIN (SELECT session, sum(stored_bytes) AS bytes, max(at) AS at, max(id) AS head FROM captures GROUP BY session) c ON c.session = s.id
  LEFT JOIN (SELECT session, max(capture) AS pushed FROM remote_pushed GROUP BY session) p ON p.session = s.id`)
let heldWhole = 0, unthreaded = 0
const cursorAgents = join(userRoot, "cursor-sdk", "agents")
const cursorBytes = new Map<string, number>()
for (const session of sessions) {
  const thread = nativeOf.get(`${session.harness}\0${session.native_id}`)
  if (!thread) { unthreaded += session.bytes ?? 0; continue }
  // A capture is when the records last read the session, not when anyone worked in it: Mako's own collection rewrites
  // a Cursor agent's store, and the capture after it had put 25 quiet Threads' worktrees (27.6 GB) back among the hot on
  // 2026-12-01. The host reads a Thread's quiet from its journals; only a Thread without one goes by its captures.
  if (!journalsOf.has(thread)) touch(thread, session.at)
  recordBytes.set(thread, (recordBytes.get(thread) ?? 0) + (session.bytes ?? 0))
  if (session.head && (session.pushed ?? 0) >= session.head) heldWhole += session.bytes ?? 0
  if (session.harness.startsWith("cursor")) {
    const folder = join(cursorAgents, `agent-${createHash("sha256").update(session.native_id).digest("hex")}`)
    if (existsSync(folder)) cursorBytes.set(thread, (cursorBytes.get(thread) ?? 0) + await bytesOf(folder))
  }
}

const sessionsArchived = (thread: string) => {
  const ids = journalsOf.get(thread) ?? []
  return ids.length > 0 && ids.every((id) => archived.has(`live:${id}`))
}
const ended = (thread: string) => edges.get(thread)?.closed_at != null || sessionsArchived(thread)
const quietDays = (thread: string) => (now - (activity.get(thread) ?? 0)) / DAY
/** Hot under `days`: worked in within them, at work in the last hour, or an Apex one of whose open Fins is. */
const hot = (thread: string, days: number): boolean => {
  if (quietDays(thread) <= days || quietDays(thread) < 1 / 24) return true
  for (const [child, edge] of edges) if (edge.parent_thread === thread && edge.closed_at == null && quietDays(child) <= days) return true
  return false
}
const title = (thread: string) => titles.get(thread)?.title || `Thread ${thread.slice(0, 8)}`

const items: Item[] = []
const push = (item: Item) => { if (item.bytes > 0) items.push(item) }

// ── Worktrees ──
const summaries = (() => {
  try { return SummariesSchema.parse(JSON.parse(readFileSync(join(userRoot, "worktrees", "summaries.json"), "utf8"))).worktrees } catch { return {} }
})()
const checkouts = new Map<string, { thread: string; repos: { path: string; repoRoot: string; base: string }[] }>()
for (const row of rows<{ path: string; thread_id: string; repo_root: string; base: string }>(threads, "SELECT path, thread_id, repo_root, base FROM thread_worktrees")) {
  const members = rows<{ path: string; repo_root: string; base: string }>(threads, "SELECT path, repo_root, base FROM thread_worktree_repositories WHERE checkout = ?", row.path)
  checkouts.set(row.path, { thread: row.thread_id, repos: members.length ? members.map((m) => ({ path: m.path, repoRoot: m.repo_root, base: m.base })) : [{ path: row.path, repoRoot: row.repo_root, base: row.base }] })
}
for (const [path, checkout] of checkouts) {
  const bytes = await bytesOf(path)
  let held: string | undefined, localOnly = false
  for (const repo of checkout.repos) {
    if (!existsSync(join(repo.path, ".git"))) { held = "Its repository is unreadable."; break }
    if ((await git(repo.path, "status", "--porcelain").catch(() => "x")).length) { held = "Uncommitted changes."; break }
    const head = await git(repo.path, "rev-parse", "HEAD")
    const remotes = (await git(repo.path, "remote")).split("\n").filter(Boolean)
    const onRemote = remotes.length > 0 && (await git(repo.path, "for-each-ref", "--contains", head, "--format=%(refname)", ...remotes.map((r) => `refs/remotes/${r}/`))).length > 0
    const landing = summaries[repo.path]?.summary?.landing?.kind
    if (!onRemote && head !== repo.base && landing !== "merged" && landing !== "empty") localOnly = true
    const entries = (await git(repo.path, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z")).split("\0").filter(Boolean)
    if ((await privateIgnored(repo.path, repo.repoRoot, entries, heldBy(repo.path))).length) { held = "Ignored files only it holds."; break }
  }
  const { thread } = checkout
  const quiet = quietDays(thread) >= WORKTREE_QUIET_DAYS && (await newestWrite(path, 50_000)) < now - WORKTREE_QUIET_DAYS * DAY
  const base = { store: "worktrees", path, thread, label: title(thread), bytes }
  if (held) push({ ...base, tier: ended(thread) && quiet ? "cold" : "hot", reason: `${held} Kept; on the cloud plan a checkpoint in the account lets it go.` })
  else if (!quiet) push({ ...base, tier: "hot", reason: "Changed or worked in within the quiet days." })
  else if (ended(thread)) push({ ...base, tier: "waste", consent: localOnly ? "ok" : "now", reason: localOnly ? "Finished; commits only on this Mac, kept by a ref of Mako's." : "Finished, clean, pushed or landed; made again on the next message." })
  else push({ ...base, tier: "waste", consent: "ok", reason: "Quiet and clean, not finished; made again on the next message." })
}

// ── Thread scratch and data ──
const registered = new Set((await readdir(join(userRoot, "scratch-owners")).catch((): string[] => [])).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)))
const threadData = join(userRoot, "thread-data")
for (const name of await readdir(threadData).catch((): string[] => [])) {
  const folder = join(threadData, name)
  if (name === "owned") continue
  const thread = titles.has(name) ? name : undefined
  for (const part of await readdir(folder).catch((): string[] => [])) {
    const path = join(folder, part)
    const bytes = await bytesOf(path)
    const recent = (await newestWrite(path)) > now - RECENT_WRITE_MS
    const store = part === "scratch" ? "scratch" : "thread-data"
    const base = { store, path, ...(thread && { thread }), label: thread ? title(thread) : `${name} (a folder's app data)`, bytes }
    if (!thread) { push({ ...base, tier: recent ? "hot" : "waste", ...(!recent && { consent: "ok" as const }), reason: "A folder's app data, shared by every Thread there." }); continue }
    if (recent) { push({ ...base, tier: "hot", reason: "Written in the last two days." }); continue }
    if (part === "scratch" && registered.has(thread)) {
      const goes = ended(thread) || quietDays(thread) >= SCRATCH_IDLE_DAYS
      push({ ...base, tier: goes ? "waste" : "hot", ...(goes && { consent: "now" as const }), reason: goes ? "Disposable scratch of a finished or quiet Thread." : "Its Thread was worked in within three days." })
    } else {
      const now_ = sessionsArchived(thread) || (edges.get(thread)?.closed_at != null && quietDays(thread) >= SCRATCH_IDLE_DAYS)
      push({ ...base, tier: "waste", consent: now_ ? "now" : "ok", reason: part === "scratch" ? "Scratch an agent made itself; nothing registered it." : "Data from before scratch had a place of its own." })
    }
  }
}

// ── Rewind checkpoints: the oldest go until the newest 8 GiB are left ──
const snapshotsRoot = join(dataRoot, "workspace-snapshots")
const snapshots = open(join(snapshotsRoot, "snapshots.sqlite"))
const checkpoints: { id: string; scope: string; createdAt: number; bytes: number }[] = []
for (const row of rows<{ id: string; value: string }>(snapshots, "SELECT id, value FROM snapshots")) {
  const value = CheckpointSchema.parse(JSON.parse(row.value))
  checkpoints.push({ id: row.id, scope: value.scope, createdAt: value.createdAt, bytes: await bytesOf(join(snapshotsRoot, row.id)) })
}
checkpoints.sort((a, b) => a.createdAt - b.createdAt)
let rewindLeft = checkpoints.reduce((sum, row) => sum + row.bytes, 0)
const rewindTotal = rewindLeft
for (const checkpoint of checkpoints) {
  if (rewindLeft <= REWIND_BUDGET) break
  rewindLeft -= checkpoint.bytes
  push({ store: "snapshots", path: join(snapshotsRoot, checkpoint.id), label: `Rewind checkpoint in ${checkpoint.scope.split("/").pop()}`, bytes: checkpoint.bytes, tier: "waste", consent: "now", reason: existsSync(checkpoint.scope) ? "Settled turn past the 8 GiB budget, oldest first." : "Its workspace is gone." })
}

// ── Update build copies ──
for (const name of ["checkout.noindex", "upstream.noindex"]) {
  const path = join(dataRoot, "updates", name)
  if (!existsSync(path)) continue
  let used = (await lstat(path)).mtimeMs
  for (const entry of await readdir(path)) used = Math.max(used, (await lstat(join(path, entry))).mtimeMs)
  const idle = now - used >= BUILD_COPY_IDLE_DAYS * DAY
  push({ store: "updates", path, label: name, bytes: await bytesOf(path), tier: idle ? "waste" : "hot", ...(idle && { consent: "now" as const }), reason: idle ? "No build has used it for two weeks." : "Builds use it." })
}

// ── History the account would hold: per Thread, under each choice of hot days ──
const historyThreads = new Set([...recordBytes.keys(), ...journalBytes.keys(), ...cursorBytes.keys()])
const cold = (days: number) => {
  let records = 0, journals = 0, cursor = 0, threadsCold = 0
  for (const thread of historyThreads) {
    if (hot(thread, days)) continue
    threadsCold++
    records += recordBytes.get(thread) ?? 0
    journals += journalBytes.get(thread) ?? 0
    cursor += cursorBytes.get(thread) ?? 0
  }
  const worktrees = items.filter((item) => item.store === "worktrees" && item.tier !== "waste" && item.thread && !hot(item.thread, days)).reduce((sum, item) => sum + item.bytes, 0)
  return { threads: threadsCold, records, journals, cursor, worktrees, total: records + journals + cursor + worktrees }
}

// ── Report ──
const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`
const sum = (filter: (item: Item) => boolean) => items.filter(filter).reduce((total, item) => total + item.bytes, 0)
const stores = [...new Set(items.map((item) => item.store))]
const lines = [
  "Store          listed     waste now   waste OK    hot/kept",
  ...stores.map((store) => [store.padEnd(13), gb(sum((i) => i.store === store)).padStart(9), gb(sum((i) => i.store === store && i.consent === "now")).padStart(11), gb(sum((i) => i.store === store && i.consent === "ok")).padStart(10), gb(sum((i) => i.store === store && i.tier !== "waste")).padStart(11)].join(" ")),
  `rewind checkpoints: ${gb(rewindTotal)} now, ${gb(rewindLeft)} after the budget`,
  `records: ${gb(heldWhole)} of sessions the account holds whole now; ${gb(unthreaded)} in sessions no Thread lists`,
  "",
  "Cold under each choice of hot days (history the account would hold, and worktrees it would need a checkpoint of):",
  ...dayChoices.map((days) => { const c = cold(days); return `  ${String(days).padStart(2)} days: ${c.threads} Threads, ${gb(c.total)} (records ${gb(c.records)}, journals ${gb(c.journals)}, Cursor agents ${gb(c.cursor)}, held worktrees ${gb(c.worktrees)})` }),
  "",
  `Waste on every plan: ${gb(sum((i) => i.consent === "now"))} by itself, ${gb(sum((i) => i.consent === "ok"))} more with the person's OK.`,
]
console.log(lines.join("\n"))
if (out) await writeFile(out, JSON.stringify({ at: new Date(now).toISOString(), items: items.sort((a, b) => b.bytes - a.bytes), cold: Object.fromEntries(dayChoices.map((days) => [days, cold(days)])) }, null, 1))
for (const db of [threads, archives, records, snapshots]) db.close()
