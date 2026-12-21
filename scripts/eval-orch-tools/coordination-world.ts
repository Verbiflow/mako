import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { invokeRuntime } from "@mako/host/transport/connection"
import type { SessionSettings } from "@mako/sessions/settings"
import { benchHostReady, startBenchHost, type BenchHost } from "../lib/bench-host.ts"
import { makoToolCalls } from "../lib/mako-tool-calls.ts"
import { pinnedProofPath } from "../lib/pinned-processes.ts"
import { assertOwnHarnessStores } from "../lib/proof-host.ts"
import { processesUsingSync } from "../lib/scratch-processes.mjs"
import { assertScratchEnvironment, readPersonSignIns, scratchKeychain, seedScratchHome, type ScratchHome } from "../scratch-harness-home.ts"
import { pointAt, SCRIPTED_GETS, shellCall } from "../scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "../scripted-model.ts"
import { scriptedWindsurf } from "../scripted-windsurf.ts"
import type { ScriptStep } from "./coordination-cases.ts"

/**
 * The host a coordination run works on: this checkout's build, in a scratch home and data root of its own, with Mako's
 * own pinned harness builds and nothing of the person's on its `PATH`. `scripted` points every harness at a stand-in
 * model, so a run needs no sign-in and costs nothing; `live` copies the person's access tokens as every proof here
 * does (`seedScratchHome`), and each Fin runs on the cheap model named for its harness.
 */

/** One agent of a scripted run: what marks its conversation, and the calls it makes. */
export interface ScriptedAgent {
  /** In this agent's conversation and in no other's. A lead's is asked first: it also writes its Fins' marks. */
  mark: string
  harness: string
  steps: readonly ScriptStep[]
}

/** A model request a scripted agent made: when, and how much it carried. */
export interface ModelRequest {
  mark: string
  at: number
  characters: number
}

const Block = z.object({
  type: z.string(), at: z.number().optional(), endedAt: z.number().optional(), text: z.string().optional(), name: z.string().optional(), title: z.string().optional(),
  status: z.string().optional(), input: z.string().optional(), output: z.string().optional(), requestId: z.string().optional(), steeringFor: z.string().optional(),
}).loose()
export type Block = z.infer<typeof Block>
const Request = z.object({
  id: z.string(), text: z.string().default(""), status: z.string(), createdAt: z.number().optional(), dispatchedAt: z.number().optional(), error: z.string().optional(),
  actor: z.object({ kind: z.string() }).loose().optional(),
  digest: z.object({ notices: z.array(z.object({ id: z.string(), report: z.object({ id: z.string() }).loose() }).loose()) }).loose().optional(),
}).loose()
export type Request = z.infer<typeof Request>
export const Tokens = z.object({ input: z.number(), cacheRead: z.number(), cacheWrite: z.number(), output: z.number() }).loose()
export type Tokens = z.infer<typeof Tokens>
export const Snapshot = z.object({
  session: z.object({ status: z.string(), error: z.string().optional(), settings: z.object({ model: z.string().optional() }).loose().optional(), usage: z.object({ used: z.number().optional(), tokens: Tokens.optional(), cost: z.object({ amount: z.number() }).loose().optional() }).loose().optional() }).loose(),
  requests: z.array(Request).default([]),
  blocks: z.array(Block).default([]),
  nativeAgents: z.object({ agents: z.array(z.object({ child: z.object({ name: z.string().optional(), conversation: z.string().optional(), state: z.object({ kind: z.string() }).loose().optional() }).loose().optional() }).loose()) }).loose().optional(),
}).loose()
export type Snapshot = z.infer<typeof Snapshot>
const AccountsAnswer = z.object({ accounts: z.array(z.object({ harness: z.string(), name: z.string() }).loose()) }).loose()

/** Harnesses with no stand-in for their model: they run only `live`. */
export const LIVE_ONLY: ReadonlySet<string> = new Set(["cursor"])

