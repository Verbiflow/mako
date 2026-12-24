import { withoutAccounts } from "./lib/account-variables.mjs"
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { ON_DEMAND_CATALOG_ENV, ON_DEMAND_CATALOG_NODE_ARGS } from "../packages/host/src/threads/daemon-command.ts"
import { connectDaemon, type DaemonClient } from "../packages/sessions/src/daemon.ts"
import type { JsonObject } from "../packages/sessions/src/json-value.ts"
import { RecordsStandIn } from "./lib/records-stand-in.ts"
import { removeScratch } from "./lib/scratch-processes.mjs"

/**
 * What the sync daemon costs while nothing asks much of it and while Fins work: `npm run bench:syncd-steady`.
 *
 * The real daemon (this checkout's build, or `--daemon <daemon-main.js>` for another's) runs in a scratch home. With
 * `--home-from <home>` that home holds copy-on-write clones of a real home's harness stores and of Mako's record
 * store, catalogs and views (APFS `cp -c`, `cp --reflink` on Linux): the daemon starts caught up, as one that has run
 * for a day is, and nothing it does reaches the original. Without it, `--sessions` small Claude Code sessions are
 * written. Once its first backfill pass has ended the daemon is measured while idle (`--idle-seconds`: only a host's
 * status reads), then while `--busy` of the newest sessions are appended to as working agents append (a few KB every
 * `--every-ms` each) and a window follows two of them (`--busy-seconds`). The host's scope names the busy sessions at
 * work; with `--account` both links go to a records stand-in in this process, so their reading copies and originals
 * are pushed, as a signed-in host's are.
 *
 * Read for each phase from the system's own count of the daemon's process: CPU, bytes read and written, wakeups and
 * open descriptors (macOS `proc_pid_rusage`, Linux `/proc`). `--cpu-prof <dir>` keeps its CPU profile.
 *
 * Without `--home-from`, `--busy-mib` makes each busy session that large before the daemon starts, as a Fin's
 * transcript is after an hour's work.
 *
 *   npm run bench:syncd-steady [-- --home-from ~] [--busy 10] [--busy-mib 20] [--every-ms 500] [--idle-seconds 60] [--busy-seconds 60] [--account] [--daemon <daemon-main.js>] [--cpu-prof <dir>] [--out <file>] [--keep]
 */
const { values } = parseArgs({
  options: {
    daemon: { type: "string" },
    "home-from": { type: "string" },
    sessions: { type: "string", default: "400" },
    busy: { type: "string", default: "10" },
    "busy-mib": { type: "string", default: "0" },
    "every-ms": { type: "string", default: "500" },
    "idle-seconds": { type: "string", default: "60" },
    "busy-seconds": { type: "string", default: "60" },
    account: { type: "boolean", default: false },
    "cpu-prof": { type: "string" },
    out: { type: "string" },
    keep: { type: "boolean", default: false },
  },
})
const daemonScript = resolve(values.daemon ?? join(import.meta.dirname, "../packages/sessions/dist/daemon-main.js"))
const say = (line: string) => process.stderr.write(`${line}\n`)
const delay = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** The harness stores a daemon reads, under a home, and the parts of Mako's user root it keeps. */
const HARNESS_STORES = [".claude/projects", ".codex", ".cursor/projects", ".cursor/chats", ".grok", ".devin", ".gemini", ".local/share/opencode"]
const MAKO_STATE = ["records", "views", "catalogs", "syncd-catalog.json", "syncd-backfill-catalog.json"]

/** A copy that shares the original's blocks until either is written: free on APFS and on Linux filesystems with reflinks. */
function clone(from: string, to: string): void {
  mkdirSync(join(to, ".."), { recursive: true })
  if (process.platform === "darwin") execFileSync("cp", ["-c", "-R", from, to])
  else if (process.platform === "linux") execFileSync("cp", ["-R", "--reflink=auto", from, to])
  else throw new Error("--home-from clones with cp: macOS or Linux")
}

const line = (value: JsonObject) => `${JSON.stringify(value)}\n`
/** A Claude Code session's opening lines, as the harness writes them. */
function claudeSession(file: string, id: string, cwd: string): void {
  writeFileSync(file, line({ type: "user", sessionId: id, cwd, timestamp: new Date().toISOString(), message: { role: "user", content: "Look into the failing check and fix it" } }))
}
/** What an agent at work appends: a reply and a tool's call and result, a few KB, under its own API message, as each is. */
function claudeStep(id: string, step: number): string {
  const at = new Date().toISOString()
  const callId = `toolu_${randomUUID().replaceAll("-", "")}`
  return (
    line({ type: "assistant", sessionId: id, timestamp: at, uuid: randomUUID(), message: { id: `msg_${randomUUID().replaceAll("-", "")}`, role: "assistant", model: "claude-bench", content: [{ type: "text", text: `Step ${step}: reading the module and its callers, then the check again. `.repeat(8) }, { type: "tool_use", id: callId, name: "Bash", input: { command: "npm test" } }] } }) +
    line({ type: "user", sessionId: id, timestamp: at, uuid: randomUUID(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: callId, content: "ok 1 - passes\n".repeat(120) }] } })
  )
}

