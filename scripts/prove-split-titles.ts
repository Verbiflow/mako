import "./lib/scratch-git.mjs"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { delimiter, dirname, join } from "node:path"
import { promisify, parseArgs } from "node:util"
import { z } from "zod"
import { holdHostLease } from "@mako/host/base/host-idle"
import { accessModeId } from "@mako/host/contracts/access"
import type { JsonObject } from "@mako/host/contracts/json"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { hostCommand, runtimeLocation } from "@mako/host/transport/service"
import { standInTitle } from "@mako/host/threads/thread-titler"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { assertScratchEnvironment, scratchInstall, scratchKeychain, seedScratchHome } from "./scratch-harness-home.ts"
import { scriptedModel } from "./scripted-model.ts"

/**
 * A Thread a split made reads as its own conversation, never as a copy of the Thread it came from
 * (`docs/access-and-steering.md`), on a real host of this checkout's build in a scratch home: a real OpenCode whose
 * model is the scripted one on this computer (no account; nothing leaves the machine). The scripted model names every
 * session OpenCode asks it to the same, as a harness does a fork it copied or a conversation that picked up an earlier
 * one, so the split leaves rows of one name, as it left the person's.
 *
 * - Before (`MAKO_ONE_CONVERSATION=0`, as builds before): a Thread nobody named, two `+` Sessions in it that point at
 *   it, and a fork of it, all tabs of one Thread.
 * - After (the default): the split makes each a Thread of its own. Right after it, the `+` Threads' rows read like the
 *   Thread they came from (generated titles are off here, as they are by default). Once the catalog is read the host's
 *   pass names each from its own first message, the fork too, whose harness numbered it after the Thread ("… (fork
 *   #1)"); the Thread they came from keeps its name. The fork's transcript shows none of the notice OpenCode starts a
 *   fork with for its model (`<fork-notice>`). A second start changes nothing, and a `+` made after the split is named
 *   apart at its turn's end.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-split-titles.ts --root <empty folder> [--opencode 2.2.3]
 *     [--hold] [--keep]
 *
 * `--hold` stops once before the split with the host down, so a desktop app opened on the same scratch home
 * (`<root>/desktop-env.json`) runs the split and shows the rail before and after the pass; the run goes on once
 * `<root>/go-split` exists. Build first (`npm run build:electron`).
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
  console.log(ok ? `PASS ${what}` : `FAIL ${what} ${JSON.stringify(detail)?.slice(0, 600)}`)
}
const note = (what: string) => console.log(`---- ${what}`)

/** What OpenCode's own title requests get: one name for every session, as the person's harness gave their pairs. */
const SOURCE = "Renderer port review"
/** First messages that pick the Thread up, as the person's did: each names the conversation it came from. */
const README = `[Conversation 1: ${SOURCE}]\n\nPick this back up and add screenshots to the README. Reply with the single word SECOND.`
const SHADERS = `[Conversation 1: ${SOURCE}]\n\nNow port the shader cache too. Reply with the single word THIRD.`
const FORK = "Try the draw calls batched instead. Reply with the single word FOURTH."
const LATER = `[Conversation 1: ${SOURCE}]\n\nCarry on with the texture atlas. Reply with the single word FIFTH.`
const SAY = /Reply with the single word ([A-Z0-9]+)\./g
const model = await scriptedModel({ aside: SOURCE, reply: (text) => ({ text: [...text.matchAll(SAY)].at(-1)?.[1] ?? "OK" }) })
await mkdir(join(home, ".config", "opencode"), { recursive: true })
await writeFile(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", enabled_providers: ["anthropic"], provider: { anthropic: { options: { baseURL: `${model.url}/v1`, apiKey: "split-titles-proof" } } } }, null, 2))

const project = join(home, "projects", "renderer-port")
await mkdir(project, { recursive: true })
await writeFile(join(project, "README.md"), "A proof's project: a renderer port.\n")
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
const appEnv: NodeJS.ProcessEnv = { ...installEnv, PATH: [join(opencodePrefix, "bin"), tools, "/usr/bin", "/bin"].join(delimiter), OPENCODE_DISABLE_MODELS_FETCH: "1" }
assertScratchEnvironment(appEnv, "the split titles proof's host")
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

let host: { process: ChildProcess; release: () => Promise<void> } | undefined
async function startHost(oneConversation: boolean): Promise<void> {
  if (!(await until(async () => !(await runtimeInfo(socket).catch(() => null)), 120_000))) throw new Error(`a host still answers on ${socket}; quit it first`)
  const env = { ...appEnv, MAKO_SCREENLESS: "1", MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: socket, ...(!oneConversation && { MAKO_ONE_CONVERSATION: "0" }) }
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
async function stopHost(): Promise<void> {
  if (!host) return
  const { process: child, release } = host
  host = undefined
  const exited = child.exitCode === null && child.signalCode === null ? new Promise((resolve) => child.once("exit", resolve)) : Promise.resolve()
  child.kill("SIGTERM")
  await exited
  await release()
}

const Snapshot = z.object({
  threadId: z.string().optional(),
  sessionId: z.string().optional(),
  session: z.object({ cwd: z.string() }).loose().optional(),
  requests: z.array(z.object({ id: z.string(), status: z.string() }).loose()).default([]),
}).loose()
const snapshot = async (id: string) => Snapshot.parse(await call("mako:live-snapshot", [id]))
interface Conversation { conversation: string; thread: string; session: string; request: string }
async function settled(conversation: string, request: string, what: string): Promise<Conversation> {
  for (const deadline = Date.now() + 3 * 60_000; ; await pause(300)) {
    const shot = await snapshot(conversation)
    const status = shot.requests.find((each) => each.id === request)?.status
    if (status === "completed" && shot.threadId && shot.sessionId) return { conversation, thread: shot.threadId, session: shot.sessionId, request }
    if (status === "failed" || Date.now() > deadline) throw new Error(`${what} didn't finish: ${JSON.stringify(shot.requests)}`)
  }
}
/** A conversation started as the composer starts one, with no name of Mako's: its row reads what its harness names it. */
async function start(text: string, extra: JsonObject = {}): Promise<Conversation> {
  const conversation = randomUUID()
  const request = randomUUID()
  await call("mako:live-start", ["opencode", project, { conversationId: conversation, modeId: accessModeId("full"), initialRequest: { id: request, text, attachments: [] }, ...extra }])
  return settled(conversation, request, text)
}
async function fork(from: Conversation, text: string): Promise<Conversation> {
  const id = randomUUID()
  await call("mako:live-fork", [from.conversation, { id, provider: "opencode", point: { kind: "run", requestId: from.request }, thread: "parent" }])
  const request = randomUUID()
  await call("mako:live-prompt", [id, request, text, []])
  return settled(id, request, text)
}
const Placement = z.object({ thread: z.string(), session: z.string() }).loose()
const Groups = z.array(z.object({ id: z.string(), sessions: z.array(z.object({ id: z.string() }).loose()) }).loose())
const groupOf = async (thread: string) => Groups.parse(await call("mako:thread-groups", [])).find((group) => group.id === thread)
const Rows = z.object({ threads: z.array(z.object({ threadId: z.string().optional(), title: z.string().optional() }).loose()) }).loose()
const Titles = z.array(z.object({ thread: z.string(), title: z.string().nullable(), source: z.string().optional() }).loose())
const Origin = z.object({ why: z.string(), from: z.string() }).loose().nullable()
/** What the rail shows for each Thread: its own name, else its conversation's title. */
async function shown(): Promise<Map<string, string>> {
  const names = new Map(Titles.parse(await call("mako:thread-titles", [])).flatMap((entry) => (entry.title ? [[entry.thread, entry.title] as const] : [])))
  const rows = Rows.parse(await call("mako:threads", [])).threads
  return new Map(rows.flatMap((row) => (row.threadId ? [[row.threadId, names.get(row.threadId) ?? row.title ?? ""] as const] : [])))
}
const ownName = async (thread: string) => Titles.parse(await call("mako:thread-titles", [])).find((entry) => entry.thread === thread)

async function runProof() {
  note("BEFORE: MAKO_ONE_CONVERSATION=0, as builds before")
  await startHost(false)
  await call("mako:open-tab", [{ cwd: project }])
  const t = await start("Review the renderer port's draw calls. Reply with the single word FIRST.")
  const plusOne = Placement.parse(await call("mako:thread-create-session", [randomUUID(), t.thread]))
  const readme = await start(README, { session: plusOne.session })
  const plusTwo = Placement.parse(await call("mako:thread-create-session", [randomUUID(), t.thread]))
  const shaders = await start(SHADERS, { session: plusTwo.session })
  const forked = await fork(t, FORK)
  check("before: the Thread holds four conversations as tabs", (await groupOf(t.thread))?.sessions.length === 4, await groupOf(t.thread))
  const named = await shown()
  note(`before: the Thread's row reads ${JSON.stringify(named.get(t.thread))}`)
  await stopHost()

  if (values.hold) {
    console.log(`HOLD split: the host is down; open the desktop app with ${join(root!, "desktop-env.json")}: it splits the Thread, and its rail shows the rows before and after the pass. Then quit it and touch ${join(root!, "go-split")}`)
    await until(() => existsSync(join(root!, "go-split")), 24 * 60 * 60_000)
  }

  note("AFTER: the split, then the pass")
  await startHost(true)
  const threadOf = async (of: Conversation) => {
    let shot = await snapshot(of.conversation)
    await until(async () => Boolean((shot = await snapshot(of.conversation)).threadId), 60_000)
    return shot.threadId ?? ""
  }
  const [tAfter, readmeAfter, shadersAfter, forkAfter] = await Promise.all([t, readme, shaders, forked].map(threadOf))
  check("the split made each conversation a Thread of its own", new Set([tAfter, readmeAfter, shadersAfter, forkAfter]).size === 4, [tAfter, readmeAfter, shadersAfter, forkAfter])
  check("the Thread they came from keeps its id", tAfter === t.thread)
  for (const [name, thread] of [["README", readmeAfter], ["shader", shadersAfter]] as const) {
    const origin = Origin.parse(await call("mako:thread-origin", [thread]))
    check(`the ${name} Thread says it was split from the Thread`, origin?.why === "split" && origin.from === t.thread, origin)
  }
  if (!values.hold) {
    // Right after the split, as #2176 left it: the rows read alike until the pass names them.
    await until(async () => (await shown()).get(readmeAfter) !== undefined && (await shown()).get(readmeAfter) !== "", 20_000)
    const early = await shown()
    note(`right after the split: ${JSON.stringify([early.get(tAfter), early.get(readmeAfter), early.get(shadersAfter), early.get(forkAfter)])}`)
  }
  const passed = await until(async () => Boolean((await ownName(readmeAfter))?.title && (await ownName(shadersAfter))?.title && (await ownName(forkAfter))?.title), 3 * 60_000)
  check("the pass named the three Threads that read like their source", passed, [await ownName(readmeAfter), await ownName(shadersAfter), await ownName(forkAfter)])
  const after = await shown()
  note(`after the pass: ${JSON.stringify([after.get(tAfter), after.get(readmeAfter), after.get(shadersAfter), after.get(forkAfter)])}`)
  check("the README Thread reads as its own first message", after.get(readmeAfter) === standInTitle(README), after.get(readmeAfter))
  check("the shader Thread reads as its own first message", after.get(shadersAfter) === standInTitle(SHADERS), after.get(shadersAfter))
  check("no two rows of the four read alike", new Set([tAfter, readmeAfter, shadersAfter, forkAfter].map((thread) => after.get(thread))).size === 4, [...after.entries()])
  check("the Thread they came from keeps its name, with none given it", (await ownName(tAfter))?.title == null && after.get(tAfter) === SOURCE, [await ownName(tAfter), after.get(tAfter)])
  check("a name Mako gave is an auto title, which a rename replaces", (await ownName(readmeAfter))?.source === "auto", await ownName(readmeAfter))
  const forkName = await ownName(forkAfter)
  note(`the fork: own name ${JSON.stringify(forkName)}, its row ${JSON.stringify(after.get(forkAfter))}`)
  check("the fork reads apart from the Thread", after.get(forkAfter) !== after.get(tAfter), after.get(forkAfter))
  check("the fork is named from its own first message, not \"(fork #1)\"", forkName?.title === standInTitle(FORK) && forkName?.source === "auto", forkName)
  // What the window draws of it, read from OpenCode's store after the restart: the notice for its model isn't there.
  const forkShot = JSON.stringify(await call("mako:live-snapshot", [forked.conversation]))
  check("the fork's transcript has its exchanges", forkShot.includes("FOURTH"))
  check("and none of OpenCode's notice for its model", !forkShot.includes("fork-notice") && !forkShot.includes("This conversation is a fork of another"))

  note("A second start: nothing changes")
  const before = JSON.stringify([...after.entries()].sort())
  await stopHost()
  await startHost(true)
  await pause(45_000)
  check("the same names after a restart and its pass", JSON.stringify([...(await shown()).entries()].sort()) === before)

  note("A + made after the split, pointing at the Thread")
  const placement = Placement.parse(await call("mako:thread-create-session", [randomUUID(), tAfter]))
  const later = await start(LATER, { session: placement.session })
  check("it is a Thread of its own", later.thread !== tAfter, later)
  const laterNamed = await until(async () => Boolean((await ownName(later.thread))?.title), 60_000)
  const laterShown = (await shown()).get(later.thread)
  check("named apart from the Thread at its turn's end", laterNamed && laterShown === standInTitle(LATER), laterShown)
}

let failure: unknown
try {
  await runProof()
} catch (error) {
  failure = error
  console.error(error)
}
await stopHost()
await model.close()
scratch.dispose()
const passed = checks.filter((each) => each.ok).length
console.log(`${passed} of ${checks.length} checks passed${failure ? ", and the run stopped early" : ""}`)
if (!keep) await rm(root, { recursive: true, force: true })
process.exit(failure || passed !== checks.length ? 1 : 0)
