import { readFileSync, writeFileSync } from "node:fs"
import { onLinux } from "./platform.js"

/**
 * When a Linux machine runs out of memory, its kernel ends the process with the highest `oom_score`, which is its
 * share of memory plus its `oom_score_adj` (-1000 to 1000). Mako's host keeps the score its service gave it
 * (`OOMScoreAdjust` in `mako-host.service`, the machine agent's unit on a cloud machine), and every child it starts
 * takes this one: a harness, its tools and builds, a terminal's shell. Whatever fills the memory, the kernel ends an
 * agent's process first, never the host, which goes on running the other Threads and says what happened in this one.
 * Raising a score needs no privilege, whatever the host's own score is, and a child's own children inherit it.
 */
export const CHILD_OOM_SCORE = 800

/**
 * Gives a child the host just started `CHILD_OOM_SCORE`, on Linux. Node returns from a spawn once the child has run
 * its program, long before a harness starts anything of its own, so what it starts inherits the score. A child
 * that's gone already, or one the kernel won't let this user write (a set-user-ID program), keeps the score it has.
 */
export function preferKilledForMemory(pid: number | undefined): void {
  if (!pid || !onLinux()) return
  try {
    writeFileSync(`/proc/${pid}/oom_score_adj`, String(CHILD_OOM_SCORE))
  } catch {
    // Gone, or not ours to change: it keeps its score, and the host its own.
  }
}

/** A process's `oom_score_adj` on Linux; undefined elsewhere, or when it's gone. */
export function oomScore(pid: number | "self"): number | undefined {
  if (!onLinux()) return undefined
  try {
    return Number(readFileSync(`/proc/${pid}/oom_score_adj`, "utf8").trim())
  } catch {
    return undefined
  }
}

/**
 * How many processes Linux's out-of-memory killer has ended where the host's children run: its cgroup's
 * `memory.events` `oom_kill`, which counts every kill in the cgroup and below it, whether the machine or the cgroup
 * ran out; else, as in a host at the root of its cgroup tree, the machine's own count (`/proc/vmstat`). Undefined
 * off Linux, or where the kernel counts neither (before 4.13).
 */
export function oomKills(): number | undefined {
  if (!onLinux()) return undefined
  return counted(cgroupEvents(), /^oom_kill (\d+)$/m) ?? counted("/proc/vmstat", /^oom_kill (\d+)$/m)
}

/** The host's cgroup v2 `memory.events`, read from `/proc/self/cgroup` each time: a service may move it. */
function cgroupEvents(): string | undefined {
  try {
    const path = /^0::(\/.*)$/m.exec(readFileSync("/proc/self/cgroup", "utf8"))?.[1]
    return path === undefined ? undefined : `/sys/fs/cgroup${path === "/" ? "" : path}/memory.events`
  } catch {
    return undefined
  }
}

function counted(file: string | undefined, line: RegExp): number | undefined {
  if (!file) return undefined
  try {
    const found = line.exec(readFileSync(file, "utf8"))?.[1]
    return found === undefined ? undefined : Number(found)
  } catch {
    return undefined
  }
}
