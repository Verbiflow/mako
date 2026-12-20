import "./lib/scratch-git.mjs"
// What N conversations of one harness cost when they run at once, through Mako's own live driver, each in a sealed
// home against its own scripted model (no account; nothing leaves this machine): how long they take to open, the
// memory and CPU of the whole process tree at rest, its peak while all N take a turn, where it rests after a longer
// conversation, the median turn, and how long one closed conversation takes to resume. Memory is macOS's
// `phys_footprint` (`footprint`: dirty private memory, compressed included), which counts a binary's shared text once,
// where RSS counts it again in every process; elsewhere only RSS is read. It reports numbers and asserts none.
// `--one-home` runs them as one person's are instead: one home and one model, each conversation in a folder of its own,
// which is where a harness can share its processes between them (OpenCode's `OpenCodePool`).
//
//   npx tsx scripts/bench-harness-sessions.ts <harness> <N> [--turns T] [--one-home] [--json <file>]
import { randomUUID } from "node:crypto"
import { execFile } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { installAntigravity } from "@mako/host/harnesses/antigravity/index"
import { installClaude } from "@mako/host/harnesses/claude/index"
import { installCodex } from "@mako/host/harnesses/codex/index"
import { installDevin } from "@mako/host/harnesses/devin/index"
import { installGrok } from "@mako/host/harnesses/grok/index"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { installOpenCode } from "@mako/host/harnesses/opencode/index"
import { readProcessTable, type ProcessRow } from "@mako/host/usage/mako-footprint"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

const run = promisify(execFile)
const args = process.argv.slice(2)
const take = (flag: string) => { const at = args.indexOf(flag); return at === -1 ? undefined : args.splice(at, 2)[1] }
const TURNS = Number(take("--turns") ?? 10)
const json = take("--json")
const ONE_HOME = args.includes("--one-home")
const [harness, count] = args.filter((arg) => !arg.startsWith("--"))
const N = Number(count ?? 1)
if (!harness || !Number.isInteger(N) || N < 1) throw new Error("usage: bench-harness-sessions.ts <harness> <N> [--turns T] [--one-home] [--json <file>]")

/** Each turn's words, sized so the conversation grows the way a working one does: about 8 KB a turn. */
const PROMPT = "Read this and answer briefly. ".repeat(70)
const ANSWER = "Here is the part you asked about, in full. ".repeat(140)
const MB = (bytes: number) => Math.round(bytes / 1024 / 1024)
const median = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]! : 0

interface Measured { row: ProcessRow; footprint?: number }
interface Tree { processes: number; footprintMB?: number; rssMB: number; cpuSeconds: number; cpuPercent?: number; byCommand: Record<string, number> }

/** This process's descendants, with macOS's footprint of each where `footprint` answers. */
async function descendants(): Promise<Measured[]> {
  const rows = await readProcessTable()
  const children = new Map<number, ProcessRow[]>()
  for (const row of rows) children.set(row.ppid, [...children.get(row.ppid) ?? [], row])
  const found: Measured[] = []
  const walk = (pid: number) => {
    for (const child of children.get(pid) ?? []) {
      if (/^(\S*\/)?(ps|footprint)\b|esbuild/.test(child.command)) continue
      found.push({ row: child })
      walk(child.pid)
    }
  }
  walk(process.pid)
  // An exited child its parent hasn't reaped yet holds no memory, and `footprint` refuses the whole list over one.
  for (const each of found) if (each.row.command.startsWith("<defunct>")) each.footprint = 0
  const living = found.filter(({ footprint }) => footprint === undefined)
  if (process.platform === "darwin" && living.length) {
    const read = await run("footprint", ["-f", "bytes", "--noCategories", ...living.flatMap(({ row }) => ["-p", String(row.pid)])], { maxBuffer: 1 << 24 })
      .then(({ stdout }) => stdout, () => "")
    for (const match of read.matchAll(/\[(\d+)\]:.*?Footprint:\s*(\d+)\s*B/g)) {
      const each = found.find(({ row }) => row.pid === Number(match[1]))
      if (each) each.footprint = Number(match[2])
    }
  }
  return found
}

