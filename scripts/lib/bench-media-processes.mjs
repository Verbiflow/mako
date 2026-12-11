// CPU time and resident memory by process group, for the media benchmarks (scripts/bench-control-media.mjs). macOS reads
// `ps`; Linux reads /proc. A group is a set of root pids and their descendants, or a name test, so a Chromium's
// renderers and GPU process count with it. CPU is in cores (CPU seconds per wall second); RSS sums can count shared
// pages twice.
import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { basename } from "node:path"

/** Every process: pid, parent, CPU seconds so far, resident bytes, short name. */
export function processTable() {
  if (process.platform === "linux") {
    const rows = []
    for (const name of readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue
      try {
        const stat = readFileSync(`/proc/${name}/stat`, "utf8")
        const comm = stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")"))
        const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
        rows.push({ pid: Number(name), ppid: Number(fields[1]), cpu: (Number(fields[11]) + Number(fields[12])) / 100, rss: Number(fields[21]) * 4096, name: comm,
          command: readFileSync(`/proc/${name}/cmdline`, "utf8").replaceAll("\0", " ") })
      } catch {}
    }
    return rows
  }
  const out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,time=,rss=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  return out.trim().split("\n").map((line) => {
    const [pid, ppid, time, rss, ...rest] = line.trim().split(/\s+/)
    const parts = time.split(/[:-]/).map(Number)
    const cpu = parts.reduce((total, part) => total * 60 + part, 0)
    const command = rest.join(" ")
    return { pid: Number(pid), ppid: Number(ppid), cpu, rss: Number(rss) * 1024, name: basename(command.split(" --")[0]), command }
  })
}

/** The pids under each root (roots included). */
function descendants(table, roots) {
  const children = new Map()
  for (const row of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row.pid])
  const found = new Set()
  const stack = [...roots]
  while (stack.length) {
    const pid = stack.pop()
    if (found.has(pid)) continue
    found.add(pid)
    stack.push(...(children.get(pid) ?? []))
  }
  return found
}

/** A Chromium child's role from its command line. */
export function chromiumRole(command) {
  const type = /--type=([\w-]+)/.exec(command)?.[1]
  if (!type) return "browser"
  if (type === "renderer" && command.includes("--extension-process")) return "extension"
  if (type === "utility") return `utility:${/--utility-sub-type=([\w.-]+)/.exec(command)?.[1]?.split(".").at(-1) ?? "?"}`
  return type
}

/**
 * Samples groups every `everyMs` until stopped. `groups`: name → () => { roots?: number[], match?: (row) => boolean,
 * filter?: (row) => boolean, split?: (row) => string } evaluated at each sample, since processes come and go. Returns per group (and per split key)
 * CPU cores over the window and peak RSS.
 */
export function sampleProcesses(groups, everyMs = 500) {
  const first = new Map(), last = new Map(), peak = {}
  const seen = (key, row) => {
    if (!first.has(`${key}|${row.pid}`)) first.set(`${key}|${row.pid}`, row.cpu)
    last.set(`${key}|${row.pid}`, row.cpu)
  }
  const sample = () => {
    const table = processTable()
    for (const [name, pick] of Object.entries(groups)) {
      const { roots = [], match, filter = () => true, split } = pick()
      const under = roots.length ? descendants(table, roots) : new Set()
      const rows = table.filter((row) => (under.has(row.pid) || match?.(row)) && filter(row))
      const sums = {}
      for (const row of rows) {
        seen(name, row)
        sums[name] = (sums[name] ?? 0) + row.rss
        if (split) {
          const key = `${name}.${split(row)}`
          seen(key, row)
          sums[key] = (sums[key] ?? 0) + row.rss
        }
      }
      for (const [key, rss] of Object.entries(sums)) peak[key] = Math.max(peak[key] ?? 0, rss)
    }
  }
  const started = performance.now()
  sample()
  const timer = setInterval(sample, everyMs)
  return {
    stop() {
      sample()
      clearInterval(timer)
      const seconds = (performance.now() - started) / 1000
      const cpu = {}
      // A process born mid-window counts from its first sample, at most `everyMs` late.
      for (const [id, end] of last) {
        const key = id.slice(0, id.lastIndexOf("|"))
        cpu[key] = (cpu[key] ?? 0) + end - first.get(id)
      }
      const result = {}
      for (const key of new Set([...Object.keys(cpu), ...Object.keys(peak)]))
        result[key] = { cores: Math.round(((cpu[key] ?? 0) / seconds) * 100) / 100, peakRssMb: Math.round((peak[key] ?? 0) / 1e6) }
      return { seconds: Math.round(seconds * 10) / 10, groups: result }
    },
  }
}
