import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { lstat, readdir, readFile, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { z } from "zod"
import { MOVE_CHECKPOINT_MAX_BYTES } from "@mako/protocol/moves"
import { storedRetirementState } from "@mako/host/conversations/live-journal"
import { rebuildable, type Rebuildable } from "@mako/host/workspaces/worktree-rebuildable"

/**
 * What retiring this Mac's quiet worktrees and removing finished Threads' scratch and data would do, without doing any
 * of it (docs/storage.md, "Cold worktrees"). It only reads: the stores open read-only, journals through the host's own
 * read-only reader, and Git runs with optional locks off so `status` never refreshes an index.
 *
 *   npx tsx scripts/worktree-retire-dry-run.ts [--home ~/.mako] [--journals <dir>] [--days 7] [--scratch-days 3]
 *     [--private-size <helper>] [--json out.json]
 *
 * Quiet time is the host's (`storedRetirementState`): when work last moved in each of the Thread's conversations, as
 * their journals record it, and only once every one is settled. What a checkpoint leaves out is the host's explicit
 * list (`rebuildable`) without the recipe's install outputs, which a script can't read, so it keeps more, never less.
 * `--private-size` names a helper printing a folder's allocated and unshared bytes tab-separated (APFS clones counted
 * once); without it bytes are `du`'s, which counts a clone in full. Archived and finished are read as the host reads
 * them where a script can, and the host checks each again before anything goes.
 */
const run = promisify(execFile)
const args = process.argv.slice(2)
const option = (name: string) => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
const home = option("--home") ?? join(homedir(), ".mako")
const journals = option("--journals") ?? join(homedir(), "Library", "Application Support", "mako", "conversations")
const archivesDb = join(journals, "..", "thread-archives.sqlite")
const days = Number(option("--days") ?? 7)
const scratchDays = Number(option("--scratch-days") ?? 3)
const privateSize = option("--private-size")
const jsonOut = option("--json")
const DAY = 86_400_000
const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" }

const git = async (cwd: string, ...argv: string[]) => (await run("git", ["--no-optional-locks", ...argv], { cwd, env, maxBuffer: 64 * 1024 ** 2, encoding: "utf8" })).stdout
const gitOr = (cwd: string, ...argv: string[]) => git(cwd, ...argv).catch(() => "")

async function sql(file: string, query: string): Promise<string[][]> {
  if (!existsSync(file)) return []
  const { stdout } = await run("sqlite3", ["-readonly", "-separator", "\t", `file:${file}?mode=ro`, query], { maxBuffer: 256 * 1024 ** 2, encoding: "utf8" })
  return stdout.split("\n").filter(Boolean).map((line) => line.split("\t"))
}

interface Size { bytes: number; unshared?: number }

async function size(path: string): Promise<Size> {
  if (privateSize) {
    const { stdout } = await run(privateSize, [path], { encoding: "utf8" }).catch(() => ({ stdout: "" }))
    const [allocated, unshared] = stdout.split("\t")
    if (unshared) return { bytes: Number(allocated), unshared: Number(unshared) }
  }
  const { stdout } = await run("du", ["-sk", path], { encoding: "utf8", maxBuffer: 1024 ** 2 }).catch(() => ({ stdout: "0" }))
  return { bytes: Number(stdout.split("\t")[0]) * 1024 }
}

async function entriesBytes(root: string, entries: readonly string[]): Promise<number> {
  let bytes = 0
  for (const entry of entries) {
    const path = join(root, entry.replace(/\/$/, ""))
    const info = await lstat(path).catch(() => undefined)
    if (info) bytes += info.isDirectory() ? (await size(path)).bytes : info.size
  }
  return bytes
}

const nul = (text: string) => text.split("\0").filter(Boolean)

// ---- Threads, as the host reads their quiet time ----

const threadsDb = join(home, "threads.sqlite")
const conversations = new Map<string, string[]>()
for (const [thread, conversation] of await sql(threadsDb, `SELECT m.thread_id, coalesce((SELECT j.conversation_id FROM journals j WHERE j.session_id = m.session_id ORDER BY j.created_at DESC, j.conversation_id DESC LIMIT 1), '') FROM memberships m`))
  if (conversation) conversations.set(thread!, [...conversations.get(thread!) ?? [], conversation])
const titles = new Map((await sql(threadsDb, "SELECT id, coalesce(title, auto_title, '') FROM threads")).map(([id, title]) => [id!, title ?? ""]))
const fins = new Map((await sql(threadsDb, "SELECT child_thread, coalesce(closed_at, '') FROM thread_parents")).map(([child, closed]) => [child!, closed ? Number(closed) : undefined]))
const archived = new Set((await sql(archivesDb, "SELECT key FROM archives WHERE key LIKE 'live:%'")).map(([key]) => key!.slice("live:".length)))

type ThreadState = { kind: "settled"; quietAt: number } | { kind: "unsettled" | "unknown"; why: string }
const states = new Map<string, ThreadState>()
function threadState(thread: string): ThreadState {
  const known = states.get(thread)
  if (known) return known
  const list = conversations.get(thread) ?? []
  let state: ThreadState = list.length ? { kind: "settled", quietAt: 0 } : { kind: "unknown", why: "no conversation on this Mac" }
  for (const id of list) {
    const stored = storedRetirementState(journals, id)
    if (!stored) { state = { kind: "unknown", why: "a journal is missing or unreadable" }; break }
    if (!stored.finished) { state = { kind: "unsettled", why: "a conversation is running, asking or has work queued" }; break }
    if (state.kind === "settled") state.quietAt = Math.max(state.quietAt, stored.at)
  }
  states.set(thread, state)
  return state
}
const threadArchived = (thread: string) => {
  const list = conversations.get(thread) ?? []
  return list.length > 0 && list.every((id) => archived.has(id))
}

const now = Date.now()
const ago = (at: number) => Math.round((now - at) / DAY * 10) / 10

// ---- Worktrees ----

interface LeftOut { path: string; why: Rebuildable; bytes: number }
interface Repository {
  path: string
  sourcePresent: boolean
  reanchorTo?: string
  unpushed: number
  staged: number
  unstaged: number
  conflicts: number
  untracked: number
  keptBytes: number
  keptIgnored: string[]
  leftOut: LeftOut[]
}

async function sourcePresent(repoRoot: string): Promise<boolean> {
  return existsSync(join(repoRoot, ".git")) && Boolean((await gitOr(repoRoot, "rev-parse", "--verify", "--quiet", "HEAD")).trim())
}

async function repository(path: string, repoRoot: string): Promise<Repository> {
  const present = await sourcePresent(repoRoot)
  let reanchorTo: string | undefined
  if (!present) {
    const main = /^worktree (.+)$/m.exec(await gitOr(path, "worktree", "list", "--porcelain"))?.[1]
    if (main && main !== path && await sourcePresent(main)) reanchorTo = main
  }
  let staged = 0, unstaged = 0, conflicts = 0
  const untracked: string[] = []
  for (const line of nul(await gitOr(path, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=no"))) {
    const [x, y] = [line[0], line[1]]
    if (x === "?") untracked.push(line.slice(3))
    else if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) conflicts++
    else {
      if (x && x !== " ") staged++
      if (y && y !== " ") unstaged++
    }
  }
  const changed = Buffer.byteLength(await gitOr(path, "diff", "HEAD", "--binary"))
  const keptIgnored: string[] = []
  const leftOut: LeftOut[] = []
  for (const entry of nul(await gitOr(path, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"))) {
    const why = rebuildable(entry)
    if (why) leftOut.push({ path: entry, why, bytes: await entriesBytes(path, [entry]) })
    else keptIgnored.push(entry)
  }
  return {
    path, sourcePresent: present, ...(reanchorTo && { reanchorTo }),
    unpushed: Number((await gitOr(path, "rev-list", "--count", "HEAD", "--not", "--remotes")).trim() || 0),
    staged, unstaged, conflicts, untracked: untracked.length,
    keptBytes: changed + await entriesBytes(path, untracked) + await entriesBytes(path, keptIgnored), keptIgnored, leftOut,
  }
}

interface Checkout {
  checkout: string
  thread: string
  title: string
  verdict: "would retire" | "would re-anchor, then retire" | "stays" | "blocked"
  why: string
  quietDays?: number
  keptBytes: number
  freed: Size
  repositories: Repository[]
}

const device = (await sql(threadsDb, "SELECT device_id FROM thread_worktrees GROUP BY device_id ORDER BY count(*) DESC LIMIT 1"))[0]?.[0] ?? ""
const groups = new Map<string, { thread: string; members: { path: string; repoRoot: string }[] }>()
for (const [checkout, thread, path, repoRoot] of await sql(threadsDb, `SELECT w.path, w.thread_id, coalesce(r.path, w.path), coalesce(r.repo_root, w.repo_root)
  FROM thread_worktrees w LEFT JOIN thread_worktree_repositories r ON r.checkout = w.path WHERE w.device_id = '${device.replaceAll("'", "''")}'`)) {
  const group = groups.get(checkout!) ?? { thread: thread!, members: [] }
  group.members.push({ path: path!, repoRoot: repoRoot! })
  groups.set(checkout!, group)
}

const checkouts: Checkout[] = []
let missing = 0
for (const [checkout, { thread, members }] of groups) {
  if (!existsSync(checkout)) { missing++; continue }
  const base = { checkout, thread, title: titles.get(thread) ?? "", keptBytes: 0, freed: { bytes: 0 }, repositories: [] }
  const state = threadState(thread)
  if (state.kind !== "settled") { checkouts.push({ ...base, verdict: "stays", why: state.why }); continue }
  const quietDays = ago(state.quietAt)
  if (quietDays < days) { checkouts.push({ ...base, verdict: "stays", why: `worked in within ${days} days`, quietDays }); continue }
  const repositories: Repository[] = []
  for (const member of members) repositories.push(await repository(member.path, member.repoRoot))
  const stranded = repositories.filter((each) => !each.sourcePresent)
  const blocked = repositories.some((each) => each.conflicts) ? "Git conflicts"
    : stranded.some((each) => !each.reanchorTo) ? "its source checkout is gone and its repository has no main checkout on this Mac"
    : repositories.some((each) => each.keptBytes > MOVE_CHECKPOINT_MAX_BYTES) ? `a repository's checkpoint would pass ${MOVE_CHECKPOINT_MAX_BYTES / 1024 ** 2} MB`
    : undefined
  checkouts.push({
    ...base, quietDays, repositories,
    verdict: blocked ? "blocked" : stranded.length ? "would re-anchor, then retire" : "would retire",
    why: blocked ?? `quiet ${quietDays} days`,
    keptBytes: repositories.reduce((sum, each) => sum + each.keptBytes, 0),
    freed: await size(checkout),
  })
  process.stderr.write(".")
}
process.stderr.write("\n")

// ---- Scratch and Thread data ----

interface Folder {
  path: string
  thread: string
  title: string
  kind: "scratch" | "data" | "app data"
  verdict: "would go" | "stays" | "needs your OK"
  why: string
  size: Size
}

const threadData = join(home, "thread-data")
// Only whether the owner record is complete, as `thread-scratch.ts` reads it, and when the scratch was last handed out.
const OwnerRecord = z.object({ identity: z.object({ device: z.string(), inode: z.string() }).optional(), usedAt: z.number().optional() })
const owners = async (registry: string, thread: string) => {
  const text = await readFile(join(registry, `${thread}.json`), "utf8").catch(() => "")
  return text ? OwnerRecord.safeParse(JSON.parse(text)).data : undefined
}
const keep = (path: string) => existsSync(join(path, ".keep"))
const folders: Folder[] = []

function scratchVerdict(thread: string, usedAt: number): Pick<Folder, "verdict" | "why"> {
  const state = threadState(thread)
  if (threadArchived(thread)) return { verdict: "would go", why: "its Thread is archived" }
  if (state.kind !== "settled") return { verdict: "stays", why: state.why }
  const closed = fins.get(thread)
  if (closed !== undefined && closed >= usedAt) return { verdict: "would go", why: "its Fin finished" }
  const quietAt = Math.max(state.quietAt, usedAt)
  return ago(quietAt) >= scratchDays ? { verdict: "would go", why: `quiet ${scratchDays}+ days` } : { verdict: "stays", why: `used within ${scratchDays} days` }
}

for (const name of (await readdir(threadData).catch(() => [])).toSorted()) {
  if (name === "owned") continue
  const folder = join(threadData, name)
  if (!(await lstat(folder)).isDirectory()) continue
  const title = titles.get(name) ?? ""
  for (const child of await readdir(folder)) {
    const path = join(folder, child)
    if (child === "scratch" && (await lstat(path)).isDirectory()) {
      const record = await owners(join(home, "scratch-owners"), name)
      const base = { path, thread: name, title, kind: "scratch" as const, size: await size(path) }
      if (keep(path)) folders.push({ ...base, verdict: "stays", why: "it holds .keep" })
      else if (!record?.identity) folders.push({ ...base, verdict: "needs your OK", why: titles.has(name) ? "made before scratch had an owner record, so the host never removes it" : "its Thread isn't on this Mac" })
      else folders.push({ ...base, ...scratchVerdict(name, record.usedAt ?? 0) })
    } else {
      // What an app or an agent left beside the scratch: Settings › Maintenance's (`app-data-retention.ts`).
      folders.push({ path, thread: name, title, kind: "app data", verdict: "stays", why: "app data: Settings › Maintenance lists it", size: await size(path) })
    }
  }
  process.stderr.write(",")
}
for (const name of (await readdir(join(threadData, "owned")).catch(() => [])).toSorted()) {
  const path = join(threadData, "owned", name)
  const record = await owners(join(home, "thread-data-owners"), name)
  const base = { path, thread: name, title: titles.get(name) ?? "", kind: "data" as const, size: await size(path) }
  const state = threadState(name)
  if (keep(path)) folders.push({ ...base, verdict: "stays", why: "it holds .keep" })
  else if (!record?.identity) folders.push({ ...base, verdict: "needs your OK", why: "no owner record" })
  else if (threadArchived(name)) folders.push({ ...base, verdict: "would go", why: "its Thread is archived" })
  else if (!fins.has(name)) folders.push({ ...base, verdict: "stays", why: "a personal Thread keeps its evidence until it's archived" })
  else if (state.kind !== "settled" || fins.get(name) === undefined) folders.push({ ...base, verdict: "stays", why: "its Fin hasn't finished" })
  else folders.push({ ...base, verdict: "would go", why: "its Fin finished (the host also needs every Thread above it closed)" })
}
process.stderr.write("\n")

// ---- Report ----

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(2)} GB`
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`
const sized = (each: Size) => `${gb(each.bytes)}${each.unshared !== undefined ? ` (${gb(each.unshared)} unshared)` : ""}`
const total = (list: readonly Size[]): Size => ({
  bytes: list.reduce((sum, each) => sum + each.bytes, 0),
  ...(privateSize && { unshared: list.reduce((sum, each) => sum + (each.unshared ?? 0), 0) }),
})
const count = <T,>(list: readonly T[], key: (each: T) => string) => [...Map.groupBy(list, key)].map(([name, each]) => `${name}: ${each.length}`).join(", ")

const going = checkouts.filter((each) => each.verdict.startsWith("would"))
console.log(`Worktrees: ${groups.size} registered, ${missing} already gone from disk`)
console.log(`  ${count(checkouts, (each) => each.verdict === "stays" ? `stays (${each.why})` : each.verdict)}`)
console.log(`  checkpoints would keep ${gb(going.reduce((sum, each) => sum + each.keptBytes, 0))} uncompressed; removing them frees ${sized(total(going.map((each) => each.freed)))}`)
for (const each of checkouts.filter((each) => each.verdict !== "stays").toSorted((a, b) => b.freed.bytes - a.freed.bytes)) {
  console.log(`${each.verdict.padEnd(28)} ${String(each.quietDays).padStart(5)}d  keep ${mb(each.keptBytes).padStart(9)}  free ${sized(each.freed)}  ${each.checkout.replace(homedir(), "~")}  ${each.title.slice(0, 50)}${each.verdict === "blocked" ? `  — ${each.why}` : ""}`)
  for (const repo of each.repositories) {
    const left = [...Map.groupBy(repo.leftOut, (entry) => entry.why)].map(([why, list]) => `${why} ${mb(list.reduce((sum, entry) => sum + entry.bytes, 0))} (${list.slice(0, 3).map((entry) => entry.path).join(" ")}${list.length > 3 ? " …" : ""})`)
    console.log(`    ${repo.path.slice(each.checkout.length + 1) || "."}: ${repo.unpushed} unpushed, ${repo.staged}+${repo.unstaged} changed, ${repo.untracked} untracked; ignored kept: ${repo.keptIgnored.length ? repo.keptIgnored.slice(0, 6).join(" ") + (repo.keptIgnored.length > 6 ? " …" : "") : "none"}; left out: ${left.join("; ") || "none"}`)
  }
}
console.log("")
console.log(`Scratch and Thread data: ${folders.length} folders, ${sized(total(folders.map((each) => each.size)))}`)
for (const [kind, list] of Map.groupBy(folders, (each) => each.kind)) {
  for (const [verdict, some] of Map.groupBy(list, (each) => each.verdict))
    console.log(`  ${kind}, ${verdict}: ${some.length}, ${sized(total(some.map((each) => each.size)))}  [${count(some, (each) => each.why)}]`)
}
for (const each of folders.filter((each) => each.verdict !== "stays" || each.size.bytes > 1e9).toSorted((a, b) => (b.size.unshared ?? b.size.bytes) - (a.size.unshared ?? a.size.bytes)).slice(0, 60))
  console.log(`${each.verdict.padEnd(14)} ${each.kind.padEnd(8)} ${sized(each.size).padStart(26)}  ${each.path.replace(homedir(), "~")}  ${each.title.slice(0, 40)}  — ${each.why}`)
if (jsonOut) await writeFile(jsonOut, JSON.stringify({ checkouts, folders }, null, 2))
