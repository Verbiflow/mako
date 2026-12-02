import { spawn, type ChildProcess } from "node:child_process"
import { cpSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { parseArgs } from "node:util"
import { z } from "zod"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { namedWork } from "@mako/host/base/event-loop"
import { followHostLog } from "@mako/host/base/host-log"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { ON_DEMAND_CATALOG_ENV, ON_DEMAND_CATALOG_NODE_ARGS } from "../packages/host/src/threads/daemon-command.ts"
import { connectDaemon, type DaemonClient } from "../packages/sessions/src/daemon.ts"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

/**
 * How long opening a Thread takes on real-size histories: `npm run bench:thread-open -- --home <home> --conversations <dir>`.
 *
 * `--home` is a scratch home holding copies of the harnesses' stores and a `.mako` (records, views); `--conversations`
 * a folder of copies of conversation journals whose `baseSource` names sessions in that home (each journal names its
 * history by its session, as a journal whose copy was let go does). The real sync daemon (this checkout's build) runs
 * on the home as the host starts it, and a host's conversations in this process read through it as the host does.
 *
 * `--mode open` (the default) opens each Thread alone, one after another, as a person does at rest: the time to the
 * window's first answer (its newest page) and to the whole history read and merged. `--mode startup` plays a host
 * starting: every conversation read in for its own work at once (as resuming Fins and a restart's turns do) while a
 * window opens each, and says when each window was answered and when every history was whole. Each run starts from
 * fresh copies of the journals. `--cpu-prof <dir>` writes the daemon's and this process's CPU profiles there.
 */
const { values } = parseArgs({
  options: {
    home: { type: "string" },
    conversations: { type: "string" },
    background: { type: "string" },
    mode: { type: "string", default: "open" },
    daemon: { type: "string" },
    "cpu-prof": { type: "string" },
    keep: { type: "boolean", default: false },
  },
})
if (!values.home || !values.conversations) throw new Error("--home and --conversations are required")
const home = resolve(values.home)
const daemonScript = resolve(values.daemon ?? join(import.meta.dirname, "../packages/sessions/dist/daemon-main.js"))
const root = mkdtempSync(join(tmpdir(), "mako-bench-thread-open-"))
const conversations = join(root, "conversations")
cpSync(resolve(values.conversations), conversations, { recursive: true })
const journals = (dir: string) => readdirSync(dir).filter((name) => name.endsWith(".sqlite")).map((name) => name.slice(0, -".sqlite".length))
const ids = journals(conversations)
// Conversations read in for their own work alone (`--background`): no window opens them.
const background = values.background ? journals(resolve(values.background)) : []
if (values.background) cpSync(resolve(values.background), conversations, { recursive: true })
const say = (line: string) => process.stderr.write(`${line}\n`)
/** What the host's log says of a history read (`LiveSources.readBaseNow`). */
const HistoryReadSchema = z.object({ conversation: z.string(), ms: z.number(), entries: z.number().optional() })

const driver: ProviderLiveDriver = {
  ...noCapabilities,
  approvalEvidence: { kind: "submission-only", reason: "bench" },
  launchEnvironment: { kind: "unavailable", reason: "bench" },
  nativeIdentity: { kind: "unavailable", reason: "bench" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  planning: { via: "setting", option: "plan", proposal: "bench", feedback: { kind: "next-message", reason: "bench" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "bench" },
  turnRecovery: { kind: "manual", reason: "bench" },
  resume: fixtureResume(),
  provider: "bench",
  available: () => false,
  start: async () => { throw new Error("the bench starts no harness") },
  prompt: async () => {},
  permission: async () => {},
  cancel: async () => {},
  close: () => {},
  setMode: async () => {},
}

let daemon: ChildProcess | undefined
let client: DaemonClient | undefined
let live: LiveConversations | undefined
try {
  const profile = values["cpu-prof"] ? ["--cpu-prof", "--cpu-prof-dir", resolve(values["cpu-prof"])] : []
  const child = spawn(process.execPath, [...ON_DEMAND_CATALOG_NODE_ARGS, ...profile, daemonScript], { env: { ...process.env, ...ON_DEMAND_CATALOG_ENV, HOME: home }, stdio: ["ignore", "ignore", openSync(join(root, "daemon.err"), "w")] })
  daemon = child
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { child.kill("SIGTERM"); process.exit(1) })
  const started = performance.now()
  await new Promise((done) => setTimeout(done, 200))
  if (daemon.exitCode !== null) throw new Error("another sync daemon serves this home: stop it first")
  for (let tries = 0; !client && tries < 600; tries++) {
    client = await connectDaemon(join(home, ".mako", "syncd.sock")).catch(() => undefined)
    if (!client) await new Promise((done) => setTimeout(done, 50))
  }
  if (!client) throw new Error("the daemon never answered")
  const reader = client
  say(`daemon answering after ${Math.round(performance.now() - started)} ms`)
  const work = namedWork()
  // What the host itself says of each history read, as its log says it on the person's Mac.
  const reads = new Map<string, { ms: number; entries: number }>()
  let readLines = 0
  followHostLog((line) => {
    if (line.scope !== "live") return
    if (line.message !== "history read from its session" && !line.message.includes("history could not be read") && !line.message.includes("stays as an earlier build")) return
    const read = HistoryReadSchema.safeParse(line.fields)
    if (!read.success) return
    readLines += 1
    reads.set(read.data.conversation, { ms: read.data.ms, entries: read.data.entries ?? 0 })
  })
  let pages = 0
  const opened = new Set<string>()
  live = new LiveConversations({
    appPath: root, root: conversations, driver: () => driver, emit: () => {},
    historyShown: (id) => opened.has(id),
    history: (path, before) => { pages += 1; return reader.page(path, before) },
    staleHistory: (path, before) => { pages += 1; return reader.page(path, before, undefined, { stale: true }) },
    historyAsOf: (path, asOf, before) => { pages += 1; return reader.page(path, before, undefined, { asOf }) },
    holdHistory: async () => true,
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
    work,
  })
  const conversationsLive = live
  const whole = (id: string) => {
    if (reads.has(id)) return true
    const snapshot = conversationsLive.held(id)
    return Boolean(snapshot && (!snapshot.baseSource || (snapshot.base && !snapshot.base.hasEarlier) || snapshot.historyFailure))
  }
  const until = async (done: () => boolean, ms = 600_000) => {
    const end = Date.now() + ms
    while (!done()) {
      if (Date.now() > end) return false
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
    return true
  }
  const rows: { id: string; harness: string; entries: number; firstMs: number; wholeMs: number }[] = []
  const open = async (id: string, from: number) => {
    opened.add(id)
    const snapshot = await work.run("mako:live-read", () => conversationsLive.windowSnapshot(id))
    const firstMs = performance.now() - from
    if (!snapshot) say(`  ${id.slice(0, 8)} couldn't be read in`)
    else if (!(await until(() => whole(id), 120_000))) {
      const held = conversationsLive.held(id)
      say(`  ${id.slice(0, 8)} never whole: base ${held?.base ? `${held.base.entries.length} hasEarlier=${held.base.hasEarlier}` : "none"} source=${held?.baseSource?.path} failure=${held?.historyFailure}`)
    }
    rows.push({ id: id.slice(0, 8), harness: snapshot?.session.harness ?? "?", entries: reads.get(id)?.entries ?? conversationsLive.held(id)?.base?.entries.length ?? 0, firstMs: Math.round(firstMs), wholeMs: Math.round(performance.now() - from) })
    say(`  ${JSON.stringify(rows.at(-1))}`)
  }
  const began = performance.now()
  if (values.mode === "startup") {
    // Read in for their own work, as a starting host does (`readIn`), while a window opens each.
    const bookkeeping = conversationsLive.readIn([...background, ...ids], "read in Fins to resume")
    await Promise.all(ids.map((id) => open(id, began)))
    await bookkeeping
  } else {
    for (const id of ids) await open(id, performance.now())
  }
  const total = Math.round(performance.now() - began)
  for (const row of rows.sort((a, b) => a.wholeMs - b.wholeMs)) console.log(JSON.stringify(row))
  const firsts = rows.map((row) => row.firstMs).sort((a, b) => a - b)
  console.log(JSON.stringify({ mode: values.mode, threads: rows.length, totalMs: total, firstP50: firsts[Math.floor(firsts.length / 2)], firstMax: firsts.at(-1), historyReads: readLines, pagesAsked: pages, background: background.length }))
} finally {
  await live?.stop().catch(() => undefined)
  client?.close()
  daemon?.kill("SIGTERM")
  // Its title is mako-syncd: a kill by its script's name misses it, so it goes with this process.
  await new Promise((done) => setTimeout(done, 500))
  // What the daemon said on stderr: a decode that failed, a read that fell back to the record store.
  const said = readFileSync(join(root, "daemon.err"), "utf8").split("\n").filter((line) => /could not|couldn't|failed/i.test(line))
  if (said.length) say(`daemon said ${said.length} failures, first: ${said.slice(0, 3).join(" | ").slice(0, 600)}`)
  if (!values.keep) rmSync(root, { recursive: true, force: true })
  else say(`kept ${root}`)
}
