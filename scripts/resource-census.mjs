#!/usr/bin/env node
import { execFile, execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs, promisify } from "node:util"

/**
 * What every process Mako starts or causes costs this machine, ranked: `node scripts/resource-census.mjs`.
 *
 * Mako's own processes are found by what they run (the desk's Electron processes, the host, the sync daemon and its
 * backfill passes, the browser bridge, the helpers), and every process under them is counted with them: harness
 * agents, their MCP servers and tools, the builds and tests Fins run. Each is given a role from its command line, and
 * over `--seconds` (sampled every `--every`) each role's CPU, own memory, wakeups, disk writes, open files and file
 * watches are summed and ranked. It only reads what the system says of processes; nothing is attached or paused, so
 * it's safe to run against a machine someone is using.
 *
 * Per platform: macOS reads `proc_pid_rusage` and `proc_pidinfo` through a small sampler compiled once with `cc`
 * (`rusage-sample.c`): CPU, physical footprint (Activity Monitor's memory), idle wakeups, logical disk writes and
 * descriptors. Linux reads `/proc`: CPU, PSS, voluntary context switches (wakeups), `write_bytes`, descriptors and
 * inotify watches. Windows asks CIM once a sample: CPU, private bytes, handles and bytes written. Beside Mako's roles,
 * the system's file-event daemon (`fseventsd` on macOS) is listed for the load watches put on it.
 *
 *   node scripts/resource-census.mjs [--seconds 60] [--every 5] [--pid <root>]... [--match <regex>] [--json <file>] [--top 15]
 *
 * `--pid` counts only those processes and what is under them (a throwaway host in a bench); otherwise every process
 * of this user that is Mako's. Paths in the output have the home folder as `~`.
 */
const { values } = parseArgs({
  options: {
    seconds: { type: "string", default: "60" },
    every: { type: "string", default: "5" },
    pid: { type: "string", multiple: true },
    match: { type: "string" },
    json: { type: "string" },
    top: { type: "string", default: "15" },
  },
})
const seconds = Number(values.seconds)
const every = Number(values.every)
const home = homedir()
const run = promisify(execFile)
const delay = (ms) => new Promise((done) => setTimeout(done, ms))

