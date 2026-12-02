import "./lib/scratch-git.mjs"
import { execFile, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { delimiter, dirname, join } from "node:path"
import { promisify, parseArgs } from "node:util"
import { z } from "zod"
import { holdHostLease } from "@mako/host/base/host-idle"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { hostCommand, runtimeLocation } from "@mako/host/transport/service"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { assertScratchEnvironment, scratchInstall, scratchKeychain, seedScratchHome } from "./scratch-harness-home.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

/**
 * Move into Apex and Remove from Apex on a real host of this checkout's build, in a scratch home: a real OpenCode, its
 * model the scripted one on this computer (no account; nothing leaves the machine), every step by the host calls the
 * app makes (`mako:apex-gather`, `mako:apex-release`), and what each Apex hears read from its own model's requests.
 *
 * - A Thread moves into a deliberate Apex in its project with no question; the Apex hears who joined; the Thread
 *   lists under the Apex, never as a Thread of its own; its next turn reports to the Apex, which hears its words.
 * - Removed, it's a Thread of its own again, the Apex hears it left, and its next turn reaches the Apex no more.
 * - A Thread of another project stays out until confirmed, then moves in, and its Apex hears where it works.
 * - A Thread that leads a Fin without a profile takes a Thread dropped on it the same way.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-apex-adopt.ts --root <empty folder> [--opencode 2.2.3] [--keep]
 *
 * Build first (`npm run build:electron`): the host runs from `dist-electron` and `packages/host/dist`.
 */
const { values } = parseArgs({ options: { root: { type: "string" }, opencode: { type: "string", default: "2.2.3" }, keep: { type: "boolean", default: false } } })
const root = values.root
if (!root) throw new Error("name an empty folder with --root")
await mkdir(root, { recursive: true })
if ((await readdir(root)).length) throw new Error(`${root} isn't empty: give the proof a folder of its own`)
const run = promisify(execFile)
const scratch = seedScratchHome(root, {}, { keep: values.keep })
scratchKeychain(scratch.home)
const home = scratch.home
const checks: Array<{ ok: boolean; what: string }> = []
/** `detail`: what was found instead, said only when it failed. */
const check = <Found>(what: string, ok: boolean, detail?: Found) => {
  checks.push({ ok, what })
  console.log(ok ? `PASS ${what}` : `FAIL ${what} ${JSON.stringify(detail)?.slice(0, 600)}`)
}

const tag = randomUUID().slice(0, 6).toUpperCase()
const word = (name: string) => `${name}${tag}`
/** Every request the model was asked, whole, in order: each conversation's history comes with it. */
const heard: string[] = []
const model = await scriptedModel({
  aside: "Apex adopt proof",
  reply: (text): ScriptedReply => {
    heard.push(text)
    const asked = [...text.matchAll(/Reply with the single word ([A-Z0-9]+)\./g)].at(-1)
    return { text: asked?.[1] ?? "OK" }
  },
})
await mkdir(join(home, ".config", "opencode"), { recursive: true })
await writeFile(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", enabled_providers: ["anthropic"], provider: { anthropic: { options: { baseURL: `${model.url}/v1`, apiKey: "adopt-proof" } } } }, null, 2))

async function project(name: string): Promise<string> {
  const folder = join(home, "projects", name)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, "README.md"), `${name}, a proof's project.\n`)
  await run("git", ["-C", folder, "init", "-q", "-b", "main"], { env: { ...scratch.env } })
  await run("git", ["-C", folder, "add", "-A"], { env: { ...scratch.env } })
  await run("git", ["-C", folder, "-c", "user.name=proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "start"], { env: { ...scratch.env } })
  return folder
}
const app = await project("storefront")
const other = await project("billing")

// The host's PATH: this run's own tools and the system's, so no harness of the person's is found.
const tools = join(home, "proof-tools")
await mkdir(tools, { recursive: true })
await symlink(process.execPath, join(tools, "node"))
await symlink(join(dirname(process.execPath), "npm"), join(tools, "npm"))
const opencodePrefix = join(home, "opencode")
const { NVM_BIN: _theirs, ...scratchEnv } = scratch.env
const installEnv: NodeJS.ProcessEnv = { ...scratchEnv, NPM_CONFIG_PREFIX: join(home, "npm"), PATH: [tools, "/usr/bin", "/bin"].join(delimiter) }
await scratchInstall("npm", ["install", "-g", "--prefix", opencodePrefix, "--allow-scripts=@opencode/cli", `@opencode/cli@${values.opencode}`], { env: installEnv })
const hostEnv: NodeJS.ProcessEnv = { ...installEnv, PATH: [join(opencodePrefix, "bin"), tools, "/usr/bin", "/bin"].join(delimiter), MAKO_SCREENLESS: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
assertScratchEnvironment(hostEnv, "the adopt proof's host")

// SAFETY: the electron package's main export is the path of its executable.
const electron = createRequire(import.meta.url)("electron") as string
const dataRoot = join(home, "Library", "Application Support", "mako-adopt-proof", "profile")
const command = hostCommand({ executable: electron, args: [process.cwd()], env: { ...hostEnv, MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: runtimeLocation(dataRoot).socket } })
const host = spawn(command.executable, command.args, { env: command.env, stdio: "ignore" })
for (const deadline = Date.now() + 60_000; !(await runtimeInfo(runtimeLocation(dataRoot).socket).catch(() => null)); ) {
  if (Date.now() > deadline) throw new Error(`the host didn't start within a minute; its log is ${join(dataRoot, "logs", "host.log")}`)
  await new Promise((resolve) => setTimeout(resolve, 250))
}
const release = await holdHostLease(runtimeLocation(dataRoot).directory)
const client = randomUUID()
const call = (channel: string, args: unknown[]) => invokeRuntime(runtimeLocation(dataRoot).socket, client, channel, args)
await assertOwnHarnessStores(call, dataRoot)

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (ok: () => boolean | Promise<boolean>, ms = 90_000) => {
  for (const deadline = Date.now() + ms; ; await pause(300)) {
    if (await Promise.resolve(ok()).catch(() => false)) return true
    if (Date.now() > deadline) return false
  }
}
const Snapshot = z.object({
  threadId: z.string().optional(),
  sessionId: z.string().optional(),
  requests: z.array(z.object({ id: z.string(), status: z.string() }).loose()).default([]),
  nativeAgents: z.object({ agents: z.array(z.object({ child: z.object({ thread: z.string(), origin: z.string() }).loose().optional() }).loose()) }).loose().optional(),
}).loose()
const snapshot = async (id: string) => Snapshot.parse(await call("mako:live-snapshot", [id]))
interface Started { conversation: string; thread: string; session: string; word: string }

async function start(folder: string, name: string): Promise<Started> {
  const conversation = randomUUID()
  const request = randomUUID()
  const said = word(name)
  await call("mako:live-start", ["opencode", folder, { conversationId: conversation, title: `${name.toLowerCase()} proof`, initialRequest: { id: request, text: `Reply with the single word ${said}.`, attachments: [] } }])
  for (const deadline = Date.now() + 3 * 60_000; ; await pause(300)) {
    const shot = await snapshot(conversation)
    const status = shot.requests.find((each) => each.id === request)?.status
    if (status === "completed" && shot.threadId && shot.sessionId) return { conversation, thread: shot.threadId, session: shot.sessionId, word: said }
    if (status === "failed" || Date.now() > deadline) throw new Error(`${name} didn't start: ${JSON.stringify(shot.requests)}`)
  }
}
/** A turn the person sends, finished. */
async function prompt(to: Started, name: string): Promise<string> {
  const request = randomUUID()
  const said = word(name)
  await call("mako:live-prompt", [to.conversation, request, `Reply with the single word ${said}.`, []])
  const done = await until(async () => (await snapshot(to.conversation)).requests.find((each) => each.id === request)?.status === "completed", 3 * 60_000)
  if (!done) throw new Error(`${name} never finished`)
  return said
}
/** What the Apex's own model was asked: the requests whose history carries its first word. */
const apexHeard = (apex: Started) => heard.filter((text) => text.includes(apex.word))
const fins = async (apex: Started) => ((await snapshot(apex.conversation)).nativeAgents?.agents ?? []).flatMap((agent) => (agent.child ? [agent.child.thread] : []))
const ThreadRefs = z.object({ threads: z.array(z.object({ threadId: z.string().optional(), parent: z.unknown().optional() }).loose()) }).loose()
/** Whether the host's list has the Thread as a row of its own (no parent), under an Apex (a parent), or not at all. */
const listedAs = async (thread: string) => {
  const refs = ThreadRefs.parse(await call("mako:threads", [])).threads.filter((ref) => ref.threadId === thread)
  return refs.length === 0 ? "absent" : refs.every((ref) => ref.parent !== undefined) ? "fin" : "thread"
}
const Gathered = z.object({ moved: z.array(z.object({ thread: z.string(), name: z.string() }).loose()).optional(), stayed: z.array(z.object({ refused: z.string(), why: z.string(), confirmable: z.boolean().optional() }).loose()).optional(), refused: z.string().optional(), why: z.string().optional() }).loose()
const Promoted = z.object({ apex: z.object({ thread: z.string() }).loose() }).loose()
const Start = z.object({ child: z.string().optional() }).loose()
const Released = z.object({ released: z.object({ thread: z.string(), apex: z.string() }).loose().optional(), refused: z.string().optional(), why: z.string().optional() }).loose()

async function runProof() {
  await call("mako:open-tab", [{ cwd: app }])
  const apex = await start(app, "APEX")
  const promoted = Promoted.safeParse(await call("mako:apex-promote", [apex.conversation, { name: "Storefront", description: "The storefront's checkout and cart." }]))
  check("a Thread is made a deliberate Apex", promoted.success && promoted.data.apex.thread === apex.thread, promoted)
  const thread = await start(app, "THREAD")
  check("the Thread is a row of its own before", (await listedAs(thread.thread)) === "thread", await listedAs(thread.thread))

  // Move into Apex, as a drop on its row asks: in its project, at the same access, no question.
  const told = apexHeard(apex).length
  const gathered = Gathered.parse(await call("mako:apex-gather", [apex.thread, [thread.thread]]))
  check("dropped in its own project, it moves in without a question", gathered.moved?.length === 1 && !gathered.stayed?.length, gathered)
  check("the Apex's roster has it as an attached Fin", await until(async () => (await fins(apex)).includes(thread.thread), 30_000), await fins(apex))
  check("the host lists it under the Apex, never as a Thread of its own", await until(async () => (await listedAs(thread.thread)) !== "thread", 30_000), await listedAs(thread.thread))
  check("the Apex hears who joined, once", await until(() => apexHeard(apex).slice(told).some((text) => text.includes("joined your Shiver") && text.includes("thread proof"))), apexHeard(apex).at(-1)?.slice(-800))
  const joinedNotes = (text: string) => text.split("joined your Shiver").length - 1

  // Its next turn reports to the Apex.
  const before = apexHeard(apex).length
  const reported = await prompt(thread, "REPORT")
  check("the Fin's turn wakes the Apex with its words", await until(() => apexHeard(apex).slice(before).some((text) => text.includes(reported))), apexHeard(apex).at(-1)?.slice(-1200))
  check("and the joined note was said once", joinedNotes(apexHeard(apex).at(-1) ?? "") === 1, joinedNotes(apexHeard(apex).at(-1) ?? ""))

  // Remove from Apex: back in the list, the Apex told, its turns its own.
  const left = apexHeard(apex).length
  const released = Released.parse(await call("mako:apex-release", [thread.thread]))
  check("Remove from Apex takes it out", released.released?.thread === thread.thread && released.released.apex === apex.thread, released)
  check("the Apex's roster no longer has it", await until(async () => !(await fins(apex)).includes(thread.thread), 30_000), await fins(apex))
  check("the host lists it as a Thread of its own again", await until(async () => (await listedAs(thread.thread)) === "thread", 30_000), await listedAs(thread.thread))
  check("the Apex hears it left", await until(() => apexHeard(apex).slice(left).some((text) => text.includes("left your Shiver"))), apexHeard(apex).at(-1)?.slice(-800))
  const twice = Released.parse(await call("mako:apex-release", [thread.thread]))
  check("taken out twice, the second finds no Fin", twice.refused === "not-fin", twice)
  const quiet = apexHeard(apex).length
  const after = await prompt(thread, "AFTER")
  await pause(15_000)
  check("its next turn no longer reaches the Apex", !apexHeard(apex).slice(quiet).some((text) => text.includes(after)), apexHeard(apex).slice(quiet).length)
  // Moved in again, it's news again: the note isn't the first one's repeat.
  const again = apexHeard(apex).length
  check("moved in again, it moves", Gathered.parse(await call("mako:apex-gather", [apex.thread, [thread.thread]])).moved?.length === 1)
  check("and the Apex hears it joined again", await until(() => apexHeard(apex).slice(again).some((text) => joinedNotes(text) >= 2)), apexHeard(apex).at(-1)?.slice(-800))

  // Another project: it stays out until the person confirms, then moves in, and the Apex hears where it works.
  const across = await start(other, "ACROSS")
  const asked = Gathered.parse(await call("mako:apex-gather", [apex.thread, [across.thread]]))
  check("a Thread of another project waits for the person", asked.stayed?.[0]?.refused === "other-folder" && asked.stayed[0].confirmable === true && !asked.moved?.length, asked)
  const elsewhere = apexHeard(apex).length
  const confirmed = Gathered.parse(await call("mako:apex-gather", [apex.thread, [across.thread], true]))
  check("confirmed, it moves in", confirmed.moved?.length === 1, confirmed)
  check("the Apex hears it works in another project", await until(() => apexHeard(apex).slice(elsewhere).some((text) => text.includes("works in billing, another project"))), apexHeard(apex).at(-1)?.slice(-800))

  // A Thread that leads a Fin, without a profile: a drop on it moves a Thread in the same way.
  const lead = await start(app, "LEAD")
  const started = Start.parse(await call("mako:agents-start", [{ kind: "agent", session: lead.session }, { brief: { objective: `Reply with the single word ${word("HELPER")}.` }, harness: "opencode", name: "helper", clientKey: `helper-${tag}` }]))
  check("the lead starts a Fin", Boolean(started.child), started)
  const stray = await start(app, "STRAY")
  const ledTold = apexHeard(lead).length
  const ledMove = Gathered.parse(await call("mako:apex-gather", [lead.thread, [stray.thread]]))
  check("a Thread leading a Fin takes a Thread dropped on it", ledMove.moved?.length === 1, ledMove)
  check("and hears who joined", await until(() => apexHeard(lead).slice(ledTold).some((text) => text.includes("joined your Shiver") && text.includes("stray proof"))), apexHeard(lead).at(-1)?.slice(-800))
  const apexOnApex = Gathered.parse(await call("mako:apex-gather", [apex.thread, [lead.thread]]))
  check("an Apex itself stays out", apexOnApex.stayed?.[0]?.refused === "is-apex", apexOnApex)
}

let failure: unknown
try {
  await runProof()
} catch (error) {
  failure = error
  console.error(error)
}
await run("grep", ["-E", "\\[apexes\\]|apexes.*(gathered|released)", join(dataRoot, "logs", "host.log")]).then(({ stdout }) => console.log(stdout.split("\n").slice(-20).join("\n")), () => undefined)
const exited = host.exitCode === null && host.signalCode === null ? new Promise((resolve) => host.once("exit", resolve)) : Promise.resolve()
host.kill("SIGTERM")
await exited
await release?.()
await model.close()
scratch.dispose()
const passed = checks.filter((each) => each.ok).length
console.log(`${passed} of ${checks.length} checks passed${failure ? ", and the run stopped early" : ""}`)
if (!values.keep) await rm(root, { recursive: true, force: true })
process.exit(failure || passed !== checks.length ? 1 : 0)