/** The daemon's process as the system counts it. */
type Reading = { cpuMs: number; readBytes: number; writtenBytes: number; wakeups: number; descriptors: number; memoryMb: number }
function sampler(folder: string): (pid: number) => Reading {
  if (process.platform === "darwin") {
    const binary = join(folder, "rusage-sample")
    execFileSync("cc", ["-O2", "-o", binary, join(import.meta.dirname, "rusage-sample.c")])
    const Row = z.array(z.object({ cpuNs: z.number(), diskReadBytes: z.number(), logicalWriteBytes: z.number(), idleWakeups: z.number(), interruptWakeups: z.number(), descriptors: z.number(), physicalFootprintBytes: z.number() }))
    return (pid) => {
      const [row] = Row.parse(JSON.parse(execFileSync(binary, [String(pid)], { encoding: "utf8" })))
      if (!row) throw new Error("no reading")
      return { cpuMs: row.cpuNs / 1e6, readBytes: row.diskReadBytes, writtenBytes: row.logicalWriteBytes, wakeups: row.idleWakeups + row.interruptWakeups, descriptors: row.descriptors, memoryMb: row.physicalFootprintBytes / 1048576 }
    }
  }
  const ticks = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).trim()) || 100
  return (pid) => {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    const io = readFileSync(`/proc/${pid}/io`, "utf8")
    const status = readFileSync(`/proc/${pid}/status`, "utf8")
    const field = (text: string, name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? 0)
    return {
      cpuMs: ((Number(fields[11]) + Number(fields[12])) / ticks) * 1000,
      readBytes: field(io, "read_bytes"),
      writtenBytes: field(io, "write_bytes"),
      wakeups: field(status, "voluntary_ctxt_switches"),
      descriptors: readdirSync(`/proc/${pid}/fd`).length,
      memoryMb: field(status, "VmRSS") / 1024,
    }
  }
}

