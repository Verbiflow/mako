import { spawn } from "node:child_process"
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { recordsOverHttp } from "@mako/protocol/records-http"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { RecordStore } from "@mako/sessions/record-store"
import { RecordSync } from "@mako/sessions/record-sync"
import { RecordsStandIn } from "./lib/records-stand-in.ts"
import { removeScratch } from "./lib/scratch-processes.mjs"

/**
 * What a push of a large session costs when its pusher stops and starts again, on a scratch store and the account's
 * records routes in this process (`RecordsStandIn`): `npx tsx scripts/bench-push-resume.ts`.
 *
 * Two sessions, each pushed by a process of its own (`--pusher`, as the sync daemon pushes) that the bench kills and
 * starts again:
 * - `transcript`: a Claude Code transcript of `--mib` MiB, captured as it grew (`--appends` appends), pushed whole, its
 *   pusher killed once `--kill-at` of its stored bytes went and started again; started once more after the push
 *   ended; then the transcript grows by `--append-mib` and is pushed again.
 * - `rows`: a session of `--rows` units the account holds at their first versions, each written again since, as a
 *   Cursor chat's rows are; pushed, killed once a pack went, started again.
 *
 * Each run says its CPU and wall time, the longest the pusher's loop went without turning, the chunks it read and sent,
 * and the account's calls. `--cpu-prof <dir>` profiles each pusher. Only the scratch folder is written, and removed
 * unless `--keep`.
 */
const { values } = parseArgs({
  options: {
    pusher: { type: "string" },
    mib: { type: "string", default: "200" },
    appends: { type: "string", default: "400" },
    "append-mib": { type: "string", default: "1" },
    "kill-at": { type: "string", default: "0.5" },
    rows: { type: "string", default: "20000" },
    "gateway-ms": { type: "string", default: "40" },
    scenarios: { type: "string", default: "transcript,rows" },
    "cpu-prof": { type: "string" },
    keep: { type: "boolean", default: false },
  },
})

const PusherArgsSchema = z.object({ store: z.string(), harness: z.string(), nativeId: z.string(), link: z.object({ id: z.string(), base: z.string(), authorization: z.string() }) })
const PushedSchema = z.object({ cpuMs: z.number(), wallMs: z.number(), longestHoldMs: z.number(), chunksRead: z.number(), versions: z.number(), chunks: z.number(), bytes: z.number() })
type Pushed = z.infer<typeof PushedSchema>

/** The pusher: one push of the session, as the sync daemon's, reporting what it cost on its last line. */
async function pusher(args: z.infer<typeof PusherArgsSchema>): Promise<void> {
  const store = new RecordStore(args.store, new NativeStores(false))
  let chunksRead = 0
  const readChunk = store.readChunk.bind(store)
  store.readChunk = async (hash) => {
    chunksRead += 1
    return readChunk(hash)
  }
  let longest = 0
  let last = performance.now()
  const watch = setInterval(() => {
    const now = performance.now()
    longest = Math.max(longest, now - last - 5)
    last = now
  }, 5)
  const cpu = process.cpuUsage()
  const began = performance.now()
  const report = await new RecordSync(store, recordsOverHttp({ id: args.link.id, base: args.link.base, authorization: () => args.link.authorization }), { soleWriter: true }).push(args.harness, args.nativeId)
  const used = process.cpuUsage(cpu)
  clearInterval(watch)
  const pushed: Pushed = { cpuMs: Math.round((used.user + used.system) / 1000), wallMs: Math.round(performance.now() - began), longestHoldMs: Math.round(longest), chunksRead, versions: report.versions, chunks: report.chunks, bytes: report.bytes }
  await store.close()
  process.stdout.write(`${JSON.stringify(pushed)}\n`)
}

if (values.pusher) {
  await pusher(PusherArgsSchema.parse(JSON.parse(values.pusher)))
  process.exit(0)
}

const say = (line: string) => process.stderr.write(`${line}\n`)
const scratch = mkdtempSync(join(tmpdir(), "mako-bench-push-resume-"))
const standIn = new RecordsStandIn(0, Number(values["gateway-ms"]))
await standIn.start()
const link = standIn.links().originals
const results: string[] = []

/** The account's calls since `before`, by route. */
const callsSince = (before: Record<string, number>) => Object.fromEntries(Object.entries(standIn.calls).flatMap(([route, count]) => (count - (before[route] ?? 0) ? [[route.replace(/^\w+ /, (method) => method.toLowerCase()), count - (before[route] ?? 0)]] : [])))

let runs = 0
/**
 * One pusher run, killed once the account was sent `killAfterBytes` when given; what it cost and the account's calls.
 * A killed run says what the account took before it died.
 */
