import "./lib/scratch-git.mjs"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { DatabaseSync } from "node:sqlite"
import { delimiter, dirname, join } from "node:path"
import { promisify, parseArgs } from "node:util"
import { z } from "zod"
import { holdHostLease } from "@mako/host/base/host-idle"
import { accessModeId } from "@mako/host/contracts/access"
import type { JsonObject } from "@mako/host/contracts/json"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { hostCommand, runtimeLocation } from "@mako/host/transport/service"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { assertScratchEnvironment, scratchInstall, scratchKeychain, seedScratchHome } from "./scratch-harness-home.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

/**
 * A Fin's question leaves Needs you once the Fin goes on past it (`docs/access-and-steering.md`, "When a question
 * stops waiting"), on a real host of this checkout's build in a scratch home: a real OpenCode whose model is the
 * scripted one on this computer (no account; nothing leaves the machine). A Thread's agent starts a Fin with its own
 * `agents_start`; the Fin finishes with `agents_report`, a done question the person decides, as the person's
 * "Preview images" Fin did; the Thread's agent then writes to the Fin with `agents_send` instead of answering.
 *
 * - Asked: the Fin is done with the person's decision open (Needs you).
 * - Messaged: the message's receipt names the question it closes; once the Fin takes it, the decision is gone and the
 *   question is a quiet line of the Fin's history ("went on without an answer").
 * - Stranded: with the host down, the set-aside row is removed, the store an older build left. The next start settles
 *   it again ("repaired"), and a second start changes nothing.
 * - Around it: Mako's check-in ("Waiting for the Shiver") stays while the Fin waits on the person and ends with the
 *   Shiver's work once the message set its question aside; after each restart the Fin's row says the title its lead
 *   started it under, not its name.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-stale-asks.ts --root <empty folder> [--opencode 2.2.3]
 *     [--hold] [--keep]
 *
 * `--hold` stops after each phase with the host up, so a web desk attached to the same scratch home
 * (`<root>/desktop-env.json`, `node electron/start.mjs --web`) shows it; the run goes on once `<root>/go-<phase>`
 * exists. Build first (`npm run build:electron`).
 */
const { values } = parseArgs({ options: { root: { type: "string" }, opencode: { type: "string", default: "2.2.3" }, hold: { type: "boolean", default: false }, keep: { type: "boolean", default: false } } })
const root = values.root
if (!root) throw new Error("name an empty folder with --root")
await mkdir(root, { recursive: true })
if ((await readdir(root)).length) throw new Error(`${root} isn't empty: give the proof a folder of its own`)
const run = promisify(execFile)
const keep = values.keep || values.hold
const scratch = seedScratchHome(root, {}, { keep })
scratchKeychain(scratch.home)
const home = scratch.home
const checks: Array<{ ok: boolean; what: string }> = []
const check = <Found>(what: string, ok: boolean, detail?: Found) => {
  checks.push({ ok, what })
  console.log(ok ? `PASS ${what}` : `FAIL ${what} ${JSON.stringify(detail)?.slice(0, 800)}`)
}
const note = (what: string) => console.log(`---- ${what}`)