// Short: a Unix socket's path is at most 104 bytes on macOS, and the daemon's is in this home.
const scratch = mkdtempSync("/tmp/mako-ss-")
const home = join(scratch, "home")
mkdirSync(join(home, ".mako"), { recursive: true })
const read = sampler(scratch)
const stand = new RecordsStandIn(0)
let daemon: ChildProcess | undefined
const clients: DaemonClient[] = []
try {
  const from = values["home-from"] ? resolve(values["home-from"]) : undefined
  if (from) {
    for (const store of HARNESS_STORES) if (existsSync(join(from, store))) clone(join(from, store), join(home, store))
    for (const part of MAKO_STATE) if (existsSync(join(from, ".mako", part))) clone(join(from, ".mako", part), join(home, ".mako", part))
    say(`cloned ${from}'s harness stores and Mako's records`)
  } else {
    const project = join(home, ".claude", "projects", "-work-app")
    mkdirSync(project, { recursive: true })
    for (let at = 0; at < Number(values.sessions); at++) {
      const id = randomUUID()
      const file = join(project, `${id}.jsonl`)
      claudeSession(file, id, "/work/app")
      // The last ones written are the busy ones: they're the newest.
      const large = at >= Number(values.sessions) - Number(values.busy) ? Number(values["busy-mib"]) * 1048576 : 0
      const steps: string[] = []
      for (let step = 0, bytes = 0; step < 20 || bytes < large; step++) {
        const text = claudeStep(id, step)
        steps.push(text)
        bytes += text.length
      }
      appendFileSync(file, steps.join(""))
    }
  }
  // The newest Claude Code sessions are the ones at work.
  const projects = join(home, ".claude", "projects")
  const sessions = readdirSync(projects, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((folder) =>
    readdirSync(join(projects, folder.name)).filter((name) => name.endsWith(".jsonl")).map((name) => join(projects, folder.name, name)))
    .map((path) => ({ path, mtimeMs: statSync(path).mtimeMs })).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, Number(values.busy)).map(({ path }) => ({ path, id: basename(path, ".jsonl") }))

  await stand.start()
  const env: NodeJS.ProcessEnv = { ...withoutAccounts(process.env), ...ON_DEMAND_CATALOG_ENV, HOME: home, USERPROFILE: home }
  for (const name of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_DATA_HOME", "OPENCODE_DB", "MAKO_DATA_ROOT", "CURSOR_CONFIG_DIR", "GEMINI_HOME", "GEMINI_API_KEY", "MAKO_AGY_DATA_DIRECTORY", "NODE_OPTIONS"]) delete env[name]
  const profile = values["cpu-prof"] ? ["--cpu-prof", `--cpu-prof-dir=${resolve(values["cpu-prof"])}`] : []
  daemon = spawn(process.execPath, [...ON_DEMAND_CATALOG_NODE_ARGS, ...profile, daemonScript], { env, stdio: "ignore" })
  const pid = daemon.pid
  if (!pid) throw new Error("the daemon didn't start")
  const socket = join(home, ".mako", "syncd.sock")
  const connect = async () => {
    for (let tries = 0; tries < 300; tries++) {
      await delay(200)
      const client = await connectDaemon(socket).catch(() => undefined)
      if (client) {
        clients.push(client)
        return client
      }
    }
    throw new Error("the sync daemon didn't answer")
  }
  const host = await connect()
  const started = Date.now()
  await host.list().catch(() => [])
  say(`listed in ${Date.now() - started} ms`)
  if (values.account) {
    const links = stand.links()
    await host.syncOriginals(links.originals)
    await host.syncCopies(links.copies)
  }
  await host.scopeSync({ sessions: sessions.map((session) => ({ harness: "claude", nativeId: session.id, path: session.path, thread: `t-${session.id}`, busy: true, tier: "now" as const })), paused: false })
  // The first backfill pass, in a process of its own, ends before anything is measured.
  const backfill = join(home, ".mako", "records", "backfill.json")
  for (let waited = 0; waited < 1_200; waited++) {
    const ended = z.object({ endedAt: z.number().optional() }).loose().safeParse(existsSync(backfill) ? JSON.parse(readFileSync(backfill, "utf8")) : {}).data?.endedAt
    if (ended && ended >= started) break
    await delay(500)
  }
  say(`first backfill pass ended ${Math.round((Date.now() - started) / 1000)} s after the start`)
  // Signed in, the busy sessions' first uploads (their originals and copies, whole) end before anything is measured.
  if (values.account) for (let waited = 0; waited < 1_200; waited++) {
    const status = await host.syncStatus().catch(() => null)
    const held = sessions.every((session) => stand.units("originals", session.id) > 0 && stand.units("copies", session.id) > 0)
    if (held && status && !status.originals?.sending.length && !status.copies?.sending.length) break
    await delay(500)
  }
  say(`measuring from ${Math.round((Date.now() - started) / 1000)} s after the start`)
  // What the host asks all along: the sync status every few seconds.
  let asking = true
  const asked = (async () => {
    while (asking) {
      await host.syncStatus().catch(() => null)
      await delay(3_000)
    }
  })()
  await delay(10_000)

  const phase = async (name: string, seconds: number) => {
    const before = read(pid)
    const pushed = { ...stand.pushes }
    const at = Date.now()
    await delay(seconds * 1000)
    const after = read(pid)
    const span = (Date.now() - at) / 1000
    const result = {
      phase: name,
      seconds: Math.round(span),
      cpuPercent: Math.round(((after.cpuMs - before.cpuMs) / (span * 1000)) * 1000) / 10,
      readMbPerSecond: Math.round(((after.readBytes - before.readBytes) / 1048576 / span) * 100) / 100,
      writtenMbPerSecond: Math.round(((after.writtenBytes - before.writtenBytes) / 1048576 / span) * 100) / 100,
      wakeupsPerSecond: Math.round((after.wakeups - before.wakeups) / span),
      descriptors: [before.descriptors, after.descriptors],
      memoryMb: Math.round(after.memoryMb),
      // Reading copies and originals the account took in the phase: what the CPU above bought.
      copiesPushed: stand.pushes.copies - pushed.copies,
      originalsPushed: stand.pushes.originals - pushed.originals,
    }
    say(JSON.stringify(result))
    return result
  }
  const idle = await phase("idle", Number(values["idle-seconds"]))

  // Fins at work: each busy session grows every `--every-ms`, and a window follows two of them.
  const window = await connect()
  for (const session of sessions.slice(0, 2)) await window.follow(session.path, statSync(session.path).size).catch(() => undefined)
  let writing = true
  let steps = 0
  const writers = sessions.map(async (session, index) => {
    await delay((Number(values["every-ms"]) * index) / sessions.length)
    while (writing) {
      appendFileSync(session.path, claudeStep(session.id, steps++))
      await delay(Number(values["every-ms"]))
    }
  })
  const busy = await phase(`${sessions.length} busy`, Number(values["busy-seconds"]))
  writing = false
  await Promise.all(writers)
  asking = false
  await asked

  const report = { daemon: daemonScript, world: from ? "clones of a real home" : `${values.sessions} small sessions`, busy: sessions.length, everyMs: Number(values["every-ms"]), account: values.account, steps, idle, busyPhase: busy, account_calls: stand.calls }
  const text = JSON.stringify(report, null, 2)
  if (values.out) writeFileSync(values.out, text)
  process.stdout.write(`${text}\n`)
} finally {
  for (const client of clients) client.close()
  const exited = daemon && daemon.exitCode === null ? new Promise((done) => daemon?.once("exit", done)) : undefined
  daemon?.kill("SIGTERM")
  await Promise.race([exited, delay(15_000)])
  stand.server?.close()
  if (!values.keep) await removeScratch(scratch)
  else say(`kept ${scratch}`)
}