/** What runs Mako's own code, by command line. Each match is a root: it and everything under it are counted. */
const MAKO_ROOTS = [
  /[/\\]Mako(\.app[/\\]Contents[/\\]MacOS[/\\]Mako|\.exe)("|\s|$)/,
  /[/\\]mako(\.AppImage)?("|\s|$)/,
  /^mako-(syncd|browser-host|simulator-hub|cursor-sdk|terminal-daemon)\b/,
  /daemon-main\.js/,
  /@mako[/\\]|[/\\]packages[/\\](host|sessions|control-runtime)[/\\]dist[/\\]/,
  /[/\\]mako-(sleep-watch|file-events|windows|video|device-key)(\.exe)?("|\s|$)/,
  // A desk run from a checkout: its Electron, and the host it starts.
  /mako[^"]*[/\\]node_modules[/\\]electron[/\\]dist[/\\]/i,
  /[/\\]dist-electron[/\\]/,
]
if (values.match) MAKO_ROOTS.push(new RegExp(values.match))

/** Harness agents by the executable they run. */
const AGENTS = [
  ["claude", /claude-agent-sdk|[/\\]claude(\.exe)?("|\s|$)|^claude\b/],
  ["codex", /[/\\]codex(-[a-z0-9-]+)?(\.exe)?("|\s|$)|@openai[/\\]codex/],
  ["cursor", /cursor-agent|cursor-sdk|@cursor[/\\]/],
  ["grok", /[/\\]grok(\.exe)?("|\s|$)/],
  ["devin", /[/\\]devin(\.exe)?("|\s|$)/],
  ["opencode", /[/\\]opencode(\.exe)?("|\s|$)/],
  ["antigravity", /[/\\](agy|antigravity)(\.exe)?("|\s|$)/],
  ["gemini", /[/\\]gemini(\.exe)?("|\s|$)/],
]

/** Processes running Mako's own code: its app bundle, its daemons by title, its packages. */
const OWN_CODE = /Mako Helper|Mako\.app|app\.asar|^mako-|[/\\]mako(\.exe)?("|\s|$)|resources[/\\]app/i
const WORK = "Threads' commands, apps and builds"

/** The role a Mako process has, from its command line and what it sits under. */
function roleOf(row, parent) {
  const command = row.command
  if (parent?.role === WORK || parent?.role.startsWith("agent")) {
    for (const [name, pattern] of AGENTS) if (pattern.test(command)) return `agent: ${name}`
    return /\bmcp\b|mcp-server|-mcp\b/i.test(command) ? "MCP and tool servers" : WORK
  }
  if (command.startsWith("mako-syncd") || /daemon-main\.js/.test(command)) return parent?.role.startsWith("sync daemon") || /--backfill/.test(command) ? "sync daemon: backfill pass" : "sync daemon"
  if (/--type=gpu-process|\(GPU\)/.test(command)) return "desk: GPU"
  if (/--type=renderer|\(Renderer\)/.test(command)) return "desk: renderer"
  if (/--type=utility|\(Plugin\)/.test(command)) return "desk: utility"
  if (/crashpad/.test(command)) return "desk: crash reporter"
  if (/git-helper-main/.test(command)) return "host: git helper"
  if (/watcher-child-main/.test(command)) return "host: watcher child"
  if (/desktop-session-worker|control-runtime/.test(command)) return "host: computer control"
  if (/mako-file-events/.test(command)) return "host: file events helper"
  if (/mako-sleep-watch/.test(command)) return "host: sleep watch"
  if (/mako-windows(\.exe)?"? machine/.test(command)) return "host: machine reader"
  if (/mako-video|video-helper/.test(command)) return "host: video helper"
  if (/^mako-browser-host|browser-native-host-entry/.test(command)) return "browser bridge"
  if (/^mako-terminal-daemon|terminals[/\\]daemon\.js/.test(command)) return "host: terminal daemon (removed)"
  if (/mako-host|host[/\\]dist[/\\](main|electron-host|host-main)|dist-electron[/\\]entry\.js|app\.asar"?\s*$|--heap-growing-percent/.test(command)) return "host"
  if (/electron(\.exe)?"?\s+\.\s*$/.test(command)) return "desk: main"
  if (/[/\\]Mako(\.app[/\\]Contents[/\\]MacOS[/\\]Mako|\.exe)("|\s|$)|[/\\]mako(\.AppImage)?("|\s|$)/.test(command) && !/Helper/.test(command)) return "desk: main"
  for (const [name, pattern] of AGENTS) if (pattern.test(command)) return `agent: ${name}`
  if (/\bmcp\b|mcp-server|-mcp\b|[/\\]mcp[/\\]/i.test(command)) return "MCP and tool servers"
  if (parent?.role === "MCP and tool servers") return "MCP and tool servers"
  if (parent?.role.startsWith("desk")) return "desk: other"
  // What isn't Mako's own code is work done for a Thread: an agent's commands, a Thread's app, a Fin's build or bench.
  if (parent?.role.startsWith("agent") || parent?.role === WORK || !OWN_CODE.test(command)) return WORK
  return "host: other children"
}

/* ------------------------------------------------------------------ the process table */

function windowsPowerShell() {
  return join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
}

/** Every process, with what the platform says of its usage when it says it in the same listing. */
async function table() {
  if (process.platform === "win32") {
    const { stdout } = await run(windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command",
      "Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; command = if ($_.CommandLine) { $_.CommandLine } else { $_.Name }; cpu = ([double]$_.UserModeTime + [double]$_.KernelModeTime) / 10000; memory = [double]$_.PrivatePageCount; written = [double]$_.WriteTransferCount; files = $_.HandleCount } } | ConvertTo-Json -Compress",
    ], { maxBuffer: 128 * 1024 * 1024, windowsHide: true })
    const rows = JSON.parse(stdout || "[]")
    return (Array.isArray(rows) ? rows : [rows]).map((row) => ({ ...row, wakeups: undefined, watches: undefined }))
  }
  const { stdout } = await run("ps", ["-Ao", "pid=,ppid=,args="], { maxBuffer: 128 * 1024 * 1024 })
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), command: match[3].trim() }] : []
  })
}

/** On macOS, the sampler compiled from `rusage-sample.c`; undefined without a compiler. */
function macSampler() {
  const source = resolve(dirname(fileURLToPath(import.meta.url)), "rusage-sample.c")
  const binary = join(tmpdir(), "mako-resource-census", "rusage-sample")
  try {
    if (!existsSync(binary)) {
      mkdirSync(dirname(binary), { recursive: true })
      execFileSync("cc", ["-O2", "-o", binary, source], { stdio: "ignore" })
    }
    return binary
  } catch {
    return undefined
  }
}
const sampler = process.platform === "darwin" ? macSampler() : undefined

/** CPU and wall clock ticks on Linux. */
const LINUX_TICKS = process.platform === "linux" ? Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).trim()) || 100 : 100

function readLinux(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    const cpu = ((Number(fields[11]) + Number(fields[12])) / LINUX_TICKS) * 1000
    const status = readFileSync(`/proc/${pid}/status`, "utf8")
    const switches = Number(/^voluntary_ctxt_switches:\s+(\d+)/m.exec(status)?.[1] ?? 0)
    const rollup = (() => { try { return readFileSync(`/proc/${pid}/smaps_rollup`, "utf8") } catch { return "" } })()
    const memory = Number(/^Pss:\s+(\d+) kB/m.exec(rollup)?.[1] ?? /^VmRSS:\s+(\d+) kB/m.exec(status)?.[1] ?? 0) * 1024
    const written = (() => { try { return Number(/^write_bytes: (\d+)$/m.exec(readFileSync(`/proc/${pid}/io`, "utf8"))?.[1] ?? 0) } catch { return undefined } })()
    let files = 0
    let watches = 0
    try {
      for (const fd of readdirSync(`/proc/${pid}/fd`)) {
        files += 1
        try {
          if (readlinkSync(`/proc/${pid}/fd/${fd}`) !== "anon_inode:inotify") continue
          watches += readFileSync(`/proc/${pid}/fdinfo/${fd}`, "utf8").split("\n").filter((line) => line.startsWith("inotify wd:")).length
        } catch {
          // Closed meanwhile.
        }
      }
    } catch {
      // Another user's: descriptors aren't ours to read.
    }
    return { cpu, memory, wakeups: switches, written, files, watches }
  } catch {
    return undefined
  }
}

/** Usage of `pids`, by pid, read now. */
async function usage(pids, rows) {
  const found = new Map()
  if (process.platform === "win32") {
    for (const row of rows) if (pids.includes(row.pid)) found.set(row.pid, row)
    return found
  }
  if (process.platform === "linux") {
    for (const pid of pids) {
      const read = readLinux(pid)
      if (read) found.set(pid, read)
    }
    return found
  }
  const unread = []
  if (sampler) {
    for (let at = 0; at < pids.length; at += 120) {
      const batch = pids.slice(at, at + 120)
      const { stdout } = await run(sampler, batch.map(String)).catch(() => ({ stdout: "[]" }))
      for (const row of JSON.parse(stdout)) {
        if (row.error !== undefined) { unread.push(row.pid); continue }
        found.set(row.pid, { cpu: row.cpuNs / 1e6, memory: row.physicalFootprintBytes, wakeups: row.idleWakeups + row.interruptWakeups, written: row.logicalWriteBytes, files: row.descriptors })
      }
    }
  } else unread.push(...pids)
  if (unread.length) {
    // Another user's process (the system's file-event daemon): `ps` still says its CPU and resident size.
    const { stdout } = await run("ps", ["-o", "pid=,time=,rss=", "-p", unread.join(",")]).catch(() => ({ stdout: "" }))
    for (const line of stdout.split("\n")) {
      const match = /^\s*(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):([\d.]+)\s+(\d+)/.exec(line)
      if (!match) continue
      const [, pid, days, hours, minutes, secs, rss] = match
      found.set(Number(pid), { cpu: (((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) * 60 + Number(secs)) * 1000, memory: Number(rss) * 1024 })
    }
  }
  return found
}

/* ------------------------------------------------------------------ who is Mako's */

/**
 * Rows of a Mako that isn't the person's own (a Fin's dev desk in a worktree, a bench's throwaway host in a scratch
 * folder) are listed apart. The person's may be an installed app or a checkout of their own, as on a development PC.
 */
const DEV = "dev · "
const DEV_PATH = /[/\\]\.mako[/\\](worktrees|thread-data)[/\\]|[/\\]scratch[/\\]|-scratch[/\\]|^\/tmp\/|^\/private\/(tmp|var)\/|[/\\]Temp[/\\]/i
const executables = new Map()
/** The file a process runs: a daemon's title (`mako-syncd`) hides it from its command line. */
function executableOf(row) {
  if (!row.command.startsWith("mako-")) return row.command
  if (executables.has(row.pid)) return executables.get(row.pid)
  let path = row.command
  try {
    if (process.platform === "linux") path = readlinkSync(`/proc/${row.pid}/exe`)
    else if (process.platform === "darwin") path = execFileSync("lsof", ["-a", "-p", String(row.pid), "-d", "txt", "-Fn"], { encoding: "utf8" }).split("\n").find((line) => line.startsWith("n/"))?.slice(1) ?? path
  } catch {
    // Gone, or not ours to read.
  }
  executables.set(row.pid, path)
  return path
}
const personal = (row) => !DEV_PATH.test(`${executableOf(row)} ${row.command}`)

/** Mako's processes (with their roles) and the system's file-event daemon, from a process table. */
function makoProcesses(rows) {
  const children = new Map()
  for (const row of rows) {
    if (row.pid === process.pid || row.ppid === process.pid) continue
    const list = children.get(row.ppid) ?? []
    list.push(row)
    children.set(row.ppid, list)
  }
  const given = values.pid?.map(Number)
  const roots = rows.filter((row) => (given ? given.includes(row.pid) : MAKO_ROOTS.some((pattern) => pattern.test(row.command))))
  const found = new Map()
  const visit = (row, parent, dev) => {
    if (found.has(row.pid) || row.pid === process.pid) return
    const role = roleOf(row, parent && { ...parent, role: parent.role.replace(DEV, "") })
    const one = { ...row, role: dev ? `${DEV}${role}` : role }
    found.set(row.pid, one)
    for (const child of children.get(row.pid) ?? []) visit(child, one, dev)
  }
  const rootPids = new Set(roots.map((row) => row.pid))
  // A root under another root is visited from its parent, so it takes the role its place gives it.
  for (const root of roots) if (!rootPids.has(root.ppid)) visit(root, undefined, !personal(root))
  for (const root of roots) visit(root, undefined, !personal(root))
  const system = process.platform === "darwin" ? rows.filter((row) => row.command.endsWith("/fseventsd")).map((row) => ({ ...row, role: "system: fseventsd (file events)" })) : []
  return [...found.values(), ...system]
}

/* ------------------------------------------------------------------ the census */

const redact = (text) => text.split(home).join("~")
const started = Date.now()
const firstRows = await table()
const tracked = new Map(makoProcesses(firstRows).map((row) => [row.pid, row]))
let before = await usage([...tracked.keys()], firstRows)
const firstSeen = new Map([...before].map(([pid, read]) => [pid, read]))
/** Each process's totals over the window: what it used, its largest memory and descriptor counts. */
const totals = new Map()
const series = []
for (let elapsed = 0; elapsed < seconds; elapsed += every) {
  await delay(every * 1000)
  const rows = await table()
  for (const row of makoProcesses(rows)) if (!tracked.has(row.pid)) tracked.set(row.pid, row)
  const live = new Set(rows.map((row) => row.pid))
  const pids = [...tracked.keys()].filter((pid) => live.has(pid))
  const now = await usage(pids, rows)
  const byRole = {}
  for (const [pid, read] of now) {
    const row = tracked.get(pid)
    const was = before.get(pid) ?? (firstSeen.has(pid) ? undefined : { cpu: 0, wakeups: 0, written: 0 })
    if (!firstSeen.has(pid)) firstSeen.set(pid, { cpu: 0, wakeups: 0, written: 0 })
    const total = totals.get(pid) ?? { cpuMs: 0, wakeups: 0, written: 0, memory: 0, files: 0, watches: 0, samples: 0 }
    const cpuMs = was ? Math.max(0, read.cpu - was.cpu) : 0
    total.cpuMs += cpuMs
    total.wakeups += was && read.wakeups !== undefined && was.wakeups !== undefined ? Math.max(0, read.wakeups - was.wakeups) : 0
    total.written += was && read.written !== undefined && was.written !== undefined ? Math.max(0, read.written - was.written) : 0
    total.memory = Math.max(total.memory, read.memory ?? 0)
    total.files = Math.max(total.files, read.files ?? 0)
    total.watches = Math.max(total.watches, read.watches ?? 0)
    total.samples += 1
    totals.set(pid, total)
    byRole[row.role] = (byRole[row.role] ?? 0) + cpuMs
  }
  series.push({ at: Math.round((Date.now() - started) / 1000), cpuPercentByRole: Object.fromEntries(Object.entries(byRole).map(([role, ms]) => [role, Math.round((ms / (every * 10)) * 10) / 10])) })
  before = now
}
const windowSeconds = (Date.now() - started) / 1000

const roles = new Map()
for (const [pid, total] of totals) {
  const row = tracked.get(pid)
  const role = roles.get(row.role) ?? { role: row.role, processes: 0, cpuPercent: 0, memoryMb: 0, wakeupsPerSecond: 0, writtenMbPerMinute: 0, files: 0, watches: 0, peakCpuPercent: 0 }
  role.processes += 1
  role.cpuPercent += total.cpuMs / (windowSeconds * 10)
  role.memoryMb += total.memory / 1048576
  role.wakeupsPerSecond += total.wakeups / windowSeconds
  role.writtenMbPerMinute += total.written / 1048576 / (windowSeconds / 60)
  role.files += total.files
  role.watches += total.watches
  roles.set(row.role, role)
}
for (const point of series) for (const [role, percent] of Object.entries(point.cpuPercentByRole)) {
  const one = roles.get(role)
  if (one) one.peakCpuPercent = Math.max(one.peakCpuPercent, percent)
}
const round = (value, places = 1) => Math.round(value * 10 ** places) / 10 ** places
/** Ranked by cost: memory first, then CPU, then disk writes, as the person ranks them. */
const ranked = [...roles.values()].map((role) => ({ ...role, cpuPercent: round(role.cpuPercent), peakCpuPercent: round(role.peakCpuPercent), memoryMb: Math.round(role.memoryMb), wakeupsPerSecond: Math.round(role.wakeupsPerSecond), writtenMbPerMinute: round(role.writtenMbPerMinute, 2) }))
  .sort((a, b) => b.memoryMb - a.memoryMb || b.cpuPercent - a.cpuPercent)
const processes = [...totals].map(([pid, total]) => {
  const row = tracked.get(pid)
  return { pid, role: row.role, command: redact(row.command).slice(0, 160), cpuPercent: round(total.cpuMs / (windowSeconds * 10)), memoryMb: Math.round(total.memory / 1048576), wakeupsPerSecond: Math.round(total.wakeups / windowSeconds), writtenMbPerMinute: round(total.written / 1048576 / (windowSeconds / 60), 2), files: total.files, watches: total.watches }
}).sort((a, b) => b.cpuPercent - a.cpuPercent || b.memoryMb - a.memoryMb)

const report = {
  platform: process.platform,
  measuredSeconds: Math.round(windowSeconds),
  sampleEverySeconds: every,
  memoryIs: { darwin: "physical footprint", linux: "PSS", win32: "private bytes" }[process.platform] ?? "resident",
  wakeupsAre: { darwin: "idle and interrupt wakeups", linux: "voluntary context switches" }[process.platform] ?? "not read",
  totals: {
    processes: totals.size,
    cpuPercent: round(ranked.filter((role) => !role.role.startsWith("system")).reduce((sum, role) => sum + role.cpuPercent, 0)),
    memoryMb: ranked.filter((role) => !role.role.startsWith("system")).reduce((sum, role) => sum + role.memoryMb, 0),
  },
  roles: ranked,
  processes: processes.slice(0, Number(values.top) * 4),
  series,
}
if (values.json) writeFileSync(values.json, `${JSON.stringify(report, null, 2)}\n`)

const pad = (text, width) => String(text).padEnd(width)
const lpad = (text, width) => String(text).padStart(width)
const lines = [
  `${process.platform}: ${report.totals.processes} processes over ${report.measuredSeconds} s, ${report.totals.memoryMb} MB (${report.memoryIs}), ${report.totals.cpuPercent}% of a core`,
  `${pad("role", 34)}${lpad("procs", 6)}${lpad("MB", 8)}${lpad("CPU%", 7)}${lpad("peak%", 7)}${lpad("wake/s", 8)}${lpad("MB/min", 8)}${lpad("files", 7)}${lpad("watch", 7)}`,
  ...ranked.map((role) => `${pad(role.role, 34)}${lpad(role.processes, 6)}${lpad(role.memoryMb, 8)}${lpad(role.cpuPercent, 7)}${lpad(role.peakCpuPercent, 7)}${lpad(role.wakeupsPerSecond, 8)}${lpad(role.writtenMbPerMinute, 8)}${lpad(role.files, 7)}${lpad(role.watches, 7)}`),
  "",
  `busiest processes:`,
  ...processes.slice(0, Number(values.top)).map((one) => `${lpad(one.pid, 7)} ${pad(one.role, 28)}${lpad(one.memoryMb, 6)} MB${lpad(one.cpuPercent, 6)}%${lpad(one.wakeupsPerSecond, 6)} wake/s${lpad(one.files, 6)} files  ${one.command.slice(0, 90)}`),
]
process.stdout.write(`${lines.join("\n")}\n`)