function summarize(now: Measured[], before?: { at: Measured[]; seconds: number }): Tree {
  const byCommand: Record<string, number> = {}
  for (const { row } of now) {
    const name = row.command.split(" ")[0]!.split("/").pop()!
    byCommand[name] = (byCommand[name] ?? 0) + 1
  }
  const footprints = now.map(({ footprint }) => footprint)
  const cpu = before && now.reduce((sum, { row }) => sum + row.cpuSeconds - (before.at.find((each) => each.row.pid === row.pid)?.row.cpuSeconds ?? row.cpuSeconds), 0)
  return {
    processes: now.length,
    ...footprints.every((each) => each !== undefined) && { footprintMB: MB(footprints.reduce((sum: number, each) => sum + each!, 0)) },
    rssMB: Math.round(now.reduce((sum, { row }) => sum + row.rssKb, 0) / 1024),
    cpuSeconds: Math.round(10 * now.reduce((sum, { row }) => sum + row.cpuSeconds, 0)) / 10,
    ...before && { cpuPercent: Math.round(1000 * cpu! / before.seconds) / 10 },
    byCommand,
  }
}

const installs = { antigravity: installAntigravity, claude: installClaude, codex: installCodex, devin: installDevin, grok: installGrok, opencode: installOpenCode }
const install = Object.entries(installs).find(([name]) => name === harness)?.[1]
if (!install) throw new Error(`${harness} has no sealed driver; one of ${Object.keys(installs).join(", ")}`)
const driver: ProviderLiveDriver = sealedDrivers([install]).get(harness)!

/** With `--one-home`, the one model every conversation asks; each request names its conversation (`C<index>`). */
const asking = new Map<number, Conversation>()
let sharedModel: Promise<{ url: string; close(): Promise<void> }> | undefined

/** One conversation in its own sealed home against its own scripted model, or with `--one-home` in its own folder of one. */
class Conversation {
  id = randomUUID()
  asked = 0
  status?: string
  nativeId?: string
  env: NodeJS.ProcessEnv = {}
  model?: { url: string; close(): Promise<void> }
  readonly sandbox: Sandbox
  readonly index: number
  readonly folder: string
  constructor(sandbox: Sandbox, index: number) {
    this.sandbox = sandbox
    this.index = index
    this.folder = ONE_HOME ? join(sandbox.root, `project-${index}`) : sandbox.project
  }

