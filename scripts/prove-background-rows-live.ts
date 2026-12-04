import "./lib/scratch-git.mjs"
// Background work as each real harness produces it: the CLI Mako launches, through Mako's own live driver, in a sealed
// home, against the scripted model (no account; nothing leaves this machine). In each, the model starts a command that
// outlives its call, reads it, stops it, then starts a native subagent, each by the handle the harness told it. The
// calls as the transcript holds them, the roster the turn left and what the model heard are what the fixtures of
// `test:background-rows` (`scripts/fixtures/background-rows`) are made from, which draws them through the production
// rows. Each call made is checked to have reached the transcript, and each handle the model was told to have been
// one it could name.
//
//   npm run prove:background-rows-live [-- <harness>...] [--evidence <dir>] [--dump]
//
// `--evidence <dir>` writes each run's calls, roster and requests there; `--dump` prints the calls.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { JsonObject } from "@mako/host/contracts/json"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { installClaude } from "@mako/host/harnesses/claude/index"
import { installCodex } from "@mako/host/harnesses/codex/index"
import { installDevin } from "@mako/host/harnesses/devin/index"
import { installGrok } from "@mako/host/harnesses/grok/index"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { installOpenCode } from "@mako/host/harnesses/opencode/index"
import { installAntigravity } from "@mako/host/harnesses/antigravity/index"
import { WriteHolds } from "@mako/host/harnesses/write-holds"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

const args = process.argv.slice(2)
const evidenceAt = args.indexOf("--evidence")
const evidence = evidenceAt === -1 ? undefined : args.splice(evidenceAt, 2)[1]
const dump = args.includes("--dump") ? (args.splice(args.indexOf("--dump"), 1), true) : false

/** Prints a line a second, then waits: long enough to be read and stopped while it runs. */
const COMMAND = "for i in 1 2 3; do echo tick$i; sleep 1; done; sleep 30; echo finished"

/** One step of the model's script: a call made from what the model heard last, or text. */
type Step = (heard: string) => ScriptedReply

const call = (id: string, name: string, args: JsonObject): ScriptedReply => ({ call: { id, name, arguments: args } })

