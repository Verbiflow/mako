import { randomUUID } from "node:crypto"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

/**
 * What a reading copy of a Fin at work costs as its transcript grows: `npm run bench:view-continue`.
 *
 * A Claude Code Fin's transcript of `--mib` (one prompt, then a reply and a tool's result after another, as an agent
 * at work writes them) is decoded whole into a view (`ViewCache`), then grown a step at a time. Each step the view is
 * brought up to date as a copy's is (`ViewCache.continued`, from the view's resume point) and read out as a copy
 * writes it (`SessionView.json`, 64 entries at a time). Reported per step, as medians: the bytes of the record the
 * continued decode read, its time and this process's CPU, and the read-out's. `--sessions <dist>` measures another
 * build of `@mako/sessions` (its `dist` folder). Nothing but a temporary folder is written.
 *
 *   npm run bench:view-continue [-- --mib 20] [--steps 20] [--sessions <dist>]
 */
const { values } = parseArgs({
  options: {
    mib: { type: "string", default: "20" },
    steps: { type: "string", default: "20" },
    sessions: { type: "string" },
  },
})
const dist = resolve(values.sessions ?? join(import.meta.dirname, "../packages/sessions/dist"))
const load = async (module: string): Promise<Record<string, unknown>> => import(pathToFileURL(join(dist, module)).href)
// SAFETY: the modules a build of `@mako/sessions` has had since views continued; a build without them fails here.
const { ClaudeProvider } = (await load("providers/claude.js")) as { ClaudeProvider: new (home: string) => Provider }
const { ViewCache } = (await load("view-cache.js")) as { ViewCache: new (folder: string, translator: () => string) => Views }
const { ZstdFrames } = (await load("zstd-frames.js")) as { ZstdFrames: new () => unknown }

type Point = { byte: number; entry: number }
type Thread = { entries: { id?: string }[]; resume?: Point }
interface Provider {
  read(path: string): Promise<Thread | null>
  readFrom(path: string, from: Point, after: string | undefined): Promise<Thread | null>
}
interface View {
  total: number
  json(start: number, end: number, frames: unknown): Promise<Buffer[]>
}
interface Views {
  write(path: string, stamp: Stamp, thread: Thread, decodeMs: number): Promise<void>
  view(path: string, stamp: Stamp): Promise<View | null>
  continued(path: string, stamp: Stamp, read: (from: Point, after: string | undefined) => Promise<Thread | null>): Promise<View | null>
  close(): void
}
type Stamp = { bytes: number; mtimeMs: number }

const line = (value: unknown) => `${JSON.stringify(value)}\n`
const hex = () => randomUUID().replaceAll("-", "")
/** A reply and its tool's result, a few KB, under an API message of its own, as Claude Code writes them. */
function step(session: string, index: number): string {
  const at = new Date().toISOString()
  const call = `toolu_${hex()}`
  const base = { sessionId: session, cwd: "/work/app", timestamp: at }
  return (
    line({ type: "assistant", ...base, uuid: randomUUID(), requestId: `req_${hex()}`, message: { id: `msg_${hex()}`, role: "assistant", model: "claude-bench", stop_reason: "tool_use", content: [{ type: "text", text: `Step ${index}: reading the module and its callers, then the check again. `.repeat(8) }, { type: "tool_use", id: call, name: "Bash", input: { command: "npm test" } }] } }) +
    line({ type: "user", ...base, uuid: randomUUID(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content: "ok 1 - passes\n".repeat(120) }] } })
  )
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0
const cpuMs = () => {
  const { user, system } = process.cpuUsage()
  return (user + system) / 1000
}
async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number; cpu: number }> {
  const cpu = cpuMs()
  const started = performance.now()
  const value = await work()
  return { value, ms: performance.now() - started, cpu: cpuMs() - cpu }
}

const home = mkdtempSync(join(tmpdir(), "mako-view-continue-"))
try {
  const folder = join(home, ".claude", "projects", "-work-app")
  mkdirSync(folder, { recursive: true })
  const session = randomUUID()
  const path = join(folder, `${session}.jsonl`)
  writeFileSync(path, line({ type: "user", sessionId: session, cwd: "/work/app", uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: "user", content: "Look into the failing check and fix it" } }))
  const parts: string[] = []
  let index = 0
  for (let bytes = 0; bytes < Number(values.mib) * 1048576; index++) {
    const text = step(session, index)
    parts.push(text)
    bytes += text.length
  }
  appendFileSync(path, parts.join(""))
  const stampOf = (): Stamp => {
    const info = statSync(path)
    return { bytes: info.size, mtimeMs: info.mtimeMs }
  }
  const provider = new ClaudeProvider(home)
  const views = new ViewCache(join(home, "views"), () => "bench")
  const frames = new ZstdFrames()
  const whole = await timed(() => provider.read(path))
  if (!whole.value) throw new Error("the transcript didn't read")
  await views.write(path, stampOf(), whole.value, whole.ms)
  const rows: { decodedBytes: number; continueMs: number; continueCpuMs: number; readOutMs: number; readOutCpuMs: number }[] = []
  let continued = 0
  for (let at = 0; at < Number(values.steps); at++) {
    appendFileSync(path, step(session, index++))
    const stamp = stampOf()
    let from: Point | undefined
    const update = await timed(() => views.continued(path, stamp, (point, after) => {
      from = point
      return provider.readFrom(path, point, after)
    }))
    if (update.value) continued++
    const view = update.value ?? (await views.view(path, stamp))
    if (!view) throw new Error("no view of the transcript")
    const out = await timed(async () => {
      for (let start = 0; start < view.total; start += 64) await view.json(start, Math.min(view.total, start + 64), frames)
    })
    rows.push({ decodedBytes: from ? stamp.bytes - from.byte : stamp.bytes, continueMs: update.ms, continueCpuMs: update.cpu, readOutMs: out.ms, readOutCpuMs: out.cpu })
  }
  views.close()
  const report = {
    sessions: dist,
    platform: `${process.platform} ${process.arch}`,
    mib: Math.round((stampOf().bytes / 1048576) * 10) / 10,
    entries: whole.value.entries.length,
    whole: { ms: Math.round(whole.ms), cpuMs: Math.round(whole.cpu) },
    steps: rows.length,
    continued,
    perStep: {
      decodedBytes: median(rows.map((row) => row.decodedBytes)),
      continueMs: Math.round(median(rows.map((row) => row.continueMs))),
      continueCpuMs: Math.round(median(rows.map((row) => row.continueCpuMs))),
      readOutMs: Math.round(median(rows.map((row) => row.readOutMs))),
      readOutCpuMs: Math.round(median(rows.map((row) => row.readOutCpuMs))),
    },
  }
  console.log(JSON.stringify(report, null, 2))
} finally {
  rmSync(home, { recursive: true, force: true })
}