async function push(label: string, session: { store: string; harness: string; nativeId: string }, killAfterBytes?: number): Promise<void> {
  const sentBefore = standIn.sent.originals
  const before = { ...standIn.calls }
  const profile = values["cpu-prof"] ? ["--cpu-prof", `--cpu-prof-dir=${values["cpu-prof"]}`, `--cpu-prof-name=${String(++runs).padStart(2, "0")}-${label.replace(/\W+/g, "-")}.cpuprofile`] : []
  const child = spawn(process.execPath, [...process.execArgv, ...profile, import.meta.filename, "--pusher", JSON.stringify({ ...session, link })], { stdio: ["ignore", "pipe", "inherit"] })
  let out = ""
  child.stdout.on("data", (part: Buffer) => (out += part.toString()))
  let killed = false
  const watch = killAfterBytes === undefined ? undefined : setInterval(() => {
    if (killed || standIn.sent.originals - sentBefore < killAfterBytes) return
    killed = child.kill("SIGKILL")
  }, 5)
  await new Promise<void>((resolve) => child.once("exit", () => resolve()))
  if (watch) clearInterval(watch)
  const calls = JSON.stringify(callsSince(before))
  if (killed) {
    results.push(`${label}: killed once ${((standIn.sent.originals - sentBefore) / 1024 / 1024).toFixed(1)} MiB had gone; the account's calls ${calls}`)
    say(results.at(-1) ?? "")
    return
  }
  const line = out.trim().split("\n").at(-1)
  if (!line) throw new Error(`${label}: the pusher said nothing`)
  const pushed = PushedSchema.parse(JSON.parse(line))
  results.push(`${label}: ${pushed.cpuMs} ms CPU, ${pushed.wallMs} ms wall, loop held at most ${pushed.longestHoldMs} ms, ${pushed.chunksRead} chunks read, ${pushed.chunks} sent (${(pushed.bytes / 1024 / 1024).toFixed(1)} MiB), ${pushed.versions} versions; the account's calls ${calls}`)
  say(results.at(-1) ?? "")
}

/** A JSONL transcript line of about `bytes` bytes, as Claude Code writes one, its text unlike any other's. */
let lines = 0
function transcriptLine(bytes: number): string {
  lines += 1
  const text = Array.from({ length: Math.ceil(bytes / 48) }, (_, word) => `w${lines}x${word}y${(lines * 7919 + word * 104_729) % 1_000_003}`).join(" ").slice(0, bytes)
  return `${JSON.stringify({ type: lines % 2 ? "user" : "assistant", uuid: `u-${lines}`, message: { role: lines % 2 ? "user" : "assistant", content: [{ type: "text", text }] } })}\n`
}

try {
  const scenarios = new Set(values.scenarios.split(","))
  if (scenarios.has("transcript")) {
    const home = join(scratch, "transcript-home")
    const folder = join(home, ".claude", "projects", "-scratch-project")
    mkdirSync(folder, { recursive: true })
    const session = { store: join(scratch, "transcript-store"), harness: "claude", nativeId: "11111111-2222-4333-8444-555555555555" }
    const file = join(folder, `${session.nativeId}.jsonl`)
    const store = new RecordStore(session.store, new NativeStores(false))
    const capture = () => store.capture({ harness: session.harness, nativeId: session.nativeId, home, records: { roots: [{ name: "claude", path: join(home, ".claude") }], files: [file], databases: [] } })
    const appendMib = (mib: number, appends: number) => {
      for (let each = 0; each < appends; each++) {
        let text = ""
        while (text.length < (mib * 1024 * 1024) / appends) text += transcriptLine(4_000)
        appendFileSync(file, text)
      }
    }
    writeFileSync(file, "")
    const appends = Number(values.appends)
    const captured = performance.now()
    let stored = 0
    for (let each = 0; each < appends; each++) {
      appendMib(Number(values.mib) / appends, 1)
      stored += (await capture()).storedBytes
    }
    say(`transcript: ${values.mib} MiB captured in ${appends} appends (${(stored / 1024 / 1024).toFixed(1)} MiB stored) in ${Math.round(performance.now() - captured)} ms`)
    await store.close()
    await push("transcript, first push", session, Number(values["kill-at"]) * stored)
    await push("transcript, restarted mid-push", session)
    await push("transcript, restarted after the push", session)
    const grown = new RecordStore(session.store, new NativeStores(false))
    appendMib(Number(values["append-mib"]), 1)
    await grown.capture({ harness: session.harness, nativeId: session.nativeId, home, records: { roots: [{ name: "claude", path: join(home, ".claude") }], files: [file], databases: [] } })
    await grown.close()
    await push(`transcript, ${values["append-mib"]} MiB appended`, session)
  }
  if (scenarios.has("rows")) {
    const root = join(scratch, "rows")
    mkdirSync(root, { recursive: true })
    const session = { store: join(scratch, "rows-store"), harness: "claude", nativeId: "rows-written-again" }
    const files = Array.from({ length: Number(values.rows) }, (_, index) => join(root, `row-${index}.copy`))
    const store = new RecordStore(session.store, new NativeStores(false))
    const capture = () => store.capture({ harness: session.harness, nativeId: session.nativeId, home: root, records: { roots: [{ name: "copy", path: root }], files, databases: [] } })
    for (const [index, file] of files.entries()) writeFileSync(file, `row ${index}: ${transcriptLine(600)}`)
    await capture()
    await store.close()
    await push("rows, first versions", session)
    const again = new RecordStore(session.store, new NativeStores(false))
    for (const [index, file] of files.entries()) writeFileSync(file, `row ${index}, written again: ${transcriptLine(600)}`)
    await again.capture({ harness: session.harness, nativeId: session.nativeId, home: root, records: { roots: [{ name: "copy", path: root }], files, databases: [] } })
    await again.close()
    await push("rows, written again, first push", session, 1)
    await push("rows, restarted mid-push", session)
  }
  process.stdout.write(`${results.join("\n")}\n`)
} finally {
  standIn.server?.close()
  if (!values.keep) await removeScratch(scratch)
  else say(`kept ${scratch}`)
}
