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
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { assertScratchEnvironment, scratchInstall, scratchKeychain, seedScratchHome } from "./scratch-harness-home.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

/**
 * Fins stay with the conversation that started them (`docs/one-conversation.md`, "Who owns Fins"), on a real host of
 * this checkout's build in a scratch home: a real OpenCode whose model is the scripted one on this computer (no
 * account; nothing leaves the machine), each Fin started by an agent's own `agents_start` call, and every state read
 * back by the host calls the app reads it with.
 *
 * - Before (`MAKO_ONE_CONVERSATION=0`, as builds before): a Thread in a worktree, a fork of it that joins it as a tab,
 *   and a `+` Session in it. The fork's agent starts two Fins, the `+` agent one, and every Session of the Thread lists
 *   all three: the leak.
 * - After (the default): the first open splits the Thread. The Thread, the fork and the `+` are three Threads in the
 *   same worktree; the fork's lists its two Fins, the `+` its one, the Thread none. The store's copy from before the
 *   split exists, and a second open changes nothing.
 * - Case 5, the same migration's Apex half: an Apex made before, with a Fin and a second conversation from `+`, is still
 *   one Thread of both after the split; its newest conversation is the live one, lists the Fin and alone hears it.
 * - Case 1: a fork made after the split is a Thread of its own with no Fins, whose origin names its source.
 * - Case 2: a plain Thread with a Fin made an Apex keeps its Fin; `+` on it adds a conversation of the same Apex,
 *   which lists the Fin and hears it; the earlier conversation is history and isn't woken.
 * - Beside a Fin: a fork the person made of a Fin before the split (a tab of the Fin's Thread then) is a Thread of its
 *   own after it, under the Fin's parent and never a row at the top of the list; so is a `+` on a Fin after the split.
 * - `+` on the fork's Thread, which works in the Thread's place, says "Opened beside" the fork, not the place's owner.
 * - Mako's check-in ("Waiting for the Shiver") is left only where a conversation leads Fins: not on an Apex's earlier
 *   conversation, nor on the Thread the split left with none.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-fin-ownership.ts --root <empty folder> [--opencode 2.2.3]
 *     [--hold] [--keep]
 *
 * `--hold` stops after each phase with the host down and the scripted model still up, so a desktop app can open the
 * same scratch home (`<root>/desktop-env.json`) and show it; the run goes on once `<root>/go-<phase>` exists.
 * The host's data root is the scratch home's `mako-dev` profile, the one `npm run desktop` opens under that home.
 *
 * Build first (`npm run build:electron`): the host runs from `dist-electron` and `packages/host/dist`.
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
/** `detail`: what was found instead, said only when it failed. */
const check = <Found>(what: string, ok: boolean, detail?: Found) => {
  checks.push({ ok, what })
  console.log(ok ? `PASS ${what}` : `FAIL ${what} ${JSON.stringify(detail)?.slice(0, 600)}`)
}
const note = (what: string) => console.log(`---- ${what}`)