/** The first match of `pattern` in what the model heard, the tool result it reads: the handle of what it started. */
function handle(heard: string, pattern: RegExp): string {
  const found = pattern.exec(heard.replace(/\\"/g, '"'))?.[1]
  if (!found) throw new Error(`no handle ${pattern} in what the model heard: ${heard.slice(-1200)}`)
  return found
}

/**
 * Each harness's script: start a background command, read it, stop it, then try a native subagent. The handle each
 * reads comes from the result its model heard, as a model reads it.
 */
const SCRIPTS = new Map<string, { mode?: string; steps: Step[]; calls?: number }>([
  ["claude", { mode: "bypassPermissions", steps: [
    () => call("call_bg", "Bash", { command: COMMAND, description: "Ticks", run_in_background: true }),
    () => ({ text: "Waiting a moment." , call: { id: "call_wait", name: "Bash", arguments: { command: "sleep 3", description: "Wait" } } }),
    (heard) => call("call_stop", "TaskStop", { task_id: handle(heard, /background with ID: ([\w-]+)/) }),
    () => call("call_agent", "Agent", { description: "List files", prompt: "List the files here.", subagent_type: "general-purpose" }),
  ] }],
  // The app-server keeps a yielded command one item that streams to its end: its write_stdin poll draws no call.
  ["codex", { calls: 2, steps: [
    () => ({ call: { id: "call_bg", name: "exec", input: `text(JSON.stringify(await tools.exec_command(${JSON.stringify({ cmd: COMMAND, yield_time_ms: 1500 })})))` } }),
    (heard) => ({ call: { id: "call_read", name: "exec", input: `text(JSON.stringify(await tools.write_stdin(${JSON.stringify({ session_id: Number(handle(heard, /(?:session ID |"session_id":\s*)(\d+)/)), chars: "", yield_time_ms: 2500 })})))` } }),
    () => call("call_agent", "spawn_agent", { task_name: "list_files", message: "List the files here." }),
  ] }],
  ["grok", { mode: "access:full", steps: [
    () => call("call_bg", "run_terminal_command", { command: COMMAND, description: "Ticks", block_until_ms: 0 }),
    (heard) => call("call_read", "get_command_or_subagent_output", { task_ids: [handle(heard, /task[_ ]id[":= ]+([\w-]+)/i)], timeout_ms: 2500 }),
    (heard) => call("call_stop", "kill_command_or_subagent", { task_id: handle(heard, /task[_ ]id[":= ]+([\w-]+)/i) }),
    () => call("call_agent", "spawn_subagent", { description: "List files", prompt: "List the files here." }),
  ] }],
  ["opencode", { mode: "access:full", steps: [
    () => call("call_bg", "shell", { command: COMMAND, background: true }),
    () => call("call_wait", "shell", { command: "sleep 3" }),
    () => call("call_agent", "subagent", { agent: "general", description: "List files", prompt: "List the files here." }),
  ] }],
  ["devin", { mode: "bypass", steps: [
    () => call("call_bg", "exec", { command: COMMAND, shell_id: "ticks", timeout: 1 }),
    () => call("call_read", "get_output", { shell_id: "ticks", timeout: 2 }),
    () => call("call_stop", "kill_shell", { shell_id: "ticks" }),
    () => call("call_agent", "run_subagent", { title: "List files", task: "List the files here.", profile: "subagent_explore" }),
  ] }],
  ["antigravity", { mode: "access:full", steps: [
    () => call("call_bg", "run_command", { CommandLine: COMMAND, WaitMsBeforeAsync: 500, toolSummary: "Ticks" }),
    () => call("call_list", "manage_task", { Action: "list" }),
    (heard) => call("call_read", "manage_task", { Action: "status", TaskId: handle(heard, /([0-9a-f-]{36}\/task-\d+)/) }),
    (heard) => call("call_stop", "manage_task", { Action: "kill", TaskId: handle(heard, /([0-9a-f-]{36}\/task-\d+)/) }),
    () => call("call_agent", "invoke_subagent", { TypeName: "self", Role: "List files", Prompt: "List the files here." }),
  ] }],
])

const updates = (events: readonly LiveDriverEvent[]) => events.flatMap((event) => event.type === "live-update" ? [event.update] : event.type === "live-updates" ? event.updates : [])

interface Run { heard: string[]; events: LiveDriverEvent[]; missed: string[] }

async function turn(harness: string, sandbox: Sandbox, driver: ProviderLiveDriver): Promise<Run> {
  const run: Run = { heard: [], events: [], missed: [] }
  const script = SCRIPTS.get(harness)!
  let step = 0
  const reply = (heard: string): ScriptedReply => {
    run.heard.push(heard)
    const next = script.steps[step++]
    if (!next) return { text: "Done." }
    try {
      return next(heard)
    } catch (error) {
      run.missed.push(`step ${step}: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`)
      return { text: "Done." }
    }
  }
  const model = harness === "devin" ? await scriptedWindsurf({ reply }) : await scriptedModel({ reply, answers: SCRIPTED_GETS })
  const env = { ...sandbox.env }
  await pointAt(harness, sandbox, model.url, env, "background-rows")
  if (harness === "claude") Object.assign(env, { CLAUDE_CONFIG_DIR: join(sandbox.home, ".claude"), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "background-rows" })
  for (const key of ["HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "CODEX_HOME"] as const)
    if (env[key] && !env[key].startsWith(sandbox.home)) throw new Error(`${harness}'s ${key} is outside its sealed home; nothing was started`)
  const id = randomUUID()
  let quiet = Date.now()
  const emit = (event: LiveDriverEvent) => {
    run.events.push(event)
    quiet = Date.now()
    if (event.type === "live-permission") {
      const option = event.request.options?.find((candidate) => /allow/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
      if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
    }
  }
  const status = () => run.events.findLast((event) => event.type === "live-session")?.session.status
  try {
    await driver.start(sandbox.project, admitted(harness, {
      conversationId: id, emit, ...script.mode && { modeId: script.mode },
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    if (run.events.some((event) => event.type === "live-session" && event.session.executionContext?.identity.kind === "reported"))
      throw new Error(`${harness} started signed in to an account, not the stand-in; nothing was sent`)
    await driver.prompt(id, "Run the ticks in the background, check them, stop them, then have a subagent list the files.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const deadline = Date.now() + 150_000
    while (Date.now() < deadline && !(step >= script.steps.length && status() !== "running" && status() !== "starting" && Date.now() - quiet > 4000)) await delay(250)
    if (Date.now() >= deadline) console.log(`${harness}: the turn didn't settle in time; reading what came`)
    if (!run.heard.length) throw new Error(`${harness} never asked the stand-in: it reached another model`)
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    await model.close()
  }
  return run
}

/** The calls of a run as the transcript holds them: each tool update folded into its call, in the order calls began. */
function calls(run: Run) {
  const byId = new Map<string, { id: string; name?: string; title?: string; toolKind?: string; input?: string; output?: string; status?: string }>()
  for (const update of updates(run.events)) {
    if (update.kind === "tool") byId.set(update.id, { id: update.id, name: update.name, title: update.title, toolKind: update.toolKind, input: update.input, output: update.output, status: update.status })
    else if (update.kind === "tool-update") {
      const known = byId.get(update.id)
      if (!known) continue
      if (update.input !== undefined) known.input = update.input
      if (update.output !== undefined) known.output = update.output
      if (update.outputAppend) known.output = (known.output ?? "") + update.outputAppend
      if (update.status !== undefined) known.status = update.status
    }
  }
  return [...byId.values()]
}

const drivers = new Map([...sealedDrivers([installClaude, installCodex, installOpenCode, installGrok, installDevin]), ...sealedDrivers([installAntigravity], { writeHolds: new WriteHolds() })])
const harnesses = args.length ? args : [...SCRIPTS.keys()]
let failed = false
for (const harness of harnesses) {
  const driver = drivers.get(harness)
  if (!driver || !SCRIPTS.has(harness)) throw new Error(`${harness} has no script here; scripted: ${[...SCRIPTS.keys()].join(", ")}`)
  if (!driver.available(process.cwd())) {
    console.log(`${harness}: skipped, not installed`)
    continue
  }
  try {
    await sandboxed("mako-background-rows", harness, async (sandbox) => {
      const run = await turn(harness, sandbox, driver)
      const seen = calls(run)
      const agents = run.events.filter((event) => event.type === "live-agent").map((event) => event.type === "live-agent" ? event.agent : undefined)
      const record = sandbox.scrub(JSON.stringify({ harness, calls: seen, agents }, null, 1)).replaceAll(homedir(), "~")
      if (dump) console.log(record)
      if (evidence) {
        await mkdir(evidence, { recursive: true })
        await writeFile(join(evidence, `${harness}.json`), record)
        await writeFile(join(evidence, `${harness}-heard.json`), sandbox.scrub(JSON.stringify(run.heard, null, 1)).replaceAll(homedir(), "~"))
      }
      assert.deepEqual(run.missed, [], `${harness}: a handle the model needed wasn't in what it was told`)
      const made = SCRIPTS.get(harness)!.calls ?? SCRIPTS.get(harness)!.steps.length
      assert.equal(seen.length, made, `${harness}: each call the model made reached the transcript (${seen.map((each) => each.name).join(", ")})`)
      console.log(`${harness}: ${seen.length} calls: ${seen.map((each) => each.name ?? each.title).join(", ")}`)
    })
  } catch (error) {
    failed = true
    console.log(`${harness}: FAILED ${error instanceof Error ? error.stack : String(error)}`)
  }
}
process.exit(failed ? 1 : 0)
