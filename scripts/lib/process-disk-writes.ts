import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { z } from "zod"

/**
 * What a process has written, as the system counts it: the file-backed memory it dirtied. That is what macOS's own
 * "disk writes" reports count, and it takes in what instrumenting the writers can't see, SQLite's temporary files among
 * it, whether or not the bytes reached the disk before their file was removed.
 */
const Rows = z.array(z.object({ pid: z.number(), logicalWriteBytes: z.number().optional() }))

/** Reads the bytes each process named has written since it started; undefined where the system doesn't say. `folder` holds the sampler. */
export function diskWriteReader(folder: string): ((pids: readonly number[]) => Map<number, number>) | undefined {
  if (process.platform === "darwin") {
    mkdirSync(folder, { recursive: true })
    const sampler = resolve(folder, "rusage-sample")
    execFileSync("cc", ["-O2", "-o", sampler, resolve(dirname(fileURLToPath(import.meta.url)), "../rusage-sample.c")])
    return (pids) => new Map(Rows.parse(JSON.parse(execFileSync(sampler, pids.map(String), { encoding: "utf8" }))).flatMap((row) => row.logicalWriteBytes === undefined ? [] : [[row.pid, row.logicalWriteBytes] as const]))
  }
  if (process.platform !== "linux") return undefined
  return (pids) => new Map(pids.flatMap((pid) => {
    try {
      return [[pid, Number(/^write_bytes: (\d+)$/m.exec(readFileSync(`/proc/${pid}/io`, "utf8"))?.[1] ?? 0)] as const]
    } catch {
      // Gone already: what it wrote is lost with it.
      return []
    }
  }))
}

/** One process a library started, by its arguments, and what it wrote: as the system counts it, and to the disk. */
export type ChildWrites = { args: string[]; bytes: number; disk: number }

/**
 * Runs `program` through a recorder that counts each of its processes' writes, for a bench to give as the program a
 * library starts (`new Git({ resolveExecutable })`): a process's own count never takes in its children's. `take` answers
 * those finished since it was last asked. Undefined where the system doesn't say (all but macOS). `folder` holds the
 * recorder and its log.
 */
export function childWriteRecorder(folder: string, program: string): { executable: string; take(): ChildWrites[] } | undefined {
  if (process.platform !== "darwin") return undefined
  mkdirSync(folder, { recursive: true })
  const executable = resolve(folder, "written-by"), log = resolve(folder, "written-by.log")
  execFileSync("cc", ["-O2", "-o", executable, resolve(dirname(fileURLToPath(import.meta.url)), "../written-by.c")])
  writeFileSync(log, "")
  process.env.WRITTEN_BY_REAL = program
  process.env.WRITTEN_BY_LOG = log
  let read = 0
  return {
    executable,
    take() {
      const text = readFileSync(log, "utf8")
      const lines = text.slice(read).split("\n").filter(Boolean)
      read = text.length
      return lines.map((line) => {
        const [bytes = "0", disk = "0", ...args] = line.split("\t")
        return { args, bytes: Number(bytes), disk: Number(disk) }
      })
    },
  }
}

/** What the processes read `before` have written by `after`, and those started since in all. */
export function grown(before: ReadonlyMap<number, number>, after: ReadonlyMap<number, number>): number {
  let total = 0
  for (const [pid, bytes] of after) total += bytes - (before.get(pid) ?? 0)
  return total
}

export const megabytes = (bytes: number) => Math.round(bytes / 100_000) / 10

/** A host's pid and those of its own processes that keep Mako's stores: the session reader and its backfill passes, not agents or tools. */
export function ownProcesses(host: number): number[] {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n")
    .flatMap((line) => {
      const [, pid, parent, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? []
      return pid && parent && command ? [{ pid: Number(pid), parent: Number(parent), command }] : []
    })
  const own = [host]
  for (const parent of own) for (const row of rows) if (row.parent === parent && /daemon-main\.js/.test(row.command)) own.push(row.pid)
  return own
}