const QUESTION = "Which long-term home should the previews runner have?"
/** What each tool turn's call answered, by its token. */
const answers = new Map<string, string>()
// The input goes as base64: the words reach the model inside a JSON request, which would escape it.
const TOOL = /Call the Mako tool ([a-z_]+) with ([A-Za-z0-9_-]+) \(proof ([a-z0-9-]+)\)/g
const AnswerOf = z.object({ content: z.string() }).loose()
const model = await scriptedModel({
  aside: "Stale asks proof",
  reply: (text): ScriptedReply => {
    // The lead's agents_start answer echoes the Fin's brief: its report instruction is the Fin's alone.
    const lead = text.includes("single word READY")
    const tool = [...text.matchAll(TOOL)].filter((each) => !lead || each[3] !== "fin").at(-1)
    if (!tool) return { text: "OK" }
    const [, name, input, token] = tool
    const id = `call_tool_${token}`
    if (!text.includes(`"${id}"`)) return { call: { id, name: "execute", arguments: { code: `return await tools.mako.${name}(${Buffer.from(input!, "base64url").toString()})` } } }
    const at = text.lastIndexOf(`"tool_use_id":"${id}"`)
    const found = /"content":("(?:[^"\\]|\\.)*")/.exec(text.slice(at))
    if (found && !answers.has(token!)) answers.set(token!, AnswerOf.safeParse({ content: JSON.parse(found[1]!) }).data?.content ?? "")
    return { text: `done ${token}` }
  },
})
await mkdir(join(home, ".config", "opencode"), { recursive: true })
await writeFile(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", enabled_providers: ["anthropic"], provider: { anthropic: { options: { baseURL: `${model.url}/v1`, apiKey: "stale-asks-proof" } } } }, null, 2))

const project = join(home, "projects", "previews")
await mkdir(project, { recursive: true })
await writeFile(join(project, "README.md"), "A proof's project: preview images.\n")
await run("git", ["-C", project, "init", "-q", "-b", "main"], { env: { ...scratch.env } })
await run("git", ["-C", project, "add", "-A"], { env: { ...scratch.env } })
await run("git", ["-C", project, "-c", "user.name=proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "start"], { env: { ...scratch.env } })

// The host's PATH: this run's own tools and the system's, so no harness of the person's is found.
const tools = join(home, "proof-tools")
await mkdir(tools, { recursive: true })
await symlink(process.execPath, join(tools, "node"))
await symlink(join(dirname(process.execPath), "npm"), join(tools, "npm"))
await symlink(join(dirname(process.execPath), "npx"), join(tools, "npx"))
const opencodePrefix = join(home, "opencode")
const { NVM_BIN: _theirs, ...scratchEnv } = scratch.env
const installEnv: NodeJS.ProcessEnv = { ...scratchEnv, NPM_CONFIG_PREFIX: join(home, "npm"), PATH: [tools, "/usr/bin", "/bin"].join(delimiter) }
await scratchInstall("npm", ["install", "-g", "--prefix", opencodePrefix, "--allow-scripts=@opencode/cli", `@opencode/cli@${values.opencode}`], { env: installEnv })
const appEnv: NodeJS.ProcessEnv = { ...installEnv, PATH: [join(opencodePrefix, "bin"), tools, "/usr/bin", "/bin"].join(delimiter), OPENCODE_DISABLE_MODELS_FETCH: "1" }
assertScratchEnvironment(appEnv, "the stale asks proof's host")
await writeFile(join(root, "desktop-env.json"), `${JSON.stringify(appEnv, null, 2)}\n`)

// SAFETY: the electron package's main export is the path of its executable.
const electron = createRequire(import.meta.url)("electron") as string
const dataRoot = join(home, "Library", "Application Support", "mako-dev")
const socket = runtimeLocation(dataRoot).socket
const client = randomUUID()
const call = (channel: string, args: unknown[]) => invokeRuntime(socket, client, channel, args)
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (ok: () => boolean | Promise<boolean>, ms = 90_000) => {
  for (const deadline = Date.now() + ms; ; await pause(300)) {
    if (await Promise.resolve(ok()).catch(() => false)) return true
    if (Date.now() > deadline) return false
  }
}

interface Host { process: ChildProcess; release: () => Promise<void> }
let host: Host | undefined
async function startHost(): Promise<void> {
  if (!(await until(async () => !(await runtimeInfo(socket).catch(() => null)), 120_000))) throw new Error(`a host still answers on ${socket}; quit it first`)
  const env = { ...appEnv, MAKO_SCREENLESS: "1", MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: socket }
  const command = hostCommand({ executable: electron, args: [process.cwd()], env })
  const child = spawn(command.executable, command.args, { env: command.env, stdio: "ignore" })
  for (const deadline = Date.now() + 60_000; !(await runtimeInfo(socket).catch(() => null)); ) {
    if (Date.now() > deadline) throw new Error(`the host didn't start within a minute; its log is ${join(dataRoot, "logs", "host.log")}`)
    await pause(250)
  }
  const release = await holdHostLease(runtimeLocation(dataRoot).directory)
  host = { process: child, release: async () => { await release?.() } }
  await assertOwnHarnessStores(call, dataRoot)
}
const made = new Set<string>()
const DONE = new Set(["completed", "failed", "canceled", "removed"])
/** Until no conversation has a turn in flight for a few seconds running. */
async function quiet(): Promise<void> {
  let busy: string[] = []
  let since = Date.now()
  const calm = await until(async () => {
    const shots = await Promise.all([...made].map(async (id) => [id, await snapshot(id).catch(() => undefined)] as const))
    busy = shots.flatMap(([id, shot]) => (shot?.requests ?? []).filter((each) => !DONE.has(each.status)).map((each) => `${id}:${each.id}:${each.status}`))
    if (busy.length > 0) since = Date.now()
    return Date.now() - since >= 4_000
  }, 3 * 60_000)
  if (!calm) throw new Error(`turns still in flight: ${busy.join(", ")}`)
}
async function stopHost(settle = true): Promise<void> {
  if (!host) return
  if (settle) await quiet()
  const { process: child, release } = host
  host = undefined
  const exited = child.exitCode === null && child.signalCode === null ? new Promise((resolve) => child.once("exit", resolve)) : Promise.resolve()
  child.kill("SIGTERM")
  await exited
  await release()
}
/** With `--hold`, waits for `<root>/go-<phase>` with the host up, for a web desk on this home to show the phase. */
async function hold(phase: string): Promise<void> {
  if (!values.hold) return
  console.log(`HOLD ${phase}: the host is up; look at the desk, then touch ${join(root!, `go-${phase}`)}`)
  await until(() => existsSync(join(root!, `go-${phase}`)), 24 * 60 * 60_000)
}

const Child = z.object({
  thread: z.string(),
  state: z.object({ kind: z.string(), decision: z.object({ question: z.string(), on: z.string() }).loose().optional() }).loose().optional(),
  asides: z.array(z.object({ question: z.string(), words: z.string() }).loose()).optional(),
}).loose()
const Snapshot = z.object({
  threadId: z.string().optional(),
  turnWait: z.object({ description: z.string() }).loose().optional(),
  sessionId: z.string().optional(),
  requests: z.array(z.object({ id: z.string(), status: z.string() }).loose()).default([]),
  nativeAgents: z.object({ agents: z.array(z.object({ title: z.string(), child: Child.optional() }).loose()) }).loose().optional(),
}).loose()
const snapshot = async (id: string) => Snapshot.parse(await call("mako:live-snapshot", [id]))
const TITLE = "Preview images for environments + actors"
/** The title the Fin's row says, from the same roster. */
async function finTitle(lead: string, fin: string): Promise<string | undefined> {
  return (await snapshot(lead)).nativeAgents?.agents.find((agent) => agent.child?.thread === fin)?.title
}
/** What the lead's own transcript says it waits for, if anything. */
const waiting = async (lead: string) => (await snapshot(lead)).turnWait?.description
/** The Fin's entry in its lead's roster, the one the desk's Shiver card, counts and Inbox read. */
async function finEntry(lead: string, fin: string): Promise<z.infer<typeof Child> | undefined> {
  return (await snapshot(lead)).nativeAgents?.agents.flatMap((agent) => (agent.child?.thread === fin ? [agent.child] : []))[0]
}
const Started = z.object({ child: z.string(), conversation: z.string().optional() }).loose()
const Sent = z.object({ closes: z.array(z.string()).optional() }).loose()
const AsideRow = z.object({ record: z.string() }).optional()
const AsideRecord = z.object({ why: z.string() }).loose()
const Listed = z.object({ children: z.array(z.object({ child: z.string(), pendingQuestions: z.number().optional() }).loose()).optional() }).loose()

let turns = 0
async function tool(conversation: string, name: string, input: JsonObject): Promise<string> {
  const token = `t${++turns}`
  await call("mako:live-prompt", [conversation, randomUUID(), `Call the Mako tool ${name} with ${Buffer.from(JSON.stringify(input)).toString("base64url")} (proof ${token})`, []])
  if (!(await until(() => answers.has(token), 3 * 60_000))) throw new Error(`${name} never answered: ${JSON.stringify((await snapshot(conversation)).requests.slice(-2))}`)
  return answers.get(token) ?? ""
}
/** A tool's answer, the JSON after any words before it, read with its schema. */
const answerOf = <Read>(schema: z.ZodType<Read>, text: string): Read => schema.parse(JSON.parse(text.slice(text.indexOf("{")) || "{}"))

async function runProof() {
  await startHost()
  await call("mako:open-tab", [{ cwd: project }])
  const lead = randomUUID()
  const first = randomUUID()
  await call("mako:live-start", ["opencode", project, { conversationId: lead, title: "Previews lead", modeId: accessModeId("full"), initialRequest: { id: first, text: "Reply with the single word READY.", attachments: [] } }])
  made.add(lead)
  if (!(await until(async () => (await snapshot(lead)).requests.find((each) => each.id === first)?.status === "completed", 3 * 60_000))) throw new Error("the lead's first turn never finished")
  const session = (await snapshot(lead)).sessionId
  if (!session) throw new Error("the lead has no Session")

  note("ASKED: a Fin finishes with a question the person decides")
  const report = { status: "done", clientKey: "previews-done", summary: "Preview images for environments and actors are built and served by a runner on this Mac.", question: QUESTION, options: [{ label: "Cloud runner", detail: "Runs while this Mac sleeps." }, { label: "This Mac", detail: "No new service to run." }], recommended: 0, decides: "person" }
  const objective = `Build preview images for environments and actors. Call the Mako tool agents_report with ${Buffer.from(JSON.stringify(report)).toString("base64url")} (proof fin)`
  const started = answerOf(Started, await tool(lead, "agents_start", { clientKey: "previews", name: "previews", title: TITLE, harness: "opencode", place: "here", brief: { objective } }))
  const fin = started.child
  if (started.conversation) made.add(started.conversation)
  const asked = await until(async () => (await finEntry(lead, fin))?.state?.decision?.question === QUESTION, 3 * 60_000)
  check("the Fin is done with the person's decision open (Needs you)", asked, await finEntry(lead, fin))
  note(`the lead waits on: ${(await waiting(lead)) ?? "nothing"}`)
  check("its decision is the person's", (await finEntry(lead, fin))?.state?.decision?.on === "person", await finEntry(lead, fin))
  // The lead hears the report before it writes: a message that crossed the report closes nothing.
  await quiet()
  await hold("asked")

  note("MESSAGED: the lead writes to the Fin instead of answering")
  const sent = answerOf(Sent, await tool(lead, "agents_send", { to: "fin:previews", clientKey: "previews-go-on", text: "Thanks. Keep the runner on this Mac for now and write up how to move it later." }))
  check("the message's receipt names the question it closes", sent.closes?.length === 1, sent)
  const settled = await until(async () => {
    const entry = await finEntry(lead, fin)
    return !entry?.state?.decision && entry?.asides?.[0]?.question === QUESTION
  }, 3 * 60_000)
  const after = await finEntry(lead, fin)
  check("once the Fin takes it, its decision is gone from Needs you", settled && !after?.state?.decision, after)
  check("the question is a quiet line of its history: went on without an answer", after?.asides?.[0]?.words === "went on without an answer", after?.asides)
  const listed = Listed.parse(await call("mako:agents-list", [{ kind: "agent", session }, { scope: "children" }])).children?.find((row) => row.child === fin)
  check("agents_list counts no open question for it", listed !== undefined && !listed.pendingQuestions, listed)
  const ended = await until(async () => (await waiting(lead)) === undefined, 60_000)
  check("with nothing left at work, Mako's check-in ended and its line left the transcript", ended, await waiting(lead))
  check("the Fin's row says its title", (await finTitle(lead, fin)) === TITLE, await finTitle(lead, fin))
  await quiet()
  await hold("messaged")
  await stopHost()

  note("STRANDED: the store an older build left, then a start")
  const store = new DatabaseSync(join(home, ".mako", "threads.sqlite"))
  const removed = store.prepare("DELETE FROM agent_asks_aside WHERE child_thread = ?").run(fin).changes
  store.close()
  check("the set-aside row is removed, as an older build never wrote it", Number(removed) === 1, removed)
  await startHost()
  const repaired = await until(async () => {
    const entry = await finEntry(lead, fin)
    return Boolean(entry && !entry.state?.decision && entry.asides?.[0]?.question === QUESTION)
  }, 60_000)
  check("the start settles it again: no decision, a quiet line", repaired, await finEntry(lead, fin))
  const why = new DatabaseSync(join(home, ".mako", "threads.sqlite"), { readOnly: true })
  const row = AsideRow.parse(why.prepare("SELECT record FROM agent_asks_aside WHERE child_thread = ?").get(fin))
  why.close()
  check("set aside as repaired", row !== undefined && AsideRecord.parse(JSON.parse(row.record)).why === "repaired", row)
  check("after the restart the Fin's row still says its title, not its name", (await finTitle(lead, fin)) === TITLE, await finTitle(lead, fin))
  check("and no check-in came back", (await waiting(lead)) === undefined, await waiting(lead))
  await hold("repaired")
  await stopHost()

  await startHost()
  const again = await until(async () => (await finEntry(lead, fin))?.asides?.length === 1, 60_000)
  check("a second start changes nothing", again && !(await finEntry(lead, fin))?.state?.decision, await finEntry(lead, fin))
}

let failure: unknown
try {
  await runProof()
} catch (error) {
  failure = error
  console.error(error)
}
await run("grep", ["-E", "asks set aside", join(dataRoot, "logs", "host.log")]).then(({ stdout }) => console.log(stdout.split("\n").slice(-6).join("\n")), () => undefined)
await stopHost(false)
await model.close()
scratch.dispose()
const passed = checks.filter((each) => each.ok).length
console.log(`${passed} of ${checks.length} checks passed${failure ? ", and the run stopped early" : ""}`)
if (!keep) await rm(root, { recursive: true, force: true })
process.exit(failure || passed !== checks.length ? 1 : 0)