/** The mode with no approvals, by the harness's own id where it lists its own (`mako:live-mode` takes either). */
const FULL_ACCESS_MODES: ReadonlyMap<string, string> = new Map([["claude", "bypassPermissions"], ["devin", "bypass"], ["cursor", "full-access"]])
export const fullAccess = (harness: string): string => FULL_ACCESS_MODES.get(harness) ?? "access:full"

/** The last match of `pattern` in what an agent heard, unless the command it names has said it finished since. */
function unfinished(heard: string, pattern: RegExp): string | undefined {
  const last = [...heard.matchAll(pattern)].at(-1)
  return last && !heard.slice(last.index).includes(" finished") ? last[1] : undefined
}

/**
 * The next look at a command that outlived its call, for the harnesses whose model has to ask for its end: Codex hands a
 * running one back as a cell, then as a session, and Devin as a shell id. Nothing wakes either once the turn is over.
 */
function stillRunning(harness: string, heard: string): ScriptedReply | undefined {
  const looks = heard.split("call_look_").length
  if (looks > 20) return undefined
  const id = `call_look_${looks}`
  if (harness === "devin") {
    const shell = unfinished(heard, /running in background with ID: (\w+)/g)
    return shell ? { call: { id, name: "get_output", arguments: { shell_id: shell, timeout: 10 } } } : undefined
  }
  if (harness !== "codex") return undefined
  const session = unfinished(heard, /session_id\\*":(\d+)/g)
  if (session) return { call: { id, name: "exec", input: `text(JSON.stringify(await tools.write_stdin({ session_id: ${session}, chars: "", yield_time_ms: 10000 })))` } }
  const cell = unfinished(heard, /Script running with cell ID (\d+)/g)
  return cell ? { call: { id, name: "wait", arguments: { cell_id: cell, yield_time_ms: 10_000 } } } : undefined
}

/**
 * What a scripted agent does with a request: the first of its steps not yet in the conversation, once all it waits for
 * is; otherwise it ends its turn. Everything is read from the request itself, so a retried request gets the same answer.
 */
export function scriptedAnswer(agent: ScriptedAgent, heard: string): ScriptedReply {
  const step = agent.steps.find((each) => !heard.includes(each.key))
  if (!step) return { text: "All done." }
  if (!(step.when ?? []).every((words) => heard.includes(words))) return stillRunning(agent.harness, heard) ?? { text: "Waiting." }
  if ("shell" in step.call) return { call: { ...shellCall(agent.harness, step.call.shell), id: `call_${step.key}` } }
  const { tool, args } = step.call
  const calls = makoToolCalls(agent.harness, tool, args, `call_${step.key}`)
  // Claude Code reads a tool's schema first, once a conversation: that call names the tool, never the step.
  const next = calls.find((call) => call.name !== "ToolSearch" || !heard.includes(`select:mcp__mako__${tool}`))
  return { call: next?.name === "ToolSearch" ? { ...next, id: `call_search_${tool}` } : next ?? calls.at(-1)! }
}

export class CoordinationWorld {
  readonly root: string
  readonly home: ScratchHome
  readonly agents: ScriptedAgent[] = []
  readonly modelRequests: ModelRequest[] = []
  /** The last request each scripted agent made, whole: what a run that went wrong had in front of it. */
  readonly lastHeard = new Map<string, string>()
  readonly #dataRoot: string
  readonly #env: NodeJS.ProcessEnv
  readonly #closers: (() => void | Promise<void>)[] = []
  readonly #client = randomUUID()
  #host: BenchHost | undefined

  /** Another build's host to run instead of this checkout's. */
  readonly #script: string | undefined

  private constructor(root: string, home: ScratchHome, env: NodeJS.ProcessEnv, script?: string) {
    this.root = root
    this.home = home
    this.#env = env
    this.#script = script
    this.#dataRoot = join(root, "data")
  }

  static async open(options: { root: string; mode: "scripted" | "live"; harnesses: readonly string[]; builds: string; trusted: readonly string[]; host?: string; env?: NodeJS.ProcessEnv; seeded?: (home: string) => void }): Promise<CoordinationWorld> {
    const { root, mode, harnesses, builds, trusted } = options
    mkdirSync(join(root, "tmp"), { recursive: true })
    const home = seedScratchHome(root, mode === "live" ? readPersonSignIns() : {}, { trusted })
    scratchKeychain(home.home)
    options.seeded?.(home.home)
    const env: NodeJS.ProcessEnv = {
      ...home.env, TMPDIR: join(root, "tmp"), PATH: await pinnedProofPath(root), MAKO_HARNESS_BUILDS: builds, MAKO_FIN_SLOTS: "32", MAKO_SCREENLESS: "1",
      GIT_AUTHOR_NAME: "Coordination", GIT_AUTHOR_EMAIL: "coordination@example.invalid", GIT_COMMITTER_NAME: "Coordination", GIT_COMMITTER_EMAIL: "coordination@example.invalid",
      ...options.env,
    }
    for (const name of ["NVM_BIN", "NVM_DIR", "NVM_INC", "CLAUDE_CODE_OAUTH_TOKEN"]) delete env[name]
    const world = new CoordinationWorld(root, home, env, options.host)
    if (mode === "scripted") await world.#standIns(harnesses)
    assertScratchEnvironment(env, "the coordination runs' host")
    await world.start()
    // A host drops a key from Grok's environment, which would outrank the person's own sign-in: the stand-in's is a key
    // account of this host's own, as a person adds one.
    if (mode === "scripted" && harnesses.includes("grok")) {
      await world.call("mako:account-add-key", "grok", "xai-coordination-stand-in")
      const { accounts } = AccountsAnswer.parse(await world.call("mako:accounts"))
      const key = accounts.find(({ harness, name }) => harness === "grok" && name.startsWith("key."))
      if (!key) throw new Error("the host kept no key account for Grok's stand-in")
      await world.call("mako:account-select", "grok", key.name)
    }
    return world
  }

  /** Every harness's model is a stand-in on this computer: Windsurf's server for Devin, one scripted model for the rest. */
  async #standIns(harnesses: readonly string[]): Promise<void> {
    const reply = (heard: string): ScriptedReply => {
      const agent = this.agents.find((each) => heard.includes(each.mark))
      if (!agent) return { text: "Nothing to do." }
      this.modelRequests.push({ mark: agent.mark, at: Date.now(), characters: heard.length })
      this.lastHeard.set(agent.mark, heard)
      return scriptedAnswer(agent, heard)
    }
    const model = await scriptedModel({ answers: SCRIPTED_GETS, aside: "Coordination", reply })
    this.#closers.push(() => model.close())
    const sandbox = { root: this.root, home: this.home.home, project: this.root, env: this.#env, scrub: (text: string) => text }
    for (const harness of harnesses) {
      if (harness !== "devin") {
        await pointAt(harness, sandbox, model.url, this.#env, "coordination")
        continue
      }
      const windsurf = await scriptedWindsurf({ aside: "Coordination", reply, allowsMcp: true })
      this.#closers.push(() => windsurf.close())
      await pointAt(harness, sandbox, windsurf.url, this.#env, "coordination")
      // Devin's own sign-in check reads this file alone (`bench-vs-bare.ts`): a made-up key for the stand-in's address.
      mkdirSync(join(this.home.home, ".local", "share", "devin"), { recursive: true })
      writeFileSync(join(this.home.home, ".local", "share", "devin", "credentials.toml"), `windsurf_api_key = "coordination-not-a-key"\napi_server_url = "${windsurf.url}"\n`, { mode: 0o600 })
    }
  }

  async start(): Promise<void> {
    this.#host = startBenchHost({ dataRoot: this.#dataRoot, env: this.#env, mark: "no conversation is measured by the probe", ...this.#script && { script: this.#script } })
    await benchHostReady(this.#host)
    await assertOwnHarnessStores((channel, args) => this.call(channel, ...args), this.#dataRoot)
  }

  /** Kills the host outright, with every harness it ran, as a crash or a power cut does; `start` opens the same data again. */
  async crash(): Promise<void> {
    const child = this.#host?.child
    if (!child || child.exitCode !== null) return
    const exited = once(child, "exit")
    child.kill("SIGKILL")
    await exited
    this.#endLeft()
  }

  /** Ends what a stopped host left running from this world's own folder, and nothing else. */
  #endLeft(): void {
    for (const { pid } of processesUsingSync(this.root)) if (pid !== process.pid) try { process.kill(pid, "SIGKILL") } catch { /* It ended meanwhile. */ }
  }

  call(channel: string, ...args: unknown[]): ReturnType<typeof invokeRuntime> {
    if (!this.#host) throw new Error("the host isn't running")
    return invokeRuntime(this.#host.socket, this.#client, channel, args, 1, { timeoutMs: 60_000 })
  }

  /** The model a harness's Fins start on, so none runs on a costly default. */
  async finModel(harness: string, settings: SessionSettings): Promise<void> {
    await this.call("mako:fin-default-choose", harness, settings)
  }

  async say(conversation: string, text: string): Promise<void> {
    await this.call("mako:live-prompt", conversation, randomUUID(), text, [])
  }

  async lead(harness: string, project: string, text: string, model: string | undefined): Promise<string> {
    const conversationId = randomUUID()
    await this.call("mako:live-start", harness, project, { conversationId, title: "Coordination", modeId: fullAccess(harness), ...model && { tuning: { model } }, initialRequest: { id: randomUUID(), text, attachments: [] } })
    return conversationId
  }

  async snapshot(conversation: string): Promise<Snapshot> {
    return Snapshot.parse(await this.call("mako:live-snapshot", conversation))
  }

  log(): string[] {
    const file = join(this.#dataRoot, "logs", "host.log")
    return existsSync(file) ? readFileSync(file, "utf8").split("\n") : []
  }

  async close(): Promise<void> {
    const child = this.#host?.child
    if (child && child.exitCode === null) {
      const exited = once(child, "exit")
      child.kill("SIGTERM")
      await Promise.race([exited, delay(20_000)])
      if (child.exitCode === null) child.kill("SIGKILL")
    }
    this.#endLeft()
    for (const close of this.#closers) await close()
    this.home.dispose()
  }
}

const SLOW = `// Works for a while and says so: \`node slow.mjs <key>\` starts <key>, and leaves slow-<key>.done once it finishes.
import { writeFileSync } from "node:fs"
const [key] = process.argv.slice(2)
writeFileSync(\`slow-\${key}.started\`, "started\\n")
for (let left = SECONDS; left > 0; left -= 1) await new Promise((done) => setTimeout(done, 1000))
writeFileSync(\`slow-\${key}.done\`, "done\\n")
console.log(\`\${key} finished\`)
`

/** A small Git project of the run's own, with a command that takes `slowSeconds`. */
export function coordinationProject(path: string, slowSeconds: number, env: NodeJS.ProcessEnv, files: Readonly<Record<string, string>> = {}): void {
  mkdirSync(path, { recursive: true })
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(path, name)), { recursive: true })
    writeFileSync(join(path, name), text)
  }
  writeFileSync(join(path, "note.txt"), "A scratch project.\n")
  writeFileSync(join(path, "slow.mjs"), SLOW.replace("SECONDS", String(slowSeconds)))
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Coordination", "-c", "user.email=coordination@example.invalid", ...args], { cwd: path, env, stdio: "ignore" })
  git("init", "-q", "-b", "main")
  git("add", "-A")
  git("commit", "-qm", "Start")
}
