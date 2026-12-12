// The worker owns process discovery and accounting. No process table or command line leaves it.
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { readFileSync, readdirSync } from "node:fs"
import { parentPort, Worker, workerData } from "node:worker_threads"

export function macRows(output) {
  return output.trim().split("\n").map(line => {
    const [, pid, ppid, time, rss, command] = /^\s*(\d+)\s+(\d+)\s+([\d.:-]+)\s+(\d+)\s+(.*)$/.exec(line)
    const [seconds, minutes = 0, hours = 0, days = 0] = time.split(/[:-]/).reverse().map(Number)
    return { pid: Number(pid), ppid: Number(ppid), cpu: seconds + 60 * minutes + 3600 * hours + 86400 * days, rss: Number(rss) * 1024, command }
  })
}

function processReader() {
  if (process.platform === "darwin") {
    return () => macRows(execFileSync("ps", ["-Aww", "-o", "pid=,ppid=,time=,rss=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }))
  }
  const config = key => Number(execFileSync("getconf", [key], { encoding: "utf8" }))
  const ticks = config("CLK_TCK"), page = config("PAGESIZE")
  return () => {
    const rows = []
    for (const name of readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue
      try {
        const stat = readFileSync(`/proc/${name}/stat`, "utf8")
        const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
        rows.push({ pid: Number(name), ppid: Number(fields[1]), cpu: (Number(fields[11]) + Number(fields[12])) / ticks, rss: Number(fields[21]) * page,
          command: readFileSync(`/proc/${name}/cmdline`, "utf8").replaceAll("\0", " ") })
      } catch (error) {
        // Unrelated processes may be unreadable, or gone since readdir.
        if (!["ENOENT", "ESRCH", "EACCES"].includes(error.code)) throw error
      }
    }
    return rows
  }
}

function chromiumRole(command) {
  const type = /--type=([\w-]+)/.exec(command)?.[1]
  if (!type) return "browser"
  if (type === "renderer" && command.includes("--extension-process")) return "extension"
  if (type === "utility") return `utility:${/--utility-sub-type=([\w.-]+)/.exec(command)?.[1]?.split(".").at(-1) ?? "?"}`
  return type
}

// Compare argv[0] with the actual helper. A wrapper, tee, or benchmark with the binary in an argument isn't a helper.
export function account({ host, helper, chromium, fixture }) {
  const groups = new Map()
  let samples = 0
  function sample(rows) {
    samples++
    const children = new Map(), sums = new Map()
    for (const row of rows) {
      if (!children.has(row.ppid)) children.set(row.ppid, [])
      children.get(row.ppid).push(row)
    }
    function add(key, row) {
      if (!groups.has(key)) groups.set(key, { cpu: new Map(), peak: 0 })
      const group = groups.get(key)
      const pid = group.cpu.get(row.pid) ?? { first: samples === 1 ? row.cpu : 0 }
      pid.last = row.cpu
      group.cpu.set(row.pid, pid)
      const rss = (sums.get(key) ?? 0) + row.rss
      sums.set(key, rss)
      group.peak = Math.max(group.peak, rss)
    }
    const root = rows.find(row => row.pid === host)
    if (!root) throw new Error("The host process is missing from the sample")
    add("host", root)
    function visit(parent, branch) {
      for (const row of children.get(parent) ?? []) {
        const group = row.pid === chromium ? "chromium" : row.pid === fixture ? "fixture" : branch
        if (group) add(group, row)
        if (group === "chromium") add(`chromium.${chromiumRole(row.command)}`, row)
        if (!group && helper && row.command.startsWith(helper + " ")) add("helper", row)
        visit(row.pid, group)
      }
    }
    visit(host)
  }
  function report(seconds) {
    const result = {}
    for (const [key, group] of groups) {
      const cpu = Array.from(group.cpu.values()).reduce((sum, { first, last }) => sum + last - first, 0)
      result[key] = { processes: group.cpu.size, cores: Math.round(cpu / seconds * 100) / 100, peakRssMb: Math.round(group.peak / 1e6) }
    }
    return { samples, seconds: Math.round(seconds * 100) / 100, groups: result }
  }
  return { sample, report }
}

if (workerData?.mediaSampler) {
  const reader = processReader()
  const meter = account(workerData)
  const start = performance.now()
  const sample = () => meter.sample(reader())
  sample()
  const timer = setInterval(sample, workerData.everyMs)
  parentPort.once("message", () => {
    clearInterval(timer)
    sample()
    parentPort.postMessage(meter.report((performance.now() - start) / 1000))
  })
  parentPort.postMessage("ready")
}

export async function sampleProcesses({ chromium, fixture, helper, everyMs = 500 }) {
  const worker = new Worker(new URL(import.meta.url), { workerData: { mediaSampler: true, host: process.pid, helper, chromium, fixture, everyMs } })
  await once(worker, "message")
  const report = once(worker, "message")
  report.catch(() => {}) // A mid-run sample failure is reported by stop.
  worker.unref()
  return { async stop() {
    worker.ref()
    worker.postMessage("stop")
    const [result] = await report
    return result
  } }
}
