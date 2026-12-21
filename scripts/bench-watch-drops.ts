import "./lib/scratch-git.mjs"
import { Git } from "@mako/git"
import { execFile, execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { watchTree } from "@mako/host/workspaces/tree-watcher"
import { childBackend } from "@mako/host/workspaces/watch-backend"
import { WatchReadings } from "@mako/host/workspaces/watch-readings"

/*
 * A burst of file events through the host's own `watchTree` and watcher child, as agents at work in several worktrees
 * make one: every worktree checks out one branch and then the other, over and over, all at once. Prints how often
 * events were dropped and by whom (`client`: this child didn't read them in time), the child's CPU, and how late the
 * last change of the burst was heard. Each dropped stretch costs its root a rescan, so the number to bring down is the
 * drops.
 *
 * The worktrees are made under `MAKO_THREAD_SCRATCH_DIR`, or the home folder's `.mako-bench`: the temporary folder
 * is never watched. `--child <script>` measures another build of the child.
 *
 *   npx tsx scripts/bench-watch-drops.ts [--worktrees 6] [--files 8000] [--folders 1200] [--rounds 2] [--child <script>]
 */

const argv = process.argv.slice(2)
const option = (name: string) => {
  const at = argv.indexOf(name)
  return at >= 0 ? argv[at + 1] : undefined
}
const worktrees = Number(option("--worktrees") ?? 6)
const files = Number(option("--files") ?? 8000)
const folders = Number(option("--folders") ?? 1200)
const rounds = Number(option("--rounds") ?? 2)
const child = option("--child")

const parent = process.env.MAKO_THREAD_SCRATCH_DIR ?? join(homedir(), ".mako-bench")
mkdirSync(parent, { recursive: true })
const base = realpathSync(mkdtempSync(join(parent, "watch-drops-")))
const run = promisify(execFile)
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** `files` files over `folders` folders: half the folders are only this side's, so a checkout deletes and makes folders too. */
function fill(root: string, side: string): void {
  const made = Array.from({ length: folders }, (_, index) => join(root, "packages", `p${index % 24}`, "src", index % 2 ? `shared-${index}` : `${side}-${index}`))
  for (const folder of made) mkdirSync(folder, { recursive: true })
  for (let index = 0; index < files; index++) writeFileSync(join(made[index % made.length]!, `file-${index}.ts`), `export const ${side} = ${index}\n`)
}

/** The CPU seconds and resident memory of the child and the helper it runs, from `ps`. */
function usage(child: number) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,time="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/))
  const own = rows.filter(([pid, parent]) => pid === String(child) || parent === String(child))
  return {
    cpuS: own.reduce((total, [, , , time = "0"]) => total + time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0), 0),
    rssMb: own.reduce((total, [, , rss]) => total + Number(rss) / 1024, 0),
  }
}

try {
  const origin = join(base, "origin")
  mkdirSync(origin)
  git(origin, "init", "-q", "-b", "left")
  git(origin, "config", "user.email", "bench@example.com")
  git(origin, "config", "user.name", "Bench")
  fill(origin, "left")
  git(origin, "add", "-A")
  git(origin, "commit", "-q", "-m", "left")
  git(origin, "checkout", "-q", "--orphan", "right")
  git(origin, "rm", "-rqf", ".")
  fill(origin, "right")
  git(origin, "add", "-A")
  git(origin, "commit", "-q", "-m", "right")
  const roots = Array.from({ length: worktrees }, (_, index) => join(base, `worktree-${index}`))
  for (const root of roots) git(origin, "worktree", "add", "-q", "--detach", root, "left")
  await sleep(3_000)

  const reasons = new Map<string, number>()
  class Counted extends WatchReadings {
    override dropped(root: string, reason?: Parameters<WatchReadings["dropped"]>[1]): void {
      reasons.set(reason ?? "unsaid", (reasons.get(reason ?? "unsaid") ?? 0) + 1)
      super.dropped(root, reason)
    }
  }
  const heard = { paths: 0, at: 0 }
  const lost = new Set<string>()
  const backend = childBackend(child && resolve(child), new Counted())
  const reader = new Git()
  const watches = roots.map((root) => watchTree(reader, backend, root, (paths) => { heard.paths += paths.length; heard.at = performance.now() }, () => {}, (why) => { if (why === "dropped") lost.add(root) }))
  await Promise.all(watches.map((watch) => watch?.ready))
  await sleep(1_000)
  const pid = Number(execFileSync("pgrep", ["-P", String(process.pid), "-f", "watcher-child"], { encoding: "utf8" }).trim().split("\n")[0])
  const before = usage(pid)
  const started = performance.now()
  for (let round = 0; round < rounds; round++) await Promise.all(roots.map((root) => run("git", ["checkout", "-q", "--detach", round % 2 ? "left" : "right"], { cwd: root })))
  const wroteMs = performance.now() - started
  const wrote = performance.now()
  while (performance.now() - Math.max(heard.at, wrote) < 3_000) await sleep(100)
  const after = usage(pid)
  const drops = [...reasons].map(([reason, count]) => `${reason} ${count}`).join(", ") || "none"
  console.log(`${worktrees} worktrees of ${files} files in ${folders} folders, ${rounds} checkouts each, in ${(wroteMs / 1000).toFixed(1)} s`)
  console.log(`drops: ${drops}; ${lost.size} of ${worktrees} roots to rescan`)
  console.log(`heard ${heard.paths} paths, the last ${Math.max(0, heard.at - wrote).toFixed(0)} ms after the last checkout ended; child ${(after.cpuS - before.cpuS).toFixed(1)} CPU s, ${after.rssMb.toFixed(0)} MB`)
  for (const watch of watches) watch?.close()
} finally {
  rmSync(base, { recursive: true, force: true })
}
process.exit(0)
