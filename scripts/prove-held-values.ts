import { execFile } from "node:child_process"
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { promisify, parseArgs } from "node:util"
import { MessageChannel } from "node:worker_threads"
import { zstdDecompressSync } from "node:zlib"
import { defaultCatalog } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { heldPrintsWriter, VariableValues } from "@mako/host/base/variable-values"
import { connectDaemonPort, serveCatalogOnPort } from "@mako/sessions"
import { RecordStore } from "../packages/sessions/src/record-store.ts"
import { z } from "zod"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

/**
 * A held value an agent prints, end to end on a real Claude Code whose model is the scripted model, in a scratch home:
 * the host's prints of what a Thread holds (`VariableValues` with its `heldPrintsWriter`, as a host keeps them), the
 * catalog every reader builds capturing the session into a record store, and the agent running `printenv` on the
 * variable its process was given. The harness's own transcript keeps the value; the record store, what a push sends
 * (`exportSession` and its chunks), what a host reads over the reader's wire and a move's restore into another home
 * don't. The session resumes in its own home, and in the other home with the variable in its environment, where the
 * agent prints it again. Then the Thread lets go of the value and the next capture still hides it.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-held-values.ts --root <empty folder> [--keep]
 */
const { values: options } = parseArgs({ options: { root: { type: "string" }, keep: { type: "boolean", default: false } } })
const root = options.root
if (!root) throw new Error("name an empty folder with --root")
await mkdir(root, { recursive: true })
if ((await readdir(root)).length) throw new Error(`${root} isn't empty: give the proof a folder of its own`)

const SECRET = "postgres://app:Hunter2-Held-Proof-7f3k@db.internal:5432/main"
const NAME = "DATABASE_URL"
const THREAD = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b"
const run = promisify(execFile)
const checks: Array<{ ok: boolean; what: string }> = []
const check = (what: string, ok: boolean, detail?: string) => {
  checks.push({ ok, what })
  console.log(ok ? `PASS ${what}` : `FAIL ${what} ${detail?.slice(0, 600) ?? ""}`)
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// The scratch home, entered: the catalog reads its stores, and nothing reads the person's.
const person = homedir()
const scratch = seedScratchHome(root, {}, { keep: options.keep })
for (const name of Object.keys(process.env)) if (!(name in scratch.env)) delete process.env[name]
Object.assign(process.env, scratch.env)
if (homedir() !== scratch.home) throw new Error(`still running as ${homedir()}`)
const home = scratch.home

const TURN = /\(held proof turn (\d+)\)/g
const model = await scriptedModel({
  aside: "Held values proof",
  reply: (text): ScriptedReply => {
    const turn = [...text.matchAll(TURN)].at(-1)?.[1]
    if (!turn) return { text: "OK" }
    const id = `call_print_${turn}`
    if (!text.includes(`"tool_use_id":"${id}"`)) return { call: { id, name: "Bash", arguments: { command: `printenv ${NAME}`, description: "Print the database URL" } } }
    // What the command printed, said back in the agent's own words.
    const printed = /postgres:\/\/[^"\\\s]+/.exec(text.slice(text.indexOf(`"tool_use_id":"${id}"`)))?.[0] ?? "nothing"
    return { text: `The database URL is ${printed}` }
  },
})

/** A home pointed at the scripted model, as Claude Code's own settings would hold it. */
async function pointClaude(at: string) {
  await mkdir(join(at, ".claude"), { recursive: true })
  await writeFile(join(at, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "held-proof", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } }))
  await writeFile(join(at, ".claude.json"), "{}")
}
await pointClaude(home)
const elsewhere = join(home, "elsewhere")
await mkdir(elsewhere, { recursive: true })
await pointClaude(elsewhere)

const project = join(home, "projects", "held-proof")
await mkdir(project, { recursive: true })

/** What `claude -p --output-format json` answers that the proof reads. */
const ClaudeAnswer = z.object({ session_id: z.string(), result: z.string() }).loose()

/** Claude Code in `at`, its process given the Thread's variable as a host gives it. */
async function claude(at: string, args: string[], value: boolean): Promise<{ session_id: string; result: string }> {
  // Every folder a harness writes under moves with the home: another home is another machine.
  const moved = Object.fromEntries(Object.entries(scratch.env).map(([name, path]) => [name, path !== undefined && (path === home || path.startsWith(`${home}/`)) && name !== "PATH" ? `${at}${path.slice(home.length)}` : path]))
  const env: NodeJS.ProcessEnv = { ...moved, HOME: at, CLAUDE_CONFIG_DIR: join(at, ".claude"), ...value && { [NAME]: SECRET } }
  assertScratchEnvironment(env, "claude", person)
  const { stdout } = await run("claude", ["-p", ...args, "--output-format", "json", "--allowedTools", "Bash"], { cwd: project, env, timeout: 300_000, maxBuffer: 64 * 1024 * 1024 })
  return ClaudeAnswer.parse(JSON.parse(stdout))
}

const records = join(root, "records")
const values = new VariableValues(heldPrintsWriter(records, join(root, "data-root")))
const catalog = defaultCatalog({ recordsPath: records })
await catalog.scan()
catalog.startWatching()
const look = new RecordStore(records, new NativeStores(false), { held: null })

