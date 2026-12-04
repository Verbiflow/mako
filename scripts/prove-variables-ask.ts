import "./lib/scratch-git.mjs"
// An agent's request for a variable only the person has (`environment_variables` `request`), on each harness's own
// build as Mako pins it (`harness-builds.ts`, downloaded and sha256-checked into the proof's scratch home), as Mako's
// live driver launches it in a sealed home against the scripted model. The model calls the request through its
// harness's MCP client on the real conversation server and hears that the person was asked; the proof then does what
// the card does (the value written as Settings writes it, the project turned on here, the ask allowed), and Mako's note
// "Provided STRIPE_KEY" reaches the model's next request. The value is in no model request and no driver event, the next
// app's environment has it, and what a host records of that app's output hides it.
//
// With `--together a,b`, two harnesses' Threads of one project ask for the same name at once: their asks share a cause
// (`askCause`), the person's one answer writes the value once and allows each, and both hear it was provided.
//
//   npx tsgo -b packages/host && npx tsx scripts/prove-variables-ask.ts --root <empty folder> [harness ...] [--together a,b] [--evidence <file>]
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { basename, join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs, promisify } from "node:util"
import { Git } from "@mako/git"
import { hiddenValue, type VariableListing, type VariablePut } from "@mako/protocol/variables"
import type { AgentAsk } from "@mako/host/contracts/agent-asks"
import { askCause } from "@mako/host/contracts/ask-causes"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { AppKeySchema, type ThreadEnvironment } from "@mako/host/contracts/thread-environments"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AgentAskGate } from "@mako/host/conversations/agent-ask-gate"
import { redactHeld, VariableValues } from "@mako/host/base/variable-values"
import { HARNESS_BUILDS } from "@mako/host/harnesses/harness-builds"
import { isPinnedBuild, PinnedBuilds, pinnedExecutable } from "@mako/host/harnesses/pinned-builds"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { applyThreadEnvironment } from "@mako/host/workspaces/thread-environment"
import { ProjectVariables, VariableAsks, registerVariableTools, type VariablesStore } from "@mako/host/workspaces/project-variables"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { root: { type: "string" }, evidence: { type: "string" }, together: { type: "string" } } })
assert.ok(options.root, "Pass --root <new scratch folder>")
const root = resolve(options.root)
await mkdir(root, { recursive: true })
assert.equal((await readdir(root)).length, 0, `${root} isn't empty: give the proof a folder of its own`)
const HARNESSES = ["claude", "codex", "opencode", "grok", "devin", "antigravity"] as const
const pair = options.together?.split(",")
assert.ok(!pair || pair.length === 2, "--together names two harnesses: a,b")
const harnesses = pair ?? (positionals.length ? positionals : [...HARNESSES])

// Mako's own builds, and nothing of the person's: their folder named for this process and every harness, a bare PATH.
const store = join(root, "home", ".mako", "harness-builds")
await mkdir(store, { recursive: true })
process.env.MAKO_HARNESS_BUILDS = store
// Node's own folder holds whatever the person installed with npm (a `codex`, a `grok`): PATH names a folder with Node
// alone instead, and the system's (`lsof`, which a scratch folder's check runs, is in /usr/sbin).
const nodeOnly = join(root, "node-bin")
await mkdir(nodeOnly, { recursive: true })
await symlink(process.execPath, join(nodeOnly, "node"))
process.env.PATH = `${nodeOnly}:/usr/bin:/bin:/usr/sbin:/sbin`
for (const name of ["CODEX_EXECUTABLE", "CLAUDE_CODE_EXECUTABLE", "OPENCODE_BIN_PATH", "DEVIN_CLI_PATH"]) delete process.env[name]
const builds = new PinnedBuilds({ root: store })
const versions = new Map<string, string>()
for (const harness of harnesses) {
  const placed = await builds.install(harness)
  assert.ok(isPinnedBuild(placed.executable), `${harness}'s build is in the proof's folder`)
  assert.equal(placed.version, HARNESS_BUILDS.builds[harness]?.version, `${harness} is the pinned version`)
  versions.set(harness, placed.version)
  console.log(`${harness} ${placed.version}: ${placed.executable}`)
}
// Claude Code's driver runs the Agent SDK's build unless told: here, Mako's copy of the same version.
const claude = pinnedExecutable("claude")
if (claude) process.env.CLAUDE_CODE_EXECUTABLE = claude
/** What a harness's launch is told besides its sandbox: the builds folder, and Claude Code's copy in it. */
const pinnedEnv = { MAKO_HARNESS_BUILDS: store, ...claude && { CLAUDE_CODE_EXECUTABLE: claude } }

