import "./lib/scratch-git.mjs"
import { execFile, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { appendFileSync } from "node:fs"
import { mkdir, readdir, symlink, writeFile } from "node:fs/promises"
import { delimiter, dirname, join } from "node:path"
import { parseArgs, promisify } from "node:util"
import { z } from "zod"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { runtimeLocation } from "@mako/host/transport/service"
import { assertScratchEnvironment, scratchInstall, scratchKeychain, seedScratchHome } from "./scratch-harness-home.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

/**
 * An automation's run that starts Fins and waits on them, in the real desktop app on a scratch home: its run stays at
 * work, its Thread unarchived and in the rail, until the turn its Fins' reports wake ends it (`automationThreadOf`,
 * `Agents.waitingOn`). Before, the run read as done when its first turn ended; the run's Thread, opened and left, was
 * archived (`archiveOnceRead`), and the rail showed it only while a Fin's report had it at work.
 *
 * OpenCode runs every turn against the scripted model on this computer (no account; nothing leaves the machine). The
 * run's turn starts two Fins with `agents_start`, arms a wait on both and ends; each Fin streams its answer slowly (about
 * one and two and a half minutes); each report wakes the run, which ends for good once both are in. Every two seconds
 * the run's status, the Thread's archive mark and its turns are written to `<root>/timeline.jsonl`.
 *
 *   npm run build:electron && npx tsx --tsconfig tsconfig.scripts.json scripts/prove-automation-run-fins.ts --root <empty folder> [--port 22923]
 *
 * The desktop app opens on the scratch home (`node electron/start.mjs`, the `dev` profile), so the rail can be watched
 * and recorded while it runs. It leaves the app open at the end until `<root>/go` exists.
 */
const { values } = parseArgs({ options: { root: { type: "string" }, opencode: { type: "string", default: "2.2.3" }, port: { type: "string", default: "22923" }, finA: { type: "string", default: "60" }, finB: { type: "string", default: "170" } } })
const root = values.root
if (!root) throw new Error("name an empty folder with --root")
await mkdir(root, { recursive: true })
if ((await readdir(root)).length) throw new Error(`${root} isn't empty: give the proof a folder of its own`)
const run = promisify(execFile)
const scratch = seedScratchHome(root, {}, { keep: true })
scratchKeychain(scratch.home)
const home = scratch.home
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`)

/** Words a turn of each kind is known by, and what each Fin streams, slowly, as its answer. */
const RUN_MARK = "PROOF-RUN-WITH-FINS"
const FINS = [
  { name: "fin-a", done: "FINA-DONE", seconds: Number(values.finA) },
  { name: "fin-b", done: "FINB-DONE", seconds: Number(values.finB) },
] as const
const WORDS = 30
/** A slow answer: `WORDS` words, the whole over `seconds`, ending in `done`. */
const slowly = (seconds: number, done: string): ScriptedReply => ({ text: `${"working ".repeat(WORDS - 1)}${done}`, pace: Math.round((seconds * 1000) / WORDS) })

const CALLS = [
  ...FINS.map((fin) => ({ id: `call_tool_start_${fin.name.replace("-", "_")}`, code: `return await tools.mako.agents_start(${JSON.stringify({ clientKey: `${fin.name}-start`, name: fin.name, harness: "opencode", place: "here", brief: { objective: `Fix the ${fin.name} bump.` } })})` })),
  { id: "call_tool_wait_fins", code: `return await tools.mako.wait(${JSON.stringify({ clientKey: "both-fins", description: "Waiting on fin-a and fin-b", on: FINS.map((fin) => ({ fin: fin.name })), returnWhen: "all" })})` },
]
const model = await scriptedModel({
  aside: "Automation run with Fins proof",
  reply: (text): ScriptedReply => {
    const fin = FINS.find((each) => text.includes(`You're fin:${each.name}`))
    if (fin) return text.includes(fin.done) ? { text: `Done: ${fin.done}` } : slowly(fin.seconds, fin.done)
    if (!text.includes(RUN_MARK)) return { text: "OK" }
    const next = CALLS.find((call) => !text.includes(`"${call.id}"`))
    if (next) return { call: { id: next.id, name: "execute", arguments: { code: next.code } } }
    const heard = FINS.filter((each) => text.includes(each.done))
    if (heard.length === FINS.length) return { text: "Both Fins are done: fin-a and fin-b fixed their bumps. RUN-COMPLETE" }
    return { text: heard.length ? `Heard ${heard.map((each) => each.name).join(", ")}; still waiting on the rest.` : "Started fin-a and fin-b; waiting on both." }
  },
})
await mkdir(join(home, ".config", "opencode"), { recursive: true })
await writeFile(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", enabled_providers: ["anthropic"], provider: { anthropic: { options: { baseURL: `${model.url}/v1`, apiKey: "automation-run-proof" } } } }, null, 2))

const project = join(home, "projects", "bumps")
await mkdir(join(project, ".mako"), { recursive: true })
await writeFile(join(project, "README.md"), "A proof's project.\n")
const ID = "fix-bumps"
await writeFile(join(project, ".mako", "automations.json"), JSON.stringify({ version: 2, automations: [{
  id: ID, name: "Fix red bumps", prompt: { objective: `${RUN_MARK}: start one Fin per red bump and wait for them.` },
  start: { harness: "opencode", access: "full", place: "here" }, triggers: [{ kind: "manual" }], limits: { overlap: "skip", timeoutMin: 2 },
}] }, null, 2))
await run("git", ["-C", project, "init", "-q", "-b", "main"], { env: { ...scratch.env } })
await run("git", ["-C", project, "add", "-A"], { env: { ...scratch.env } })
await run("git", ["-C", project, "-c", "user.name=proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "start"], { env: { ...scratch.env } })

const tools = join(home, "proof-tools")
await mkdir(tools, { recursive: true })
await symlink(process.execPath, join(tools, "node"))
await symlink(join(dirname(process.execPath), "npm"), join(tools, "npm"))
await symlink(join(dirname(process.execPath), "npx"), join(tools, "npx"))
const opencodePrefix = join(home, "opencode")
const { NVM_BIN: _theirs, ...scratchEnv } = scratch.env
const installEnv: NodeJS.ProcessEnv = { ...scratchEnv, NPM_CONFIG_PREFIX: join(home, "npm"), PATH: [tools, "/usr/bin", "/bin"].join(delimiter) }
await scratchInstall("npm", ["install", "-g", "--prefix", opencodePrefix, "--allow-scripts=@opencode/cli", `@opencode/cli@${values.opencode}`], { env: installEnv })
const appEnv: NodeJS.ProcessEnv = { ...installEnv, PATH: [join(opencodePrefix, "bin"), tools, "/usr/bin", "/bin"].join(delimiter), OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_BIN_PATH: join(opencodePrefix, "bin", "opencode"), PORT: values.port }
assertScratchEnvironment(appEnv, "the automation run proof's desktop app")
await writeFile(join(root, "desktop-env.json"), `${JSON.stringify(appEnv, null, 2)}\n`)

// The desktop app on the scratch home: its own dev host (this build) and a window on it.
const dataRoot = join(home, "Library", "Application Support", "mako-dev")
const socket = runtimeLocation(dataRoot).socket
const app = spawn(process.execPath, ["electron/start.mjs"], { cwd: process.cwd(), env: { ...appEnv, MAKO_PROFILE: "dev" }, stdio: ["ignore", "inherit", "inherit"] })
for (const deadline = Date.now() + 180_000; !(await runtimeInfo(socket).catch(() => null)); await pause(500))
  if (Date.now() > deadline) throw new Error(`the host didn't start; its log is ${join(dataRoot, "logs", "host.log")}`)
log(`HOST up on ${socket}; the desk is on http://127.0.0.1:${values.port}`)
const client = randomUUID()
const call = (channel: string, args: unknown[]) => invokeRuntime(socket, client, channel, args)

const View = z.object({ definition: z.object({ id: z.string() }).loose(), fingerprint: z.string().optional() }).loose()
const Reading = z.object({ projects: z.array(z.object({ automations: z.array(View) }).loose()) }).loose().transform((each) => ({ automations: each.projects.flatMap((one) => one.automations) }))
const Run = z.object({ occurrence: z.string(), status: z.string(), archived: z.boolean().optional(), thread: z.object({ conversation: z.string() }).loose().optional(), result: z.object({ summary: z.string() }).loose().optional() }).loose()
const reading = Reading.parse(await call("mako:automations-read", [project]))
const view = reading.automations.find((each) => each.definition.id === ID)
if (!view) throw new Error(`the host doesn't read ${ID}: ${JSON.stringify(reading).slice(0, 400)}`)
log(`enabled: ${JSON.stringify(await call("mako:automations-enabled", [project, ID, true, view.fingerprint]))}`)
const fresh = Reading.parse(await call("mako:automations-read", [project])).automations.find((each) => each.definition.id === ID)
const started = await call("mako:automations-run-now", [project, ID, `proof-${Date.now()}`, fresh?.fingerprint])
log(`run now: ${JSON.stringify(started).slice(0, 300)}`)
const Started = z.object({ run: Run }).loose()
const occurrence = Started.parse(started).run.occurrence

const Runs = z.array(Run)
const runs = async () => Runs.parse(await call("mako:automations-runs", [project, ID]))
const Archives = z.object({ keys: z.array(z.string()) }).loose()
const Snapshot = z.object({ requests: z.array(z.object({ id: z.string(), status: z.string() }).loose()).default([]) }).loose()
const timeline = join(root, "timeline.jsonl")
const checks: Array<{ ok: boolean; what: string }> = []
const check = (what: string, ok: boolean) => {
  checks.push({ ok, what })
  log(`${ok ? "PASS" : "FAIL"} ${what}`)
}

let conversation: string | undefined
let archivedWhileWorking = 0
let ended: z.infer<typeof Run> | undefined
const startedAt = Date.now()
let endedAfterMs = 0
for (const deadline = Date.now() + 10 * 60_000; Date.now() < deadline; await pause(2000)) {
  const now = (await runs()).find((each) => each.occurrence === occurrence)
  conversation ??= now?.thread?.conversation
  const archives = Archives.safeParse(await call("mako:thread-archives", []).catch(() => ({ keys: [] })))
  const archived = Boolean(conversation && archives.success && archives.data.keys.includes(`live:${conversation}`))
  const turns = conversation ? Snapshot.parse(await call("mako:live-snapshot", [conversation]).catch(() => ({}))).requests.map((each) => each.status) : []
  const line = { at: new Date().toISOString(), status: now?.status, archived, runArchived: now?.archived ?? false, turns }
  appendFileSync(timeline, `${JSON.stringify(line)}\n`)
  log(`run ${now?.status} archived=${archived} turns=${turns.join(",")}`)
  if (now?.status === "completed" || now?.status === "failed") {
    ended = now
    endedAfterMs = Date.now() - startedAt
    break
  }
  if (archived) archivedWhileWorking += 1
}
const slowest = Math.max(...FINS.map((fin) => fin.seconds)) * 1000
check(`the run stayed at work (fired) until its slowest Fin was done (${Math.round(endedAfterMs / 1000)} s; that Fin streams for ${slowest / 1000} s)`, ended !== undefined && endedAfterMs >= slowest * 0.9)
check("its Thread was never archived while it worked", archivedWhileWorking === 0)
check("its result is the last turn's: both Fins done", ended?.result?.summary.includes("RUN-COMPLETE") === true)
check(`past its 2-minute timeout it wasn't stopped while it waited (${Math.round(endedAfterMs / 1000)} s)`, ended?.status === "completed" && endedAfterMs > 2 * 60_000)
log(`${checks.filter((each) => each.ok).length} of ${checks.length} checks passed; timeline in ${timeline}`)
log(`the app stays open: touch ${join(root, "go")} to quit it`)
for (;;) {
  if ((await readdir(root)).includes("go")) break
  await pause(1000)
}
app.kill("SIGTERM")
await model.close?.()
process.exit(checks.every((each) => each.ok) ? 0 : 1)