/** Every byte the store holds of a session, each unit's content decoded. */
async function heldBytes(id: string): Promise<string> {
  const parts: Buffer[] = []
  for (const unit of look.units("claude", id)) for await (const part of look.content("claude", unit.key)) parts.push(part)
  return Buffer.concat(parts).toString("utf8")
}
/** What a push of the session sends: its bundle and every chunk it names, as stored and decoded. */
async function pushed(id: string): Promise<string> {
  const bundle = look.exportSession("claude", id)
  if (!bundle) return ""
  const hashes = new Set(bundle.units.flatMap((unit) => unit.versions.flatMap((version) => version.chunks.match(/.{64}/g) ?? [])))
  const chunks = await Promise.all([...hashes].map(async (hash) => {
    const stored = await look.readChunk(hash)
    return stored ? (stored.codec === 1 ? zstdDecompressSync(stored.body) : stored.body).toString("utf8") : ""
  }))
  return `${JSON.stringify(bundle)}\n${chunks.join("\n")}`
}
const transcriptOf = async (at: string, id: string) => {
  const folder = join(at, ".claude", "projects")
  for (const each of await readdir(folder)) {
    const path = join(folder, each, `${id}.jsonl`)
    const text = await readFile(path, "utf8").catch(() => null)
    if (text !== null) return { path, text }
  }
  throw new Error(`no transcript of ${id} under ${folder}`)
}
const until = async (ok: () => Promise<boolean>, ms = 30_000) => {
  for (const deadline = Date.now() + ms; ; await pause(200)) {
    if (await ok().catch(() => false)) return true
    if (Date.now() > deadline) return false
  }
}

async function runProof() {
  // The Thread takes its variable; its prints are kept before its process starts.
  values.hold(THREAD, { [NAME]: SECRET })
  await values.settled()
  for (const file of await readdir(join(records, "held"))) check(`the held folder's ${file} holds no value`, !(await readFile(join(records, "held", file), "utf8")).includes("Hunter2"))

  const first = await claude(home, ["Print the database URL (held proof turn 1)"], true)
  const id = first.session_id
  const native = await transcriptOf(home, id)
  check("the agent printed the value: Claude Code's own transcript keeps it", native.text.includes(SECRET) && first.result.includes(SECRET), first.result)
  check("the store caught up with the transcript", await until(async () => (await heldBytes(id)).includes("[DATABASE_URL hidden")))
  const held = await heldBytes(id)
  check("the record store holds no part of the value", !held.includes("Hunter2"), held.slice(held.indexOf("postgres"), held.indexOf("postgres") + 120))
  const sent = await pushed(id)
  check("what a push sends (the bundle and its chunks) holds none of it", sent.length > 0 && !sent.includes("Hunter2"))

  // A host reads the session over its reader's wire: its history, as a window and the web draw it.
  const channel = new MessageChannel()
  const served = serveCatalogOnPort(catalog, channel.port2, { memoryGuard: false })
  const reader = await connectDaemonPort(channel.port1, 5_000)
  const page = JSON.stringify(await reader.page(native.path, undefined, 100))
  check("a page a host reads names the variable, never its value", !page.includes("Hunter2") && page.includes(`[${NAME} hidden]`), page.slice(0, 300))
  const opened = JSON.stringify(await reader.open(native.path))
  check("the whole session a host opens too", !opened.includes("Hunter2"))
  served.close()
  channel.port1.close()

  // Resume where it was written: the harness's own file is untouched, so it goes on.
  const second = await claude(home, ["--resume", id, "Print it again (held proof turn 2)"], true)
  check("the session resumes in its own home", second.session_id === id && second.result.includes(SECRET), JSON.stringify(second))
  check("the store takes the new turn, hidden", await until(async () => {
    const now = await heldBytes(id)
    return now.includes("turn 2") && !now.includes("Hunter2")
  }))
  const kinds = look.versions("claude", look.units("claude", id).find((unit) => unit.key.endsWith(`${id}.jsonl`))?.key ?? "").map((version) => version.kind)
  check("each capture after the first appends to the masked copy", kinds.length >= 2 && kinds.slice(1).every((kind) => kind === "append"), JSON.stringify(kinds))

  // A move: the records restored in another home, as a destination writes them back, where the variable is held too.
  const restoring = new RecordStore(records, new NativeStores(false))
  const report = await restoring.restore({ harness: "claude", nativeId: id, home: elsewhere })
  await restoring.close()
  const arrived = await transcriptOf(elsewhere, id)
  check("the moved session arrives with no part of the value", report.diverged.length === 0 && !arrived.text.includes("Hunter2") && arrived.text.includes(`[${NAME} hidden`), JSON.stringify(report.diverged))
  const there = await claude(elsewhere, ["--resume", id, "And once more (held proof turn 3)"], true)
  check("it resumes there, the value in its process's environment", there.session_id === id && there.result.includes(SECRET), JSON.stringify(there))

  // The way back: the destination's new turn comes home to a transcript that kept the value, appended, never forked.
  const comparing = new RecordStore(records, new NativeStores(false))
  const back = await comparing.restore({ harness: "claude", nativeId: id, home, dryRun: true })
  await comparing.close()
  check("a restore over the home transcript that kept the value finds it the store's own version", back.diverged.length === 0, JSON.stringify(back.diverged))

  // The Thread lets go of its value: what it printed stays hidden from every later capture.
  values.hold(THREAD, {})
  await values.settled()
  await claude(home, ["--resume", id, "Print it after it was let go (held proof turn 4)"], true)
  check("a value no longer held stays hidden in what's captured next", await until(async () => {
    const now = await heldBytes(id)
    return now.includes("turn 4") && !now.includes("Hunter2")
  }))
  await catalog.stop()
  await look.close()
}

let failure: unknown
try {
  await runProof()
} catch (error) {
  failure = error
  console.error(error)
}
await model.close()
scratch.dispose()
const passed = checks.filter((each) => each.ok).length
console.log(`${passed} of ${checks.length} checks passed${failure ? ", and the run stopped early" : ""}`)
if (!options.keep) await rm(root, { recursive: true, force: true })
process.exit(failure || passed !== checks.length ? 1 : 0)