const tag = randomUUID().slice(0, 6).toUpperCase()
const word = (name: string) => `${name}${tag}`
/** Every request the model was asked, whole, in order: each conversation's history comes with it. */
const heard: string[] = []
/** What each tool turn's call answered, by its token. */
const answers = new Map<string, string>()
// The input goes as base64: the words reach the model inside a JSON request, which would escape it.
const TOOL = /Call the Mako tool ([a-z_]+) with ([A-Za-z0-9_-]+) \(proof ([a-z0-9-]+)\)/g
const SAY = /Reply with the single word ([A-Z0-9]+)\./g
const AnswerOf = z.object({ content: z.string() }).loose()
const model = await scriptedModel({
  aside: "Fin ownership proof",
  reply: (text): ScriptedReply => {
    heard.push(text)
    const tool = [...text.matchAll(TOOL)].at(-1)
    const id = tool && `call_tool_${tool[3]}`
    // Past its own call, a Fin's brief is in the call's arguments: only words the person said after the call count.
    const from = tool ? (id && text.includes(`"${id}"`) ? text.lastIndexOf(`"tool_use_id":"${id}"`) : (tool.index ?? 0)) : 0
    const said = [...text.matchAll(SAY)].filter((each) => (each.index ?? 0) > from).at(-1) ?? (tool ? undefined : [...text.matchAll(SAY)].at(-1))
    // Whichever the conversation was asked last is what it answers.
    if (!tool || !id || said) return { text: said?.[1] ?? "OK" }
    const [, name, input, token] = tool
    if (!text.includes(`"${id}"`)) return { call: { id, name: "execute", arguments: { code: `return await tools.mako.${name}(${Buffer.from(input!, "base64url").toString()})` } } }
    // The tool's answer, as the harness sends it back: the JSON string after the call's id.
    const at = text.lastIndexOf(`"tool_use_id":"${id}"`)
    const found = /"content":("(?:[^"\\]|\\.)*")/.exec(text.slice(at))
    if (found && !answers.has(token!)) answers.set(token!, AnswerOf.safeParse({ content: JSON.parse(found[1]!) }).data?.content ?? "")
    return { text: `done ${token}` }
  },
})
await mkdir(join(home, ".config", "opencode"), { recursive: true })
await writeFile(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", enabled_providers: ["anthropic"], provider: { anthropic: { options: { baseURL: `${model.url}/v1`, apiKey: "fin-ownership-proof" } } } }, null, 2))

const project = join(home, "projects", "renderer-port")
await mkdir(project, { recursive: true })
await writeFile(join(project, "README.md"), "A proof's project: a renderer port.\n")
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
assertScratchEnvironment(appEnv, "the Fin ownership proof's host")
// What a desktop app opened on this home needs: the same home, harness and model, and nothing of the person's.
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
/** A host of this build on the scratch home; `oneConversation: false` starts it as builds before (`MAKO_ONE_CONVERSATION=0`). */
async function startHost(oneConversation: boolean): Promise<void> {
  // Another host on this data root (a desktop app opened during a hold) has to be gone first: this one opens the store.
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
/** Conversation ids this run made, the Fins' too, so a restart can wait for all of them to be quiet. */
const made = new Set<string>()
const DONE = new Set(["completed", "failed", "canceled", "removed"])
/**
 * Waits until no conversation has a turn in flight, for a few seconds running: the restart is what the proof tests,
 * not a host stopped mid-turn. (A host stopped while it hands a Fin its turn-wait note leaves that note held with
 * nothing to resume it, and every later message to the Fin queued behind it: a separate bug, reported, not tested here.)
 */
async function quiet(): Promise<void> {
  let busy: string[] = []
  let since = Date.now()
  const calm = await until(async () => {
    const shots = await Promise.all([...made].map(async (id) => [id, await snapshot(id).catch(() => undefined)] as const))
    busy = shots.flatMap(([id, shot]) => (shot?.requests ?? []).filter((each) => !DONE.has(each.status)).map((each) => `${id}:${each.id}:${each.status}`))
    if (busy.length > 0) since = Date.now()
    return Date.now() - since >= 3_000
  }, 3 * 60_000)
  if (!calm) throw new Error(`turns still in flight before the restart: ${busy.join(", ")}`)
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
/**
 * With `--hold`, waits for `<root>/go-<phase>` so a desktop app can show this phase: with the host down, for one opened
 * on this home, or with `live` the host up, for a desk already open to follow without a reload. Either way it first
 * says what each conversation's own snapshot roster holds beside `agents_list`, for the desk's reading to be compared.
 */
async function hold(phase: string, live = false): Promise<void> {
  if (!values.hold) return
  if (host) for (const each of known) {
    const own = ((await snapshot(each.conversation).catch(() => undefined))?.nativeAgents?.agents ?? []).flatMap((agent) => (agent.child ? [agent.child.thread] : []))
    const listed = (await finsOf(each).catch(() => undefined))?.listed
    console.log(`ROSTER ${phase} conversation ${each.conversation} thread ${(await snapshot(each.conversation).catch(() => undefined))?.threadId}: own snapshot ${JSON.stringify(own)}, agents_list ${JSON.stringify(listed)}`)
  }
  if (!live) await stopHost()
  console.log(`HOLD ${phase}: the host is ${live ? "up" : "down"}; ${live ? "look at the open desk" : `open the desktop app with ${join(root!, "desktop-env.json")}`}, then touch ${join(root!, `go-${phase}`)}`)
  await until(() => existsSync(join(root!, `go-${phase}`)), 24 * 60 * 60_000)
}

const Snapshot = z.object({
  threadId: z.string().optional(),
  sessionId: z.string().optional(),
  session: z.object({ cwd: z.string() }).loose().optional(),
  requests: z.array(z.object({ id: z.string(), status: z.string() }).loose()).default([]),
  nativeAgents: z.object({ agents: z.array(z.object({ child: z.object({ thread: z.string() }).loose().optional() }).loose()) }).loose().optional(),
  turnWait: z.object({ description: z.string() }).loose().optional(),
}).loose()
const snapshot = async (id: string) => Snapshot.parse(await call("mako:live-snapshot", [id]))
interface Conversation { conversation: string; thread: string; session: string; cwd: string; request: string }

async function settled(conversation: string, request: string, what: string): Promise<Conversation> {
  for (const deadline = Date.now() + 3 * 60_000; ; await pause(300)) {
    const shot = await snapshot(conversation)
    const status = shot.requests.find((each) => each.id === request)?.status
    if (status === "completed" && shot.threadId && shot.sessionId && shot.session) {
      const done = { conversation, thread: shot.threadId, session: shot.sessionId, cwd: shot.session.cwd, request }
      known.push(done)
      made.add(conversation)
      return done
    }
    if (status === "failed" || Date.now() > deadline) throw new Error(`${what} didn't finish: ${JSON.stringify(shot.requests)}`)
  }
}
/** A new conversation, as the composer starts one: in `folder`, on full access, in a `+` Session's placement when given. */
async function start(folder: string, name: string, extra: JsonObject = {}): Promise<Conversation> {
  const conversation = randomUUID()
  const request = randomUUID()
  await call("mako:live-start", ["opencode", folder, { conversationId: conversation, title: name, modeId: accessModeId("full"), initialRequest: { id: request, text: `Reply with the single word ${word(name.replace(/\W/g, "").toUpperCase())}.`, attachments: [] }, ...extra }])
  return settled(conversation, request, name)
}
/** A fork after the conversation's first answer, as an exchange's Fork does (`thread: "parent"`). */
async function fork(from: Conversation, name: string): Promise<Conversation> {
  const id = randomUUID()
  await call("mako:live-fork", [from.conversation, { id, provider: "opencode", point: { kind: "run", requestId: from.request }, thread: "parent" }])
  const request = randomUUID()
  await call("mako:live-prompt", [id, request, `Reply with the single word ${word(name.replace(/\W/g, "").toUpperCase())}.`, []])
  return settled(id, request, name)
}
/** A turn the person sends that says a word, finished. */
async function say(to: string, name: string): Promise<string> {
  const request = randomUUID()
  const said = word(name)
  await call("mako:live-prompt", [to, request, `Reply with the single word ${said}.`, []])
  if (!(await until(async () => (await snapshot(to)).requests.find((each) => each.id === request)?.status === "completed", 3 * 60_000))) throw new Error(`${name} never finished: ${JSON.stringify((await snapshot(to)).requests.slice(-3))}`)
  return said
}

let turns = 0
const Started = z.object({ child: z.string().optional(), conversation: z.string().optional(), name: z.string().optional() }).loose()
/** A turn whose agent starts a Fin with its own `agents_start` call: the Fin's Thread and conversation. */
async function startFin(by: Conversation, name: string): Promise<{ thread: string; conversation?: string }> {
  const token = `t${++turns}`
  const input = { clientKey: `${name}-${tag}`, name, harness: "opencode", place: "here", brief: { objective: `Reply with the single word ${word(name.replace(/\W/g, "").toUpperCase())}.` } }
  await call("mako:live-prompt", [by.conversation, randomUUID(), `Call the Mako tool agents_start with ${Buffer.from(JSON.stringify(input)).toString("base64url")} (proof ${token})`, []])
  if (!(await until(() => answers.has(token), 3 * 60_000))) throw new Error(`agents_start never answered for ${name}: ${JSON.stringify((await snapshot(by.conversation)).requests.slice(-2))}`)
  const text = answers.get(token) ?? ""
  const started = Started.safeParse(JSON.parse(text.slice(text.indexOf("{")) || "{}"))
  if (!started.success || !started.data.child) throw new Error(`agents_start for ${name} answered ${text.slice(0, 400)}`)
  if (started.data.conversation) made.add(started.data.conversation)
  return { thread: started.data.child, ...(started.data.conversation && { conversation: started.data.conversation }) }
}

const Listed = z.object({ children: z.array(z.object({ thread: z.string().optional(), child: z.string().optional() }).loose()).optional(), fins: z.array(z.object({ thread: z.string().optional(), child: z.string().optional() }).loose()).optional() }).loose()
const Promoted = z.object({ apex: z.object({ thread: z.string() }).loose() }).loose()
/** Every conversation this run made, so a Thread's roster can be read across its conversations. */
const known: Conversation[] = []
/**
 * The Fins a conversation shows, two ways the app reads them: `agents_list` for its Session, and the roster the desk
 * draws for its Thread (`threadChildren`: any of the Thread's conversations' live snapshots; a loaded conversation's
 * own snapshot takes its Thread's Fins only at its next change).
 */
async function finsOf(of: Conversation): Promise<{ roster: string[]; listed: string[] }> {
  const thread = (await snapshot(of.conversation)).threadId
  const shots = await Promise.all([...new Set([of.conversation, ...known.map((each) => each.conversation)])].map((id) => snapshot(id).catch(() => undefined)))
  const roster = shots.filter((shot) => shot?.threadId === thread).flatMap((shot) => (shot?.nativeAgents?.agents ?? []).flatMap((agent) => (agent.child ? [agent.child.thread] : [])))
  const answer = await call("mako:agents-list", [{ kind: "agent", session: of.session }, { scope: "children" }])
  const parsed = Listed.safeParse(answer)
  const rows = parsed.success ? [...(parsed.data.children ?? []), ...(parsed.data.fins ?? [])] : []
  return { roster: [...new Set(roster)].sort(), listed: [...new Set(rows.flatMap((row) => row.thread ?? row.child ?? []))].sort() }
}
const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
/** Whether the conversation shows exactly these Fins, both ways, within a while (the roster follows the store). */
async function shows(of: Conversation, fins: string[]): Promise<{ ok: boolean; found: { roster: string[]; listed: string[] } }> {
  let found = await finsOf(of)
  const ok = await until(async () => {
    found = await finsOf(of)
    return same(found.roster, fins) && same(found.listed, fins)
  }, 30_000)
  return { ok, found }
}
const Groups = z.array(z.object({ id: z.string(), sessions: z.array(z.object({ id: z.string() }).loose()), live: z.string().optional() }).loose())
const groupOf = async (thread: string) => Groups.parse(await call("mako:thread-groups", [])).find((group) => group.id === thread)
const Origin = z.object({ thread: z.string(), why: z.string(), from: z.string() }).loose().nullable()
const originOf = async (thread: string) => Origin.parse(await call("mako:thread-origin", [thread]))
const Placement = z.object({ thread: z.string(), session: z.string() }).loose()
const ThreadRows = z.object({ threads: z.array(z.object({ threadId: z.string().optional(), parent: z.object({ thread: z.string() }).loose().optional() }).loose()) }).loose()
/** A Thread's own row in the list, and the parent it's listed under: a Fin's row is under its parent, or not listed. */
async function rowOf(thread: string): Promise<{ listed: boolean; parent?: string }> {
  const row = ThreadRows.parse(await call("mako:threads", [])).threads.find((each) => each.threadId === thread)
  return row ? { listed: true, ...(row.parent && { parent: row.parent.thread }) } : { listed: false }
}
/** Whether a Fin's Thread sits under `parent`: its edge names it, and the list never shows it as a row of its own. */
async function under(thread: string, parent: Conversation): Promise<{ ok: boolean; found: unknown }> {
  const listed = await finsOf(parent)
  const row = await rowOf(thread)
  return { ok: listed.listed.includes(thread) && (!row.listed || row.parent === parent.thread), found: { listed, row } }
}
const shiverWait = async (of: Conversation) => ((await snapshot(of.conversation)).turnWait?.description ?? "").includes("Shiver")
/** A Fin's own conversation as one to fork from: its Thread, Session, folder and last finished turn. */
async function finConversation(fin: { thread: string; conversation?: string }): Promise<Conversation> {
  if (!fin.conversation) throw new Error(`the Fin ${fin.thread} has no conversation here`)
  const conversation = fin.conversation
  let shot = await snapshot(conversation)
  await until(async () => {
    shot = await snapshot(conversation)
    return shot.requests.some((each) => each.status === "completed") && Boolean(shot.session)
  }, 3 * 60_000)
  const request = shot.requests.filter((each) => each.status === "completed").at(-1)?.id
  if (!request || !shot.threadId || !shot.sessionId || !shot.session) throw new Error(`the Fin ${fin.thread} never finished a turn: ${JSON.stringify(shot.requests)}`)
  return { conversation, thread: shot.threadId, session: shot.sessionId, cwd: shot.session.cwd, request }
}
const threadCount = async () => new Set(ThreadRows.parse(await call("mako:threads", [])).threads.flatMap((row) => row.threadId ?? [])).size

async function runProof() {
  // (A) Before: a Thread holds several Sessions, and Fins hang off the Thread.
  note("BEFORE: MAKO_ONE_CONVERSATION=0, as builds before")
  await startHost(false)
  await call("mako:open-tab", [{ cwd: project }])
  const t = await start(project, "Renderer port", { worktree: true })
  check("the Thread works in a worktree of its own", t.cwd !== project && t.cwd.length > 0, t.cwd)
  const forked = await fork(t, "fork")
  check("the fork joins the Thread as a tab", forked.thread === t.thread, forked)
  const placement = Placement.parse(await call("mako:thread-create-session", [randomUUID(), t.thread]))
  check("+ adds a Session to the Thread", placement.thread === t.thread, placement)
  const plus = await start(t.cwd, "plus", { session: placement.session })
  check("the + conversation is in the Thread, in its worktree", plus.thread === t.thread && plus.cwd === t.cwd, plus)
  check("the Thread holds all three as tabs", (await groupOf(t.thread))?.sessions.length === 3, await groupOf(t.thread))
  const forkA = await startFin(forked, "fork-a")
  const forkB = await startFin(forked, "fork-b")
  const plusFin = await startFin(plus, "plus-a")
  const all = [forkA.thread, forkB.thread, plusFin.thread]
  check("three Fins started by their agents' agents_start", new Set(all).size === 3, all)
  for (const [name, of] of [["the Thread's first tab", t], ["the fork's tab", forked], ["the + tab", plus]] as const) {
    const seen = await shows(of, all)
    check(`before: ${name} lists all three Fins (the leak)`, seen.ok, seen.found)
  }
  // The person forks a Fin: an older build makes the fork a tab of the Fin's Thread.
  const forkAConversation = await finConversation(forkA)
  const finForked = await fork(forkAConversation, "fin fork")
  check("before: a fork of a Fin joins the Fin's Thread as a tab", finForked.thread === forkA.thread, finForked)
  const shiverBefore = await Promise.all([t, forked, plus].map(shiverWait))
  note(`before: Mako's check-in armed on the Thread, the fork, the +: ${JSON.stringify(shiverBefore)}`)
  // Case 5's older store: an Apex an older build gave a second conversation with `+`, its Fin still on the first.
  const apexOld = await start(project, "Apex old")
  const apexFin = await startFin(apexOld, "apex-fin")
  const madeApex = Promoted.safeParse(await call("mako:apex-promote", [apexOld.conversation, { name: "Old Apex", description: "An Apex an older build gave two conversations." }]))
  check("before: a Thread with a Fin is made an Apex", madeApex.success && madeApex.data.apex.thread === apexOld.thread, madeApex)
  const apexPlacement = Placement.parse(await call("mako:thread-create-session", [randomUUID(), apexOld.thread]))
  const apexNew = await start(project, "Apex new", { session: apexPlacement.session })
  check("before: + on the Apex adds a second conversation to it", apexNew.thread === apexOld.thread && (await groupOf(apexOld.thread))?.sessions.length === 2, await groupOf(apexOld.thread))
  const apexShiverBefore = await shiverWait(apexOld)
  note(`before: Mako's check-in armed on the Apex's first conversation: ${apexShiverBefore}`)
  await hold("before")
  await stopHost()

  // (B) After: the first open splits the Thread, and each Fin follows the Session that started it.
  note("AFTER: the default, a Thread is one conversation")
  await startHost(true)
  check("the store's copy from before the split was kept", existsSync(join(home, ".mako", "threads.sqlite.before-one-conversation")))
  const tAfter = await settledShot(t)
  const forkAfter = await settledShot(forked)
  const plusAfter = await settledShot(plus)
  check("the Thread keeps its id", tAfter.thread === t.thread, tAfter)
  check("the fork and the + are Threads of their own", new Set([tAfter.thread, forkAfter.thread, plusAfter.thread]).size === 3, [tAfter.thread, forkAfter.thread, plusAfter.thread])
  check("all three work in the same worktree", tAfter.cwd === t.cwd && forkAfter.cwd === t.cwd && plusAfter.cwd === t.cwd, [tAfter.cwd, forkAfter.cwd, plusAfter.cwd])
  check("the Thread holds no tabs any more", !(await groupOf(t.thread)), await groupOf(t.thread))
  const forkOrigin = await originOf(forkAfter.thread)
  check("the fork's Thread says where it came from", forkOrigin?.from === t.thread, forkOrigin)
  const plusOrigin = await originOf(plusAfter.thread)
  check("the + Thread says where it came from", plusOrigin?.from === t.thread, plusOrigin)
  const tShows = await shows(tAfter, [])
  check("after: the Thread lists no Fins", tShows.ok, tShows.found)
  // The fork the person made of a Fin before the split is a Thread beside that Fin now, listed with the fork's Fins.
  const finForkAfter = await settledShot(finForked)
  const forkShows = await shows(forkAfter, [forkA.thread, forkB.thread, finForkAfter.thread])
  check("after: the fork's Thread lists exactly its two Fins, and the Thread beside one of them", forkShows.ok, forkShows.found)
  const plusShows = await shows(plusAfter, [plusFin.thread])
  check("after: the + Thread lists exactly its one Fin", plusShows.ok, plusShows.found)
  // Case 5: the split leaves the Apex whole; its newest conversation leads, lists the Fin and alone hears it.
  note("CASE 5: the older store's Apex of two conversations, after the split")
  const apexOldAfter = await settledShot(apexOld)
  const apexNewAfter = await settledShot(apexNew)
  const apexGroup = await groupOf(apexOld.thread)
  check("the Apex is still one Thread with both conversations", apexOldAfter.thread === apexOld.thread && apexNewAfter.thread === apexOld.thread && apexGroup?.sessions.length === 2, { old: apexOldAfter.thread, new: apexNewAfter.thread, apexGroup })
  check("its newest conversation is the live one", apexGroup?.live === apexNew.session, apexGroup)
  const apexListed = await shows(apexNewAfter, [apexFin.thread])
  check("the newest conversation lists the Fin", apexListed.ok, apexListed.found)
  await wakesOnly(apexFin, word("APEXNEW"), word("APEXOLD"), "APEXREPORT")

  note("BESIDE A FIN, and Mako's check-in, after the split")
  check("the fork of the Fin is a Thread of its own", finForkAfter.thread !== forkA.thread, finForkAfter)
  const finForkUnder = await under(finForkAfter.thread, forkAfter)
  check("beside the Fin, under the fork that started it: never a row at the top of the list", finForkUnder.ok, finForkUnder.found)
  check("the earlier conversation of the Apex doesn't wait for the Shiver", !(await shiverWait(apexOldAfter)), (await snapshot(apexOld.conversation)).turnWait)
  check("nor does the Thread the split left with no Fins", !(await shiverWait(tAfter)), (await snapshot(t.conversation)).turnWait)
  // `+` on a Fin after the split: a Thread beside it under the same parent.
  const besidePlacement = Placement.parse(await call("mako:thread-create-session", [randomUUID(), forkB.thread]))
  check("+ on a Fin is a Thread of its own", besidePlacement.thread !== forkB.thread, besidePlacement)
  const besideFin = await start(t.cwd, "beside fin", { session: besidePlacement.session })
  const besideUnder = await under(besideFin.thread, forkAfter)
  check("under the Fin's parent, never at the top of the list", besideUnder.ok, besideUnder.found)
  // `+` on the fork's Thread, which works in the Thread's place: its header names the fork, not the place's owner.
  const besideForkPlacement = Placement.parse(await call("mako:thread-create-session", [randomUUID(), forkAfter.thread]))
  const besideFork = await start(t.cwd, "beside fork", { session: besideForkPlacement.session })
  const besideForkOrigin = await originOf(besideFork.thread)
  check("+ on the fork's Thread is opened beside the fork, not the place's owner", besideForkOrigin?.why === "new" && besideForkOrigin.from === forkAfter.thread, besideForkOrigin)
  await hold("split", true)
  const counted = await threadCount()
  await stopHost()

  note("AFTER, opened again: nothing changes")
  await startHost(true)
  const again = await Promise.all([t, forked, plus].map(settledShot))
  check("a second open keeps the same three Threads", same(again.map((each) => each.thread), [tAfter.thread, forkAfter.thread, plusAfter.thread]), again.map((each) => each.thread))
  check("and the same number of Threads", (await threadCount()) === counted, { before: counted, now: await threadCount() })
  const steady = await Promise.all([shows(again[0]!, []), shows(again[1]!, [forkA.thread, forkB.thread, finForkAfter.thread, besideFin.thread]), shows(again[2]!, [plusFin.thread])])
  check("and the same Fins in each", steady.every((each) => each.ok), steady.map((each) => each.found))

  // Case 1: a fork after the split is a Thread of its own with no Fins.
  note("CASE 1: fork the fork's Thread after the split")
  const refork = await fork(forkAfter, "refork")
  check("the fork is a new Thread", refork.thread !== forkAfter.thread && refork.thread !== t.thread, refork)
  check("in the same worktree", refork.cwd === t.cwd, refork.cwd)
  const reforkOrigin = await originOf(refork.thread)
  check("its origin is {why: fork, from: its source}", reforkOrigin?.why === "fork" && reforkOrigin.from === forkAfter.thread, reforkOrigin)
  const reforkShows = await shows(refork, [])
  check("it lists no Fins", reforkShows.ok, reforkShows.found)
  const sourceShows = await shows(forkAfter, [forkA.thread, forkB.thread, finForkAfter.thread, besideFin.thread])
  check("its source keeps its two, and the two Threads beside them", sourceShows.ok, sourceShows.found)

  // Case 2: the + Thread, which leads one Fin, made an Apex; + on it is a new conversation of the same Apex.
  note("CASE 2: promote the + Thread to an Apex, then + on it")
  const promoted = Promoted.safeParse(await call("mako:apex-promote", [plusAfter.conversation, { name: "Plus area", description: "The + conversation's area." }]))
  check("the + Thread is made an Apex, the same Thread", promoted.success && promoted.data.apex.thread === plusAfter.thread, promoted)
  const promotedShows = await shows(plusAfter, [plusFin.thread])
  check("its Fin stays, now the Apex's", promotedShows.ok, promotedShows.found)
  note(`Mako's check-in armed on the + conversation before + on its Apex: ${await shiverWait(plusAfter)}`)
  const second = Placement.parse(await call("mako:thread-create-session", [randomUUID(), plusAfter.thread]))
  check("+ on the Apex adds a conversation of the same Apex", second.thread === plusAfter.thread, second)
  const newer = await start(t.cwd, "newer", { session: second.session })
  check("the new conversation is the Apex's", newer.thread === plusAfter.thread, newer)
  check("the earlier conversation doesn't wait for the Shiver any more", !(await shiverWait(plusAfter)), (await snapshot(plusAfter.conversation)).turnWait)
  const group = await groupOf(plusAfter.thread)
  check("the Apex's newest conversation leads it", group?.live === newer.session && group.sessions.length === 2, group)
  const newerShows = await shows(newer, [plusFin.thread])
  check("the new conversation lists the Fin", newerShows.ok, newerShows.found)
  await wakesOnly(plusFin, word("NEWER"), word("PLUS"), "REPORT")
  await hold("cases", true)
  await hold("after")
}

/**
 * The person writes to the Fin; its report must reach the Apex's newest conversation (whose model's request carries
 * `newest`, its first word) and never the earlier one (`earlier`, without `newest`).
 */
async function wakesOnly(fin: { thread: string; conversation?: string }, newest: string, earlier: string, name: string): Promise<void> {
  if (!fin.conversation) return check("the Fin's conversation is known, to make it report", false, fin)
  const before = heard.length
  const reported = await say(fin.conversation, name)
  const woke = await until(() => heard.slice(before).some((text) => text.includes(reported) && text.includes(newest)), 120_000)
  check("the Fin's report wakes the newest conversation", woke, heard.slice(before).map((text) => text.slice(-300)))
  await pause(10_000)
  const earlierWoke = heard.slice(before).some((text) => text.includes(reported) && text.includes(earlier) && !text.includes(newest))
  check("the earlier conversation is history: it isn't woken", !earlierWoke)
}

/** A conversation's Thread, Session and folder as the host reads them now. */
async function settledShot(of: Conversation): Promise<Conversation> {
  let shot = await snapshot(of.conversation)
  await until(async () => {
    shot = await snapshot(of.conversation)
    return Boolean(shot.threadId && shot.session)
  }, 60_000)
  return { ...of, thread: shot.threadId ?? "", session: shot.sessionId ?? of.session, cwd: shot.session?.cwd ?? "" }
}

let failure: unknown
try {
  await runProof()
} catch (error) {
  failure = error
  console.error(error)
}
await run("grep", ["-E", "one-conversation|thread-split|split", join(dataRoot, "logs", "host.log")]).then(({ stdout }) => console.log(stdout.split("\n").slice(-12).join("\n")), () => undefined)
await stopHost(false)
await model.close()
scratch.dispose()
const passed = checks.filter((each) => each.ok).length
console.log(`${passed} of ${checks.length} checks passed${failure ? ", and the run stopped early" : ""}`)
if (!keep) await rm(root, { recursive: true, force: true })
process.exit(failure || passed !== checks.length ? 1 : 0)