const NAME = "STRIPE_KEY"
const SECRET = "sk_test_Proof-41c9a7-Held-Value-7f3k"
const REPOSITORY = "https://github.com/acme/shop"
const DEVICE = "proof-mac"
const THREAD = ThreadIdSchema.parse("6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b")
const ASKED = `Asked the person for ${NAME}`
const PROVIDED = `Provided ${NAME}`
const run = promisify(execFile)
const git = new Git()

/** The account's variables in memory, as the gateway keeps them: names listed, values only to a device turned on. */
function account(): VariablesStore {
  const kept = new Map<string, { listing: VariableListing; value: string }>()
  const here = new Set<string>()
  return {
    list: async () => ({ variables: [...kept.values()].map((each) => structuredClone(each.listing)), local: { devices: [...here] } }),
    put: async (put: VariablePut) => {
      const listing: VariableListing = { name: put.name, scope: put.scope, updatedAt: Date.now(), updatedBy: { kind: "device", name: "Proof Mac" } }
      kept.set(`${put.scope}:${put.name}`, { listing, value: put.value })
      return structuredClone(listing)
    },
    remove: async (name, scope) => kept.delete(`${scope}:${name}`),
    here: async (_repository, on) => {
      if (on) here.add(DEVICE)
      else here.delete(DEVICE)
      return [...here]
    },
    take: async () => ({ variables: Object.fromEntries([...kept.values()].map((each) => [each.listing.name, each.value])), versions: {} }),
  }
}

/** The request, as each harness's model calls a tool of the `mako` server (`prove-mako-layer-live.ts`'s `probeSteps`). */
function requestSteps(harness: string): NonNullable<ScriptedReply["call"]>[] {
  const tool = "environment_variables"
  const args = { action: "request", names: [NAME], why: "The checkout tests charge a test card.", scope: "project" }
  const id = "call_request"
  switch (harness) {
    case "claude": return [{ id: "call_search", name: "ToolSearch", arguments: { query: `select:mcp__mako__${tool}`, max_results: 1 } }, { id, name: `mcp__mako__${tool}`, arguments: args }]
    case "codex": return [{ id, name: "exec", input: `text(JSON.stringify(await tools.mcp__mako__${tool}(${JSON.stringify(args)})))` }]
    case "opencode": return [{ id, name: "execute", arguments: { code: `return await tools.mako.${tool}(${JSON.stringify(args)})` } }]
    case "grok": return [{ id, name: `mako__${tool}`, arguments: args }]
    case "devin": return [{ id, name: "mcp_call_tool", arguments: { server_name: "mako", tool_name: tool, arguments: args } }]
    case "antigravity": return [{ id, name: `mcp_mako_${tool}`, arguments: { ...args, toolSummary: "Ask for the key" } }]
    default: throw new Error(`no request call for ${harness}`)
  }
}

/** The harness programs among this process's descendants: the executable each ran from, read off `ps` as they run. */
const HARNESS_PROGRAMS = new Set(["claude", "codex", "opencode", "grok", "devin", "antigravity", "agy"])

function watchHarnessProcesses(): () => Promise<string[]> {
  const seen = new Set<string>()
  let running = true
  const look = async () => {
    const { stdout } = await run("/bin/ps", ["-axww", "-o", "pid=,ppid=,args="]).catch(() => ({ stdout: "" }))
    const rows = stdout.split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter((match) => match !== null)
    const children = new Map<number, number[]>()
    for (const [, pid, ppid] of rows) children.set(Number(ppid), [...(children.get(Number(ppid)) ?? []), Number(pid)])
    const ours = new Set<number>()
    const walk = (pid: number) => {
      for (const child of children.get(pid) ?? []) {
        if (ours.has(child)) continue
        ours.add(child)
        walk(child)
      }
    }
    walk(process.pid)
    for (const [, pid, , args] of rows) {
      if (!ours.has(Number(pid))) continue
      const [first = "", second = ""] = args.split(/\s+/)
      const program = basename(first) === "node" ? second : first
      if (HARNESS_PROGRAMS.has(basename(program))) seen.add(program)
    }
  }
  const loop = (async () => {
    while (running) {
      await look()
      await delay(300)
    }
  })()
  return async () => {
    running = false
    await loop
    return [...seen]
  }
}

