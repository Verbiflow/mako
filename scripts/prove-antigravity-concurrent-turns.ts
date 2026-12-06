// Two Antigravity Threads at once on one account, proven on the real agy against the scripted Gemini endpoint in a
// scratch home: no Google account and no real key is used.
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-antigravity-concurrent-turns.ts [--agy <agy>] [--keep]
//
// Without `--agy` (or `MAKO_AGY`), Mako's pinned build for this machine is downloaded into the scratch folder, checked
// against its sha256. Each process is launched through Mako's own Antigravity launch (`antigravityAcp.launch`), which
// picks the app data dir it runs in (`claimAgyRunDirectory`). agy 1.5.22 resumes, as each process starts, every
// conversation its app data dir's summaries say was running: before, a second Thread's agy on the account's folder
// called the model for the first's running turn unasked ("All your background tasks have been stopped due to server
// restart") and wrote its notice and reply into the first's conversation. What it proves:
//
// 1. While A's turn streams, B starts on the same account in a folder of its own and runs a turn, and a warm-up
//    (`warmup`, a start's prefetch: `initialize` alone) starts too: the model hears nothing of A's but A's own request,
//    nothing mentions a restart, and A's conversation holds only A's steps.
// 2. A conversation whose agy is killed mid-turn: another Thread's launch on the account doesn't resume it; its own
//    launch reopening it (`resume`) runs in the folder it ran in, where agy resumes it on its own, as it did before.
import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { memorySecrets } from "@mako/host/base/secrets"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { antigravityAccounts } from "@mako/host/harnesses/antigravity/accounts"
import { PinnedBuilds } from "@mako/host/harnesses/pinned-builds"
import { AGY_CLI_DATA, AGY_KEY_DATA, AGY_RUNS } from "@mako/sessions"
import type { JsonObject } from "@mako/host/contracts/json"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

const { values } = parseArgs({ options: { agy: { type: "string" }, keep: { type: "boolean", default: false } } })
const root = await mkdtemp(join(tmpdir(), "mako agy concurrent "))
const KEY = "mako-proof-key-concurrent"
const SLOW = Array.from({ length: 24 }, (_, at) => `word${at}`).join(" ")

async function agyBuild(): Promise<{ executable: string; builds?: string }> {
  const named = values.agy ?? process.env.MAKO_AGY
  if (named) return { executable: named, ...existsSync(join(dirname(named), "build.json")) && { builds: dirname(dirname(dirname(named))) } }
  const builds = new PinnedBuilds({ root: join(root, "builds") })
  // A download of the archive the manifest names into the scratch folder, held to its sha256: no installer runs.
  const harness = "antigravity"
  const placed = await builds.install(harness)
  console.log(`  Mako's pinned agy ${placed.version} for this machine: ${placed.executable}`)
  return { executable: placed.executable, builds: builds.root }
}

const Response = z.object({ id: z.number(), result: z.unknown().optional(), error: z.object({ message: z.string() }).loose().optional() }).loose()
const Request = z.object({ id: z.union([z.number(), z.string()]), method: z.string() }).loose()
const SessionId = z.object({ sessionId: z.string() })
const PromptReply = z.object({ stopReason: z.string() })
const StepTypes = z.array(z.object({ step_type: z.number() }))