  async setup(): Promise<void> {
    asking.set(this.index, this)
    if (ONE_HOME) {
      await mkdir(join(this.folder, ".git"), { recursive: true })
      const reply = (heard: string): ScriptedReply => {
        const asked = asking.get(Number(/\bC(\d+) \d+:/.exec(heard)?.[1]))
        if (asked) asked.asked++
        return { text: ANSWER }
      }
      sharedModel ??= harness === "devin" ? scriptedWindsurf({ reply }) : scriptedModel({ reply, answers: SCRIPTED_GETS })
      this.env = { ...this.sandbox.env }
      await pointAt(harness!, this.sandbox, (await sharedModel).url, this.env, "bench-harness-sessions")
    } else {
      const reply = (): ScriptedReply => { this.asked++; return { text: ANSWER } }
      this.model = harness === "devin" ? await scriptedWindsurf({ reply }) : await scriptedModel({ reply, answers: SCRIPTED_GETS })
      this.env = { ...this.sandbox.env }
      await pointAt(harness!, this.sandbox, this.model.url, this.env, "bench-harness-sessions")
    }
    const model = this.model ?? await sharedModel
    if (harness === "claude" && model) Object.assign(this.env, { CLAUDE_CONFIG_DIR: join(this.sandbox.home, ".claude"), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "bench-harness-sessions" })
    for (const key of ["HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "CODEX_HOME"] as const)
      if (this.env[key] && !this.env[key].startsWith(this.sandbox.home)) throw new Error(`${harness}'s ${key} is outside its sealed home; nothing was started`)
  }

  private readonly emit = (event: LiveDriverEvent) => {
    if (event.type === "live-session") { this.status = event.session.status; this.nativeId = event.session.nativeId ?? this.nativeId }
    if (event.type === "live-permission") {
      const option = event.request.options?.find((candidate) => /allow/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
      if (option) void Promise.resolve(driver.permission(this.id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
    }
  }

  async open(resume?: string): Promise<number> {
    this.id = randomUUID()
    this.status = undefined
    const options = admitted(harness!, {
      conversationId: this.id, emit: this.emit, ...resume && { resume },
      mcpSnapshot: async () => ({ cwd: this.folder, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env: this.env })
    const began = performance.now()
    await driver.start(this.folder, options)
    return Math.round(performance.now() - began)
  }

  async turn(n: number): Promise<number> {
    const before = this.asked
    const began = performance.now()
    void driver.prompt(this.id, `C${this.index} ${n}: ${PROMPT}`, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const by = Date.now() + 120_000
    while (this.asked === before && Date.now() < by) await delay(10)
    if (this.asked === before) throw new Error(`turn ${n}: the model was never asked`)
    let settled = 0
    while (Date.now() < by) {
      settled = this.status === "ready" ? settled + 1 : 0
      if (settled >= 4) break
      await delay(50)
    }
    if (settled < 4) throw new Error(`turn ${n}: still ${this.status} after 120 s`)
    return Math.round(performance.now() - began)
  }

  async close(): Promise<void> { await Promise.resolve(driver.close(this.id)).catch(() => {}) }
}

interface Report {
  harness: string; N: number; turns: number
  openMs?: number[]; opened?: Tree; idle?: Tree; turnPeak?: Tree; afterTurns?: Tree; allClosed?: Tree
  turnMs?: number[]; turnMsMedian?: number; resumeMs?: number; failed?: string
}
const report: Report = { harness, N, turns: TURNS }

/** N sealed homes, nested so each is cleaned up as the work ends. */
async function withSandboxes(sandboxes: Sandbox[], work: (sandboxes: Sandbox[]) => Promise<void>): Promise<void> {
  if (sandboxes.length === (ONE_HOME ? 1 : N)) return work(sandboxes)
  return sandboxed("bench-harness-sessions", harness!, (sandbox) => withSandboxes([...sandboxes, sandbox], work))
}

try {
  await withSandboxes([], async (sandboxes) => {
    const conversations = ONE_HOME
      ? Array.from({ length: N }, (_, index) => new Conversation(sandboxes[0]!, index))
      : sandboxes.map((sandbox, index) => new Conversation(sandbox, index))
    try {
      await Promise.all(conversations.map((each) => each.setup()))
      report.openMs = await Promise.all(conversations.map((each) => each.open()))
      report.opened = summarize(await descendants())
      await delay(5_000)
      const rested = await descendants()
      await delay(10_000)
      report.idle = summarize(await descendants(), { at: rested, seconds: 10 })
      let peak: Tree | undefined
      let sampling = true
      const sampler = (async () => {
        while (sampling) {
          const now = summarize(await descendants())
          if (!peak || (now.footprintMB ?? now.rssMB) > (peak.footprintMB ?? peak.rssMB)) peak = now
          await delay(200)
        }
      })()
      const times = await Promise.all(conversations.map((each) => each.turn(1)))
      sampling = false
      await sampler
      report.turnPeak = peak
      for (let n = 2; n <= TURNS; n++) times.push(...await Promise.all(conversations.map((each) => each.turn(n))))
      report.turnMs = times
      report.turnMsMedian = median(times)
      await delay(3_000)
      report.afterTurns = summarize(await descendants())
      const first = conversations[0]!
      const nativeId = first.nativeId
      await first.close()
      await delay(1_500)
      if (nativeId) {
        report.resumeMs = await first.open(nativeId)
        await first.turn(TURNS + 1)
      }
    } finally {
      await Promise.all(conversations.map((each) => each.close()))
      await delay(2_000)
      report.allClosed = summarize(await descendants())
      // As the host quits: a server a driver keeps for the next conversation ends here, before the home is removed.
      driver.stop?.()
      await Promise.all(conversations.map((each) => each.model?.close()))
      await (await sharedModel)?.close()
    }
  })
} catch (error) {
  report.failed = error instanceof Error ? error.stack ?? error.message : String(error)
}

const memory = (tree?: Tree) => tree ? `${tree.footprintMB ?? "?"} MB footprint, ${tree.rssMB} MB RSS, ${tree.processes} processes` : "not reached"
console.log(`${harness} × ${N}${ONE_HOME ? " in one home" : ""}: open ${median(report.openMs ?? [])} ms median (${report.openMs?.join(", ")}), ${report.opened?.cpuSeconds ?? "?"} CPU seconds to open`)
console.log(`  idle        ${memory(report.idle)}, ${report.idle?.cpuPercent ?? "?"}% CPU`)
console.log(`  turn peak   ${memory(report.turnPeak)}`)
console.log(`  after ${TURNS} turns ${memory(report.afterTurns)}; turn median ${report.turnMsMedian} ms`)
console.log(`  resume      ${report.resumeMs ?? "not reached"} ms; after close ${memory(report.allClosed)}`)
if (report.failed) console.log(`  FAILED ${report.failed}`)
if (json) await writeFile(json, JSON.stringify(report, null, 1))
process.exit(report.failed ? 1 : 0)