interface Proven {
  harness: string
  /** Every harness program this run started, by the path it ran from: each must be Mako's copy. */
  observed: string[]
  version: string | undefined
  build: string | undefined
  /** The tool's answer reached the model. */
  asked: boolean
  /** One person-only ask was raised, for the name. */
  ask: string | undefined
  /** Mako's note reached the model's next request. */
  provided: boolean
  /** The value in any model request or driver event. */
  leaked: string[]
  /** The next app's environment held the value, and the recorded output hid it. */
  app: boolean
  hidden: boolean
  failures: string[]
}

/** The person's side: the account, this host's values, the asks each Thread raised, Mako's notes, and the project. */
interface Person {
  project: string
  values: VariableValues
  variables: ProjectVariables
  gate: AgentAskGate
  asks: VariableAsks
  /** Each conversation's open asks, as its control keeps them. */
  kept: Map<string, AgentAsk[]>
  notes: Map<string, string[]>
  /** How many values went up to the account. */
  writes: () => number
}

async function person(project: string): Promise<Person> {
  await mkdir(project, { recursive: true })
  await rm(join(project, ".git"), { recursive: true, force: true })
  await run("git", ["init", "-q"], { cwd: project })
  const values = new VariableValues()
  const accountStore = account()
  let writes = 0
  const counted: VariablesStore = {
    ...accountStore,
    put: async (put) => {
      writes += 1
      return accountStore.put(put)
    },
  }
  const variables = new ProjectVariables({ git, values, account: async () => ({ store: counted, device: DEVICE }), repositoryOf: async () => REPOSITORY })
  const kept = new Map<string, AgentAsk[]>()
  const of = (id: string) => kept.get(id) ?? kept.set(id, []).get(id)!
  const gate = new AgentAskGate({
    open: (id) => of(id),
    raise: (id, ask) => void of(id).push(ask),
    settle: (id, ask) => {
      const list = of(id)
      const at = list.findIndex((each) => each.id === ask)
      return at < 0 ? undefined : list.splice(at, 1)[0]
    },
  })
  const notes = new Map<string, string[]>()
  const asks = new VariableAsks({ variables, ask: (id, want, same) => gate.ask(id, want, same), tell: async (id, _key, text) => void notes.set(id, [...(notes.get(id) ?? []), text]) })
  gate.runs = { variables: (id, want, ask) => asks.provided(id, want, ask) }
  return { project, values, variables, gate, asks, kept, notes, writes: () => writes }
}

/** The person's one answer: the value written as Settings writes it, the project on here, then each ask of its cause allowed. */
async function answer(of: Person): Promise<void> {
  await of.variables.write(of.project, { name: NAME, scope: "project", value: SECRET })
  await of.variables.setHere(of.project, true)
  const cause = [...of.kept.values()].flat().map((ask) => askCause(ask.want)).find(Boolean)
  for (const [conversation, open] of of.kept)
    // Each allow settles its ask out of `open`: walk a copy taken first.
    for (const ask of open.slice()) if (askCause(ask.want) === cause) assert.equal((await of.gate.answer(conversation, ask.id, true)).outcome, "answered")
}

/** Runs `work` once every one of `count` callers has arrived (or the wait ran out), and hands each its one result. */
function together(count: number, work: () => Promise<void>): () => Promise<void> {
  let arrived = 0
  const all = Promise.withResolvers<void>()
  let ran: Promise<void> | undefined
  return async () => {
    if (++arrived === count) all.resolve()
    await Promise.race([all.promise, delay(180_000)])
    ran ??= work()
    await ran
  }
}

