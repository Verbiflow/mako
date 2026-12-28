import "./lib/scratch-git.mjs"
import { execFile, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { parseArgs, promisify } from "node:util"
import { z } from "zod"
import { holdHostLease } from "@mako/host/base/host-idle"
import { accessModeId } from "@mako/host/contracts/access"
import type { JsonObject } from "@mako/host/contracts/json"
import { HARNESS_BUILDS } from "@mako/host/harnesses/harness-builds"
import { isPinnedBuild, PinnedBuilds, pinnedExecutable } from "@mako/host/harnesses/pinned-builds"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { hostCommand, runtimeLocation } from "@mako/host/transport/service"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { assertScratchEnvironment, scratchKeychain, seedScratchHome } from "./scratch-harness-home.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { openCodeStandIn } from "./scripted-harness-env.ts"

/**
 * Three of the agent abilities' Thread tools on a real host of this checkout's build, in a scratch home, with Mako's
 * own pinned OpenCode (downloaded as Settings installs it, sha256-checked, into the scratch home's
 * `.mako/harness-builds`) whose model is the scripted model. Its agent calls Mako's tools as it calls any, through
 * Code Mode, and what Mako says ahead of each prompt is read where the model reads it:
 *
 * - `thread_search {thread: "project"}` finds words in another Thread of the same project, names it by its
 *   ID, `read` opens it, and another project's Thread stays out of reach;
 * - a turn that ends with a Fin started `wake: never` at work, and no wait, is told so once at its next turn's start;
 * - `memory_save` keeps the person's words and a decision, `replaces` an older lesson, and explicit recall reads the
 *   decision while standing rules include neither lesson.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-thread-tools.ts --root <empty folder> [--report <file>] [--keep]
 *
 * Build first (`npm run build:electron`): the host runs from `dist-electron` and `packages/host/dist`.
 */
const { values } = parseArgs({ options: { root: { type: "string" }, report: { type: "string" }, keep: { type: "boolean", default: false } } })
const root = values.root
if (!root) throw new Error("name an empty folder with --root")
await mkdir(root, { recursive: true })
if ((await readdir(root)).length) throw new Error(`${root} isn't empty: give the proof a folder of its own`)
const run = promisify(execFile)

const scratch = seedScratchHome(root, {}, { keep: values.keep })
scratchKeychain(scratch.home)
const home = scratch.home
const checks: Array<{ ok: boolean; what: string }> = []
const check = (what: string, ok: boolean, detail?: string | null) => {
  checks.push({ ok, what })
  console.log(ok ? `PASS ${what}` : `FAIL ${what} ${detail?.slice(0, 800) ?? ""}`)
}

// Mako's own OpenCode, never the person's: downloaded into the scratch home, and nothing else on PATH.
const builds = join(home, ".mako", "harness-builds")
await mkdir(builds, { recursive: true })
const path = `${dirname(process.execPath)}:/usr/bin:/bin`
Object.assign(process.env, { MAKO_HARNESS_BUILDS: builds })
// A download held to the manifest's sha256 (`PinnedBuilds`), as Settings installs it: no package manager runs.
const HARNESS = "opencode"
const placed = await new PinnedBuilds({ root: builds, progress: () => {} }).install(HARNESS)
const opencode = pinnedExecutable(HARNESS, { ...process.env, MAKO_HARNESS_BUILDS: builds, PATH: path })
check(`OpenCode ${HARNESS_BUILDS.builds.opencode?.version} resolves to Mako's copy (${placed.executable})`, Boolean(opencode && isPinnedBuild(opencode, { ...process.env, MAKO_HARNESS_BUILDS: builds })), opencode)

/** Every prompt text the model was sent, in order. */
const seen: string[] = []
const answers = new Map<string, string>()
const TOOL = /Call the Mako tool ([a-z_]+) with ([A-Za-z0-9_-]+) \(proof ([a-z0-9-]+)\)/g
const AnswerOf = z.object({ content: z.string() }).loose()
const execute = (id: string, code: string): ScriptedReply => ({ call: { id, name: "execute", arguments: { code } } })
const model = await scriptedModel({
  aside: "Thread tools proof",
  reply: (text): ScriptedReply => {
    seen.push(text)
    // A Fin stays at work: its answer comes slowly.
    if (/You're fin:/.test(text)) return { text: "Still indexing.", pace: 5 * 60_000 }
    const asked = [...text.matchAll(TOOL)].at(-1)
    if (!asked) return { text: "OK" }
    const [, tool, input, token] = asked
    const id = `call_tool_${token}`
    if (!text.includes(`"${id}"`)) return execute(id, `return await tools.mako.${tool}(${Buffer.from(input!, "base64url").toString()})`)
    const at = text.lastIndexOf(`"tool_use_id":"${id}"`)
    const found = /"content":("(?:[^"\\]|\\.)*")/.exec(text.slice(at))
    if (found && !answers.has(token!)) answers.set(token!, AnswerOf.safeParse({ content: JSON.parse(found[1]!) }).data?.content ?? "")
    return { text: `done ${token}` }
  },
})
await mkdir(join(home, ".config", "opencode"), { recursive: true })
await writeFile(join(home, ".config", "opencode", "opencode.json"), JSON.stringify(openCodeStandIn(`${model.url}/v1`, "thread-tools-proof"), null, 2))

/** A Git project of its own in the scratch home. */
async function project(name: string): Promise<string> {
  const folder = join(home, "projects", name)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, "README.md"), `${name}\n`)
  await run("git", ["-C", folder, "init", "-q", "-b", "main"], { env: { ...scratch.env } })
  await run("git", ["-C", folder, "add", "-A"], { env: { ...scratch.env } })
  await run("git", ["-C", folder, "-c", "user.name=proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "start"], { env: { ...scratch.env } })
  return folder
}
const app = await project("app")
const other = await project("other")

const { NVM_BIN: _theirs, CODEX_EXECUTABLE: _c, CLAUDE_CODE_EXECUTABLE: _cc, OPENCODE_BIN_PATH: _o, DEVIN_CLI_PATH: _d, ...scratchEnv } = scratch.env
const hostEnv: NodeJS.ProcessEnv = { ...scratchEnv, PATH: path, MAKO_HARNESS_BUILDS: builds, MAKO_SCREENLESS: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
assertScratchEnvironment(hostEnv, "the thread tools proof's host")

// SAFETY: the electron package's main export is the path of its executable.
const electron = createRequire(import.meta.url)("electron") as string
const dataRoot = join(home, "Library", "Application Support", "mako-thread-tools-proof", "profile")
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
const Snapshot = z.object({ threadId: z.string().optional(), requests: z.array(z.object({ id: z.string(), status: z.string() }).loose()).default([]) }).loose()
const snapshot = async (id: string) => Snapshot.parse(await call("mako:live-snapshot", [id]))
const until = async (ok: () => Promise<boolean>, ms = 60_000) => {
  for (const deadline = Date.now() + ms; ; await pause(500)) {
    if (await ok().catch(() => false)) return true
    if (Date.now() > deadline) return false
  }
}
const settled = (conversation: string) => until(async () => (await snapshot(conversation)).requests.every((request) => request.status !== "dispatching" && request.status !== "queued"), 2 * 60_000)

/** A conversation in `folder` whose first turn says `text`, run to its end. */
async function thread(folder: string, title: string, text: string): Promise<string> {
  const conversation = randomUUID()
  await call("mako:open-tab", [{ cwd: folder }])
  await call("mako:live-start", ["opencode", folder, { conversationId: conversation, title, modeId: accessModeId("full"), initialRequest: { id: randomUUID(), text, attachments: [] } }])
  check(`${title}: its first turn ends`, await until(async () => (await snapshot(conversation)).requests.at(-1)?.status === "completed", 2 * 60_000))
  return conversation
}

let turns = 0
/** A turn whose agent calls one Mako tool: the tool's answer. */
async function tool(conversation: string, name: string, input: JsonObject): Promise<string> {
  const token = `t${++turns}`
  await call("mako:live-prompt", [conversation, randomUUID(), `Call the Mako tool ${name} with ${Buffer.from(JSON.stringify(input)).toString("base64url")} (proof ${token})`, []])
  for (const deadline = Date.now() + 3 * 60_000; !answers.has(token); await pause(300))
    if (Date.now() > deadline) throw new Error(`${name} never answered ${JSON.stringify(input)}`)
  await settled(conversation)
  return answers.get(token) ?? ""
}
/** A request's newest user message, as the model reads it: what Mako put ahead of this turn's words, and the words. */
const Request = z.looseObject({
  messages: z.array(z.looseObject({
    role: z.string(),
    content: z.union([z.string(), z.array(z.looseObject({ text: z.string().optional() })).transform((blocks) => blocks.map((block) => block.text ?? "").join("\n"))]),
  })),
})
function lastAsked(text: string): string {
  return Request.safeParse(JSON.parse(text)).data?.messages.findLast((message) => message.role === "user")?.content ?? ""
}
/** A plain turn: the user message the model was sent for it, Mako's note included. */
async function say(conversation: string, words: string): Promise<string> {
  const from = seen.length
  await call("mako:live-prompt", [conversation, randomUUID(), words, []])
  await until(async () => seen.slice(from).some((text) => lastAsked(text).includes(words)), 2 * 60_000)
  await settled(conversation)
  return seen.slice(from).map(lastAsked).find((text) => text.includes(words)) ?? ""
}

async function runProof() {
  const notes = await thread(app, "Release notes", "Remember the codename ZEPHYR-41 for the release.")
  await thread(other, "Elsewhere", "The codename ZEPHYR-41 is used here too.")
  const lead = await thread(app, "Lead", "Say OK.")

  // ── thread_search and thread_read over the project ──
  const found = await tool(lead, "thread_search", { thread: "project", query: "ZEPHYR-41" })
  console.log(found)
  const notesThread = (await snapshot(notes)).threadId!
  check("search with thread: project finds the other Thread of this project, by its title and ID", found.includes(`"Release notes" (${notesThread})`), found)
  check("another project's Thread isn't searched", !found.includes("Elsewhere"), found)
  const opened = await tool(lead, "thread_read", { thread: notesThread, turns: "1" })
  check("read opens it by that ID", opened.includes("ZEPHYR-41"), opened.slice(0, 400))

  // ── a turn that ends with work it doesn't wait on ──
  const started = await tool(lead, "agents_start", { brief: { objective: "Index the repository." }, harness: "opencode", name: "index", wake: "never", clientKey: "start-index" })
  check("agents_start index with wake: never answers", !started.startsWith("refused"), started)
  const next = await say(lead, "How is it going?")
  check("the next turn hears once that its last left fin:index unwaited", /Your last turn ended with fin:index, started with wake: never \(wait on \{fin: "index"\}\) still running, and no wait/.test(next), next.slice(0, 1200))
  const after = await say(lead, "And now?")
  check("the turn after doesn't hear it again", !after.includes("Your last turn ended with"), after.slice(0, 600))

  // ── where a lesson came from ──
  const quoted = await tool(lead, "memory_save", { scope: "folder", topic: "release notes", lesson: "Keep them in RELEASES.md.", quote: "put the release notes in RELEASES.md", clientKey: "m1" })
  check("memory_save keeps the person's words", quoted.includes("saved"), quoted)
  const decided = await tool(lead, "memory_save", { scope: "folder", topic: "changelog", lesson: "One CHANGELOG.md at the root, per release.", kind: "decision", replaces: "release notes", clientKey: "m2" })
  check("a decision replaces the older lesson", decided.includes("\"superseded\":\"release notes\""), decided)
  const ruled = await say(lead, "What do the rules say?")
  check("the decision stays out of standing rules", !ruled.includes("One CHANGELOG.md at the root"), ruled.slice(0, 1500))
  const recalled = await tool(lead, "memory_recall", { query: "changelog" })
  check("recall reads the decision", recalled.includes("One CHANGELOG.md at the root"), recalled)
  check("and never the lesson it replaced", !ruled.includes("Keep them in RELEASES.md"), ruled.slice(0, 1500))
}

let failure: unknown
try {
  await runProof()
} catch (error) {
  failure = error
  console.error(error)
}
const exited = host.exitCode === null && host.signalCode === null ? new Promise((resolve) => host.once("exit", resolve)) : Promise.resolve()
host.kill("SIGTERM")
await exited
await release?.()
await model.close()
scratch.dispose()
const passed = checks.filter((each) => each.ok).length
const summary = `${passed} of ${checks.length} checks passed on OpenCode ${HARNESS_BUILDS.builds.opencode?.version} (Mako's copy)${failure ? ", and the run stopped early" : ""}`
if (values.report) await writeFile(values.report, `${JSON.stringify({ summary, checks }, null, 2)}\n`)
// The sync daemon the host started writes its last log line as it goes: the root goes once it has.
if (!values.keep) await pause(2_000).then(() => rm(root, { recursive: true, force: true }))
console.log(summary)
process.exit(failure || passed !== checks.length ? 1 : 0)