/** One `agy acp` process as Mako launches it, driven over ACP; `ended` is told when it exits, as Mako's driver tells it. */
async function agyAcp(agy: string, env: NodeJS.ProcessEnv, cwd: string, options: { resume?: string; warmup?: boolean } = {}) {
  const launch = await antigravityAcp.launch({ appPath: process.cwd(), execPath: process.execPath, cwd, env, routesCalls: false, ...options })
  assert.ok(launch, "the launch")
  const launchEnv = { ...env }
  launch.configureEnvironment(launchEnv)
  const directory = launch.args[launch.args.indexOf("--app-data-dir") + 1]!
  const child = spawn(agy, launch.args, { cwd, env: launchEnv, stdio: ["pipe", "pipe", "pipe"] })
  child.once("close", () => launch.ended?.())
  let stderr = ""
  child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-8_000) })
  const pending = new Map<number, PromiseWithResolvers<unknown>>()
  let next = 0
  const send = (message: JsonObject) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message: unknown
    try { message = JSON.parse(line) } catch { return }
    const request = Request.safeParse(message).data
    // SAFETY: a parsed JSON-RPC request is an object: `Request` took it as one.
    if (request && !("result" in (message as object))) {
      if (request.method === "session/request_permission") return void send({ id: request.id, result: { outcome: { outcome: "cancelled" } } })
      return void send({ id: request.id, error: { code: -32601, message: "This proof answers no request" } })
    }
    const response = Response.safeParse(message).data
    const waiting = response && pending.get(response.id)
    if (!waiting || !response) return
    pending.delete(response.id)
    if (response.error) waiting.reject(new Error(response.error.message))
    else waiting.resolve(response.result)
  })
  const call = (method: string, params: JsonObject) => {
    const id = ++next
    const waiting = Promise.withResolvers<unknown>()
    pending.set(id, waiting)
    send({ id, method, params })
    const timer = setTimeout(() => waiting.reject(new Error(`${method} unanswered after 120 s; agy said: ${stderr.slice(-2_000)}`)), 120_000)
    return waiting.promise.finally(() => clearTimeout(timer))
  }
  await call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
  if (launch.authenticateWith) await call("authenticate", { methodId: launch.authenticateWith })
  const exited = new Promise((resolve) => child.once("exit", resolve))
  return {
    directory,
    call,
    newSession: async () => SessionId.parse(await call("session/new", { cwd, mcpServers: [] })).sessionId,
    prompt: (sessionId: string, text: string) => call("session/prompt", { sessionId, prompt: [{ type: "text", text }] }),
    async close() {
      child.stdin.end()
      if (child.exitCode !== null || child.signalCode !== null) return
      child.kill()
      await exited
    },
    /** As a crash takes it: the front and its per-session workers, at once. */
    async kill() {
      const workers = execFileSync("pgrep", ["-P", String(child.pid)], { encoding: "utf8" }).split("\n").filter(Boolean).map(Number)
      for (const pid of [child.pid!, ...workers]) try { process.kill(pid, "SIGKILL") } catch { /* Gone already. */ }
      await exited
    },
  }
}

/** The step types of a conversation's database, in order. */
function steps(gemini: string, id: string): number[] {
  const db = new DatabaseSync(join(gemini, AGY_CLI_DATA, "conversations", `${id}.db`), { readOnly: true })
  try {
    return StepTypes.parse(db.prepare("SELECT step_type FROM steps ORDER BY idx").all()).map((row) => row.step_type)
  } finally { db.close() }
}

/** agy's message step that opens a run of its own: the restart notice among them. */
const NOTICE_STEP = 101

