import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, realpath, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { performance } from "node:perf_hooks"
import { AppKeySchema, type AppKey } from "@mako/host/contracts/thread-environments"
import { ThreadIdSchema, type ThreadId } from "@mako/host/contracts/thread-identity"
import type { ThreadWorktree } from "@mako/host/contracts/thread-worktrees"
import { AppDataRetention } from "@mako/host/workspaces/app-data-retention"
import { WorktreeRetention } from "@mako/host/workspaces/worktree-retention"
import { z } from "zod"
import { removeScratch } from "./lib/remove-scratch.mjs"

/**
 * The hourly retention passes on a world shaped like a busy Mac's (2026-12-19 profiles): `thread-data` holding about
 * 3,700 items to judge (one folder's app data with 3,100 entries, 600 Threads' folders), an open-file list of 57,582
 * paths as lsof's `-F0n` output, 515 app records to read for what's running, and a checkout of 30,000 files. It reports
 * the main thread's busy time (event-loop utilization) for each pass, which is what the desk waits behind.
 *
 *   npx tsx scripts/bench-retention-passes.ts [world folder]
 *
 * The world is made in the folder given (a temporary one by default) and removed after.
 */
const DAY = 86_400_000
const FOLDER_PARTS = 3_100
const THREADS = 600
const OPEN_PATHS = 57_582
const APPS = 515
const CHECKOUT_FILES = 30_000
const RunsSchema = z.record(z.string(), z.object({ pid: z.number() }))

const base = await realpath(await mkdtemp(join(process.argv[2] ?? tmpdir(), "mako-bench-retention-")))
try {
  const root = join(base, "thread-data")
  const old = new Date(Date.now() - 10 * DAY)
  const folder = AppKeySchema.parse("folder-0123456789abcdef")
  const threads: ThreadId[] = Array.from({ length: THREADS }, () => ThreadIdSchema.parse(randomUUID()))
  const made: string[] = []
  const entry = async (path: string) => {
    await mkdir(path, { recursive: true })
    await writeFile(join(path, "payload"), "x")
    made.push(join(path, "payload"), path)
  }
  for (let index = 0; index < FOLDER_PARTS; index++) await entry(join(root, folder, `part-${index}`))
  for (const thread of threads) for (const part of ["bench", "build"]) await entry(join(root, thread, part))
  for (const path of made) await utimes(path, old, old)

  // What's running is read from each app's records, as `ThreadProcesses.activeRead` reads them.
  const records = join(base, "thread-environments")
  for (let index = 0; index < APPS; index++) {
    await mkdir(join(records, `folder-${index.toString(16).padStart(16, "0")}`), { recursive: true })
    await writeFile(join(records, `folder-${index.toString(16).padStart(16, "0")}`, "runs.json"), JSON.stringify({ web: { pid: 1, kind: "app", name: "web" } }))
  }
  const running = async (): Promise<AppKey[]> => {
    const apps: AppKey[] = []
    for (const name of await readdir(records)) {
      const runs = RunsSchema.parse(JSON.parse(await readFile(join(records, name, "runs.json"), "utf8")))
      // None runs: every record names a process that ended.
      if (Object.values(runs).some((run) => run.pid === 0)) apps.push(AppKeySchema.parse(name))
    }
    return apps
  }

  // lsof's output, parsed on each look as the host's `openFiles` parses it; a few paths fall inside Threads' folders.
  const fields: string[] = []
  for (let index = 0; index < OPEN_PATHS; index++) {
    if (index % 40 === 0) fields.push(`p${1000 + index}`)
    fields.push(index % 5_000 === 0 ? `n${join(root, threads[index % THREADS]!, "bench", "payload")}` : `n/Users/someone/Library/Caches/app-${index % 300}/file-${index}.db`)
  }
  const lsof = fields.join("\0")
  const openFiles = async (): Promise<string[]> => {
    const paths: string[] = []
    for (const field of lsof.split("\0")) if (field.startsWith("n/")) paths.push(field.slice(1))
    return paths
  }

  const deps = {
    root, title: () => undefined, known: () => true, owner: () => ({ quietAt: Date.now() - 10 * DAY, finishedAt: Date.now() - 10 * DAY }),
    archived: () => false, fin: () => false, ancestorsClosed: () => true, whose: () => "a project",
    runningApps: running,
    using: async () => [], openFiles, idleDays: async () => 3,
  }
  const appData = new AppDataRetention(deps)
  const busy = async <T>(work: () => Promise<T>): Promise<{ result: T; mainMs: number; wallMs: number }> => {
    const started = performance.now()
    const before = performance.eventLoopUtilization()
    const result = await work()
    return { result, mainMs: Math.round(performance.eventLoopUtilization(before).active), wallMs: Math.round(performance.now() - started) }
  }
  for (const pass of ["first", "second"]) {
    const { result, mainMs, wallMs } = await busy(() => appData.items())
    console.log(`app data, ${pass} pass: ${result.length} items, main thread ${mainMs} ms busy, ${wallMs} ms in all`)
  }

  // One checkout of a Fin finished long ago, with its files in nested folders.
  const checkouts = join(base, "worktrees")
  const checkout = join(checkouts, "checkout")
  for (let index = 0; index < CHECKOUT_FILES; index++) {
    const directory = join(checkout, `d${index % 100}`, `e${index % 30}`)
    if (index < 3_000) await mkdir(directory, { recursive: true })
    await writeFile(join(directory, `f${index}`), "x")
  }
  const fin = ThreadIdSchema.parse(randomUUID())
  const rows: ThreadWorktree[] = [{ path: checkout, thread: fin, repoRoot: join(base, "repo"), project: join(base, "repo"), branch: "fin", base: "0".repeat(40), createdAt: Date.now() - 30 * DAY }]
  const worktrees = new WorktreeRetention({
    file: join(base, "worktree-retention.json"), root: checkouts, worktrees: () => rows, finished: () => Date.now() - 20 * DAY,
    closedFinished: () => true, using: async () => [], openFiles,
    repository: async () => ({ head: "1".repeat(40), blocked: null, remote: true, ignored: [] }),
    fetch: async () => {}, remove: async () => {}, packagesRemoved: async () => {},
  })
  const { result, mainMs, wallMs } = await busy(() => worktrees.preview())
  console.log(`worktrees: ${result.checkouts.length} checkout of ${CHECKOUT_FILES} files, main thread ${mainMs} ms busy, ${wallMs} ms in all`)
  worktrees.close()
} finally {
  removeScratch(base)
}