async function prove(harness: string, driver: ProviderLiveDriver, sandbox: Sandbox, side: Person, answered: () => Promise<void>): Promise<Proven> {
  const proven: Proven = { harness, observed: [], version: versions.get(harness), build: pinnedExecutable(harness) ?? undefined, asked: false, ask: undefined, provided: false, leaked: [], app: false, hidden: false, failures: [] }
  const { values, variables } = side
  const id = randomUUID()
  const tools = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [(server, conversationId) =>
    registerVariableTools(server, { onMachine: false, cwd: () => side.project, thread: () => THREAD, variables, asks: side.asks }, conversationId)])

  const steps = requestSteps(harness)
  const bodies: string[] = []
  let ended = 0
  const next = (body: string): ScriptedReply => {
    bodies.push(body)
    const call = steps.shift()
    if (call) return { call }
    ended += 1
    return { text: body.includes(PROVIDED) ? "Thanks, I'll use it from the next app I start." : "I'll wait for the key." }
  }
  // Each launch's environment as a host gives one of Mako's copies: its updater off, the copy first on PATH.
  const env: NodeJS.ProcessEnv = await builds.launch(harness, { ...sandbox.env, ...pinnedEnv }, true)
  let close: () => Promise<void>
  if (harness === "antigravity") {
    const model = await scriptedModel({ reply: next })
    Object.assign(env, { GEMINI_API_KEY: "variables-proof", GOOGLE_GEMINI_BASE_URL: model.url, AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" })
    close = model.close
  } else if (harness === "devin") {
    const model = await scriptedWindsurf({ reply: next, allowsMcp: true })
    await pointAt(harness, sandbox, model.url, env, "variables-proof")
    close = model.close
  } else {
    const model = await scriptedModel({ reply: next, answers: SCRIPTED_GETS })
    await pointAt(harness, sandbox, model.url, env, "variables-proof")
    if (harness === "codex") env.CODEX_HOME = join(sandbox.home, ".codex")
    close = model.close
  }
  const threadEnvironment: ThreadEnvironment = {
    app: AppKeySchema.parse("folder-0000000000000001"), thread: THREAD,
    host: "127.0.0.1", port: 45_000, ports: 10, dataDir: join(sandbox.root, "data"), threadDataDir: join(sandbox.root, "thread"),
  }
  const events: LiveDriverEvent[] = []
  const turn = () => ({ operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
  const until = async (done: () => boolean, ms = 120_000) => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline && !done()) await delay(100)
    return done()
  }
  const watched = watchHarnessProcesses()
  let ran: string[] = []
  try {
    await driver.start(sandbox.project, admitted(harness, {
      conversationId: id, modeId: "access:full", conversationTools: tools.mint(id, id), threadEnvironment, nativeRouting: () => ({ role: "thread" as const }),
      emit: (event) => {
        events.push(event)
        if (event.type === "live-permission") {
          const option = event.request.options?.find((candidate) => /allow/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
          if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
        }
      },
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    await driver.prompt(id, `You need ${NAME} for the checkout tests: ask the person for it with environment_variables.`, [], undefined, turn())
    proven.asked = await until(() => ended >= 1 && bodies.some((body) => body.includes(ASKED)))
    const raised = side.kept.get(id)?.[0]
    proven.ask = raised?.want.kind === "variables" ? raised.want.names.join(",") : undefined
    if (!proven.ask) throw new Error("no ask was raised")
    await delay(1_000)
    await answered()
    const note = side.notes.get(id)?.at(-1)
    if (!note) throw new Error("Mako's note never came")
    // Mako's note, as the next turn: `noteFromMako` queues it in the conversation.
    await driver.prompt(id, note, [], undefined, turn())
    proven.provided = await until(() => ended >= 2 && bodies.some((body) => body.includes(PROVIDED)))
    await delay(500)
    // The next app: its environment from the Thread's values, its output as a host records it.
    const appEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH }
    applyThreadEnvironment(appEnv, { ...threadEnvironment, variables: await variables.prepare(side.project, THREAD) })
    const printed = (await run("/bin/sh", ["-c", `printf '%s' "$${NAME}"`], { env: appEnv })).stdout
    proven.app = printed === SECRET
    proven.hidden = redactHeld(`app log: ${printed}`, values.redaction()) === `app log: ${hiddenValue(NAME)}`
  } finally {
    ran = await watched()
    await Promise.resolve(driver.close(id)).catch(() => {})
    await close()
    await tools.close?.()
  }
  const own = new Set([harness, ...harness === "antigravity" ? ["agy"] : []])
  proven.observed = ran.filter((path) => own.has(basename(path)))
  if (!proven.observed.length) proven.failures.push(`no ${harness} process was seen running`)
  for (const path of proven.observed) if (!isPinnedBuild(path)) proven.failures.push(`${harness} ran from ${path}, not Mako's copy`)
  proven.leaked = [...bodies.map((body, index) => body.includes(SECRET) ? `model request ${index + 1}` : ""), JSON.stringify(events).includes(SECRET) ? "driver events" : ""].filter(Boolean)
  if (!proven.build || !isPinnedBuild(proven.build)) proven.failures.push(`${harness} didn't resolve to Mako's copy`)
  if (!proven.asked) proven.failures.push("the tool's answer never reached the model")
  if (proven.ask !== NAME) proven.failures.push("no ask for the name was raised")
  if (!proven.provided) proven.failures.push("Mako's note never reached the model")
  if (proven.leaked.length) proven.failures.push(`the value reached ${proven.leaked.join(", ")}`)
  if (!proven.app) proven.failures.push("the next app's environment lacked the value")
  if (!proven.hidden) proven.failures.push("the app's recorded output didn't hide the value")
  return proven
}

const drivers = sealedDrivers()
const results: Proven[] = []
const failed = (harness: string, why: string): Proven => ({ harness, observed: [], version: versions.get(harness), build: undefined, asked: false, ask: undefined, provided: false, leaked: [], app: false, hidden: false, failures: [why] })
const report = (proven: Proven) => console.log(`${proven.failures.length ? "FAIL" : "PASS"} ${proven.harness} ${proven.version}${proven.failures.map((failure) => `\n  - ${failure}`).join("")}`)
let shared: Person | undefined
try {
  if (pair) {
    // Two Threads of one project ask at once; the person answers once.
    shared = await person(join(root, "shop"))
    const side = shared
    const once = together(2, () => answer(side))
    const proven = await Promise.all(pair.map((harness) => {
      const driver = drivers.get(harness)
      if (!driver?.available(process.cwd())) return failed(harness, "its pinned build isn't available to its driver")
      return sandboxed("mako-variables-ask", harness, (sandbox) => prove(harness, driver, sandbox, side, once)).catch((error: Error) => failed(harness, error.message))
    }))
    for (const each of proven) {
      results.push(each)
      report(each)
    }
  } else {
    for (const harness of harnesses) {
      const driver = drivers.get(harness)
      if (!driver) throw new Error(`no driver for ${harness}`)
      if (!driver.available(process.cwd())) {
        results.push(failed(harness, "its pinned build isn't available to its driver"))
        continue
      }
      const proven = await sandboxed("mako-variables-ask", harness, async (sandbox) => {
        const side = await person(sandbox.project)
        return prove(harness, driver, sandbox, side, () => answer(side))
      }).catch((error: Error) => failed(harness, error.message))
      results.push(proven)
      report(proven)
    }
  }
} finally {
  for (const driver of drivers.values()) await driver.stop?.()
  git.close()
}
if (shared) {
  const writes = shared.writes()
  console.log(`\nTogether: ${pair!.join(" and ")} asked for ${NAME} in one project; the person's one answer wrote it ${writes === 1 ? "once" : `${writes} times`} and allowed both.`)
  if (writes !== 1) results[0]!.failures.push(`the value went up ${writes} times, not once`)
}
console.log("\n| harness | pinned build | ran from | asked | ask raised | told provided | value in model/events | next app has it | recorded output hides it |\n|---|---|---|---|---|---|---|---|---|")
for (const each of results) console.log(`| ${each.harness} | ${each.version} | ${each.observed.map((path) => path.replace(store, "<builds>")).join(", ") || "none"} | ${each.asked} | ${each.ask ?? "none"} | ${each.provided} | ${each.leaked.length ? each.leaked.join(", ") : "nowhere"} | ${each.app} | ${each.hidden} |`)
if (options.evidence) await writeFile(options.evidence, JSON.stringify(results, null, 1))
assert.deepEqual(results.filter((each) => each.failures.length).map((each) => each.harness), [], "every harness heard the request through")