try {
  const { executable: agy, builds } = await agyBuild()
  const home = join(root, "home")
  const project = join(root, "project")
  await mkdir(home, { recursive: true })
  await mkdir(project, { recursive: true })
  const gemini = join(home, ".gemini")

  // Each conversation request's body, by the conversation it names (`brain/<id>` in its workspace paths).
  const heard: { conversation: string | undefined; body: string }[] = []
  const slow = new Set<string>()
  const model = await scriptedModel({
    reply: (body): ScriptedReply => {
      const conversation = /brain\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})/.exec(body)?.[1]
      heard.push({ conversation, body })
      // The first request of a conversation started slow streams for long enough to start others meanwhile.
      if (conversation && slow.has(conversation) && heard.filter((each) => each.conversation === conversation).length === 1) return { text: SLOW, pace: 1_000 }
      return { text: /server restart/.test(body) ? "Picked up after the restart." : "Done." }
    },
    aside: "A title",
  })
  const of = (conversation: string) => heard.filter((each) => each.conversation === conversation)
  const restarts = (conversation: string) => of(conversation).filter((each) => /server restart/.test(each.body)).length

  const base: NodeJS.ProcessEnv = {
    PATH: `${dirname(agy)}${delimiter}/usr/bin${delimiter}/bin`, AGY_CLI_DISABLE_AUTO_UPDATE: "true", AGY_ACP_FORCE_FILE_STORAGE: "1",
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), GOOGLE_GEMINI_BASE_URL: model.url,
    ...builds && { MAKO_HARNESS_BUILDS: builds },
  }
  // The default account on a key in the environment, in Mako's folder for keys, its conversations the shared store's.
  const saved = { HOME: process.env.HOME, PATH: process.env.PATH }
  Object.assign(process.env, { HOME: home, PATH: base.PATH })
  const accounts = antigravityAccounts(new AccountRoot(join(root, "mako", "accounts")), memorySecrets())
  const env = await accounts.accountEnv("default", { ...base, GEMINI_API_KEY: KEY })
  Object.assign(process.env, saved)
  const beside = (directory: string) => directory.startsWith(`${AGY_RUNS}/${AGY_KEY_DATA}/`)

  // ── 1. A's turn streams while B and a warm-up start on the same account.
  const a = await agyAcp(agy, env, project)
  const A = await a.newSession()
  slow.add(A)
  const turn = a.prompt(A, "Do the slow thing.")
  await delay(5_000)
  assert.equal(of(A).length, 1, "A's turn is under way")
  const b = await agyAcp(agy, env, project)
  assert.notEqual(b.directory, a.directory, "B runs in a folder A doesn't")
  assert.ok(beside(b.directory), `B's folder is one of Mako's beside the account's: ${b.directory}`)
  const B = await b.newSession()
  await b.prompt(B, "Hello from B.")
  const warm = await agyAcp(agy, env, project, { warmup: true })
  assert.equal(warm.directory, `${AGY_RUNS}/${AGY_KEY_DATA}/idle`)
  await delay(4_000)
  await warm.close()
  const reply = PromptReply.parse(await turn)
  assert.equal(reply.stopReason, "end_turn", "A's turn ended as it would alone")
  assert.equal(of(A).length, 1, `the model heard A's conversation only from A: ${of(A).length} request(s)`)
  assert.equal(restarts(A), 0, "nothing told A's model of a restart")
  assert.equal(of(B).length, 1, "B ran its own turn")
  const aSteps = steps(gemini, A)
  assert.ok(!aSteps.includes(NOTICE_STEP), `A's conversation holds no notice of another process: ${aSteps.join(",")}`)
  await a.close()
  await b.close()
  console.log(`  1. A in ${a.directory}, B in ${b.directory}, a warm-up in ${warm.directory}: A's model heard A once, no restart notice; A's steps ${aSteps.join(",")}`)

  // ── 2. A crash: E is killed mid-turn. F, another Thread, starts: E isn't resumed. E's own reopen resumes it, where it ran.
  const e = await agyAcp(agy, env, project)
  const E = await e.newSession()
  slow.add(E)
  void e.prompt(E, "Do the slow thing again.").catch(() => undefined)
  await delay(4_000)
  await e.kill()
  const killedAt = of(E).length
  const f = await agyAcp(agy, env, project)
  const F = await f.newSession()
  await f.prompt(F, "Hello from F.")
  await delay(4_000)
  assert.notEqual(f.directory, e.directory, "F runs apart from the folder E's turn was cut off in")
  assert.equal(of(E).length, killedAt, "F's agy made no request for E's conversation")
  const g = await agyAcp(agy, env, project, { resume: E })
  assert.equal(g.directory, e.directory, "E's reopen runs in the folder E ran in")
  await g.call("session/load", { sessionId: E, cwd: project, mcpServers: [] })
  for (let waited = 0; !restarts(E) && waited < 20_000; waited += 250) await delay(250)
  assert.ok(restarts(E) >= 1, "agy resumed E on its own, telling its model of the restart, as it did before")
  await f.close()
  await g.close()
  console.log(`  2. E killed mid-turn in ${e.directory}; F in ${f.directory} left it alone; E's reopen in ${g.directory} resumed it (${restarts(E)} request(s) with the restart notice)`)
  await model.close()
  console.log("PASS: a second Antigravity Thread on one account never takes the first's running turn, and a killed one is resumed by its own reopen")
} finally {
  if (values.keep) console.log(`kept: ${root}`)
  else await rm(root, { recursive: true, force: true })
}
