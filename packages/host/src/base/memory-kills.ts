import { readFileSync, writeFileSync } from "node:fs"
import { posix } from "node:path"
import { onLinux } from "./platform.js"

/**
 * When a Linux machine runs out of memory, its kernel ends the process with the highest `oom_score`, which is its
 * share of memory plus its `oom_score_adj` (-1000 to 1000). Mako's host keeps the score its service gave it
 * (`OOMScoreAdjust` in `mako-host.service`, the machine agent's unit on a cloud machine), and every child it starts
 * takes this one: a harness, its tools and builds, a Thread's apps and checks. This makes the kernel prefer ending a child
 * so the host can keep running the other Threads and say what happened in this one.
 * Raising a score needs no privilege, whatever the host's own score is, and a child's own children inherit it.
 */
export const CHILD_OOM_SCORE = 800

// The service manager can provide a bounded cgroup v2 subtree for children. Only accept a directory
// under the control filesystem. Never create a file from an environment setting.
const configured = process.env.MAKO_CHILD_CGROUP
const childGroup = configured?.startsWith("/sys/fs/cgroup/") && posix.normalize(configured) === configured ? configured : undefined

/**
 * Move a Linux child into its memory budget and raise its kill score as soon as spawn returns. Descendants
 * started after this inherit both. A fast fork can beat us, and a short-lived child may already have exited.
 */
export function preferKilledForMemory(pid: number | undefined): void {
  if (!pid || !onLinux()) return
  if (childGroup) {
    try {
      writeFileSync(`${childGroup}/cgroup.procs`, String(pid), { flag: "r+" })
    } catch {
      // The child may already have exited or delegation may be unavailable. Still set its kill score.
    }
  }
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
  const kills = /^oom_kill (\d+)$/m
  return counted(childGroup && `${childGroup}/memory.events`, kills) ?? counted(cgroupEvents(), kills) ?? counted("/proc/vmstat", kills)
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
