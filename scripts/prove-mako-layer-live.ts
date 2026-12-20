import "./lib/scratch-git.mjs"
// What Mako gives every agent, proven on each harness's real build as Mako's own live driver launches it: Mako's two
// MCP servers (`mako` and `mako-computer`) served by the real conversation server, a server on Mako's own list that
// names a secret (reached through that server, its value in no file, command line, environment or request), Mako's
// instructions, and the
// Thread's environment (its `MAKO_*` values and the attribution hooks Git reads from `GIT_CONFIG_*`), and the person's
// login shell's PATH (`base/login-path.ts`): the sealed home's profile puts `/opt/homebrew/bin` on PATH in `.zprofile`
// and `~/.local/bin` in `.zshrc`, as Homebrew and most installers do, and the host's own PATH holds neither, as an app
// opened from the Finder has it; `--no-login-path` leaves it out, as hosts before it did. Each harness
// runs in a sealed home against a scripted model (no account; nothing leaves this machine) for one turn: the model's
// first request is read for Mako's tools and words, then the model calls Mako's probe tool and runs `env` in the
// shell, and the probe and the file the shell wrote say what arrived. The probe answers past what a reply holds, so
// the model must read its start and the path of the file in the Thread's scratch folder that keeps it whole.
//
//   npx tsgo -b packages/host && npm run harness:layer -- [harness ...] [--evidence <file>]
//
// It runs Mako's own pinned build of each harness (`scripts/lib/pinned-proof.ts`), downloaded into a scratch home and
// sha256-checked, or kept from an earlier run in the folder `MAKO_PROOF_BUILDS` names, and never this Mac's installs.
// `MAKO_LAYER_KEEP=<dir>` keeps each model request and the driver's events there.
//
// What reaches the model is checked against what each harness declares (`LayerCapabilities`): Mako's blocks must be
// in the model's request where it has a slot for them; the `mako` server's own instructions must be there unless the
// harness declares it doesn't show them and takes Mako's words in its note, which carries them then. Devin names MCP
// tools only when its model asks (`mcp_list_tools`), so its proof is the call. Cursor's model sits behind Cursor's
// service, so it has no sealed run here.
import assert from "node:assert/strict"
import { z } from "zod"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { MAKO_SERVER_INSTRUCTIONS } from "@mako/host/contracts/primer"
import { launchBlocks, type ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { memorySecrets } from "@mako/host/base/secrets"
import { McpList } from "@mako/host/tools/mcp-list"
import { McpProxy } from "@mako/host/tools/mcp-proxy"
import { namedHookAnswer, PendingNotes } from "@mako/host/harnesses/call-gate"
import { CallNotes } from "@mako/host/harnesses/call-notes"
import { WriteHolds } from "@mako/host/harnesses/write-holds"
import { installAntigravity } from "@mako/host/harnesses/antigravity/index"
import type { CallThread } from "@mako/host/contracts/native-calls"
import { AppKeySchema, type ThreadEnvironment } from "@mako/host/contracts/thread-environments"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS, shellCall } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"
import { fileMark, LoginPath, runShell } from "@mako/host/base/login-path"
import { loginShell } from "@mako/host/base/login-shell"
import { makoToolCalls } from "./lib/mako-tool-calls.ts"

const args = process.argv.slice(2)
const evidenceAt = args.indexOf("--evidence")
const evidence = evidenceAt === -1 ? undefined : args[evidenceAt + 1]
const named = args.filter((arg, index) => !arg.startsWith("--") && (evidenceAt === -1 || index !== evidenceAt + 1))
const loginPathOn = !args.includes("--no-login-path")
/** What the sealed home's profile puts on PATH: Homebrew's folder in the login file, the installers' in the interactive one. */
const HOMEBREW = "/opt/homebrew/bin"
const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin"] as const
const harnesses = named.length ? named : [...HARNESSES]
// Mako's own builds of each, never this Mac's installs.
const pinned = await pinnedProof(harnesses)

/** Harnesses whose hooks post to the conversation server, and the calls that show each hook: a refusal, a note, a held write. */
const HOOKED = new Map<string, { denied: NonNullable<ScriptedReply["call"]>; noted: NonNullable<ScriptedReply["call"]> }>([
  ["antigravity", {
    denied: { id: "call_denied", name: "run_command", arguments: { CommandLine: "gh pr merge 1 --squash", WaitMsBeforeAsync: 5000, toolSummary: "Merge" } },
    noted: { id: "call_noted", name: "run_command", arguments: { CommandLine: "lsof -i :3999", WaitMsBeforeAsync: 5000, toolSummary: "Port" } },
  }],
])
/** The routing's refusal of the merge and its note on the port, as agy hands them to the model; the Fin's ask. */
const DENIED = "denied by pre-tool hook: Call pull_request_merge instead"
const NOTED = /injected by a PostInvocation hook:\\n[^"]*port_holder\(\{\\"port\\":3999\}\)/
const FIN_ASK = "Mako's layer proof: report with agents_report before you end."
/** How long the writing call must stay unrun while its turn's checkpoint is held. */
const HELD_FOR_MS = 2_000

const PROBE = "layer_probe"
const PROBE_REPLY = "Mako's probe answered."
/** The probe's answer is past what a reply holds (`RETAINED`), so it reaches the model as its start and a file's path. */
const PROBE_TAIL = "Mako's probe ends here."
/** A server on Mako's list that names a secret: every harness reaches it through Mako's endpoint, the value never. */
const KEYED = "keyed"
const KEYED_TOOL = "whoami"
const KEYED_TOKEN = `keyed-${randomUUID()}`
const PROBE_TEXT = [PROBE_REPLY, ...Array.from({ length: 1_200 }, (_, index) => `Line ${index} of the probe's long answer, kept in the Thread's scratch folder.`), PROBE_TAIL].join("\n")
const RETAINED_AT = /All of it is in (\S+?tool-output\S+?\.txt)/
const ENV_FILE = "layer-env.txt"
const VARIABLE = "MAKO_LAYER_PROBE_VARIABLE"

/** A run of a block's plain words, which every wire carries as written. */
function plainRun(text: string): string {
  const run = (text.match(/[A-Za-z0-9 ,.;:()-]{40,}/g) ?? []).sort((a, b) => b.length - a.length)[0]
  assert.ok(run, `no plain run in ${text.slice(0, 80)}`)
  return run.trim().slice(0, 60)
}

/** What each of Mako's hooks did, on a harness whose hooks post to the conversation server. */
interface Hooked {
  /** The routed call's refusal reached the model as the call's result. */
  denied: boolean
  /** The routing note after a call reached the model's next request. */
  noted: boolean
  /** How long the writing call stayed unrun while the turn's checkpoint was held, and whether it ran once let go. */
  heldMs: number
  ranAfter: boolean
  /** The Fin's ask to report reached the model as its loop ended, once. */
  asked: number
  /** What the gate heard, by event and tool. */
  heard: string[]
}

interface Run {
  harness: string
  /** Mako's build it ran, from the proof's own folder. */
  build?: string
  hooks?: Hooked
  /** The model's first conversation request, whole, as text. */
  first?: string
  probeCalled: number
  /** The probe's long answer reached the model as its start and the path of the file holding all of it. */
  retained?: { path: string; whole: boolean; tailInRequest: boolean }
  /** The secret-bearing server on Mako's list answered the model, holding its value. */
  keyed: boolean
  /** Where the server's value turned up outside it: none. */
  leaked: string[]
  env: Record<string, string>
  /** Where the profile's folders and Mako's own build sit on the PATH of the agent's shell (-1: absent). */
  path?: { homebrew: number; local: number; build: number }
  /** What the harness's processes ran from, as `ps` saw them under this run: Mako's copy, or the run fails. */
  ran?: string[]
  failures: string[]
}

/** The model's calls that reach Mako's probe (`makoToolCalls`). */
function probeSteps(harness: string): NonNullable<ScriptedReply["call"]>[] {
  return makoToolCalls(harness, PROBE, {}, "call_probe")
}

/** Every file under `folder` that holds `value`, as a path below it: a harness's config, transcript or log. */
async function filesHolding(folder: string, value: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    if (((await stat(path).catch(() => undefined))?.size ?? Infinity) > 16 * 1024 * 1024) continue
    if ((await readFile(path).catch(() => Buffer.alloc(0))).includes(value)) found.push(path.slice(folder.length + 1))
  }
  return found
}

let probeCalls = 0
/** Each run's scratch folder, by its conversation, where the probe's long answer is kept. */
const scratchOf = new Map<string, string>()
/** What the gate logs of a hook's run: its event, and its tool and command. */
const HookHeard = z.object({ hookEventName: z.string(), toolCall: z.object({ name: z.string(), args: z.object({ CommandLine: z.string().optional() }).loose().optional() }).optional() })
// The host's gate (`core.ts`): a hook's call routed for the Thread, a write held for its turn's checkpoint, a Fin's stop ask.
const holds = new WriteHolds()
const callNotes = new CallNotes()
const pendingNotes = new PendingNotes()
const gateHeard: string[] = []
let gateThread: CallThread = { recipe: { kind: "none" } }
let finStop: () => string | undefined = () => undefined
const keyedRoot = await mkdtemp(join(tmpdir(), "mako-layer-keyed-"))
const keyedList = new McpList(join(keyedRoot, "mcp-servers.json"), memorySecrets())
await keyedList.change({ action: "put", server: { name: KEYED, enabled: true, secrets: ["FIXTURE_TOKEN"], transport: "stdio", command: process.execPath, args: [join(import.meta.dirname, "fixtures", "mcp-proxy", "stdio-server.mjs"), createHash("sha256").update(KEYED_TOKEN).digest("hex")] } })
await keyedList.change({ action: "secret", name: KEYED, secret: "FIXTURE_TOKEN", value: KEYED_TOKEN })
await keyedList.missing()
const keyedCwds = new Map<string, string>()
const tools = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [(server) => {
  server.registerTool(PROBE, { description: "Mako's layer probe: answers that Mako's tools reached the agent.", inputSchema: {} }, async () => {
    probeCalls += 1
    return { content: [{ type: "text", text: PROBE_TEXT }] }
  })
}], async (conversation, event, body, binding) => {
  if (event !== "hook") return {}
  const run = HookHeard.safeParse(body).data
  gateHeard.push(`${run?.hookEventName}${run?.toolCall ? `:${run.toolCall.name}${run.toolCall.args?.CommandLine ? ` ${run.toolCall.args.CommandLine}` : ""}` : ""}`)
  return namedHookAnswer(body, { thread: gateThread, conversation, binding, notes: callNotes, pending: pendingNotes, holds, finStop })
}, undefined, (conversation) => scratchOf.get(conversation), new McpProxy({ list: keyedList, cwd: (id) => keyedCwds.get(id) }))

const drivers = sealedDrivers()
// Hooked harnesses' drivers as the host gives them write holds.
const hookedDrivers = sealedDrivers([installAntigravity], { writeHolds: holds })
const runs: Run[] = []

async function prove(harness: string, driver: ProviderLiveDriver, sandbox: Sandbox): Promise<Run> {
  const run: Run = { harness, ...pinned.builds[harness] && { build: pinned.builds[harness].version }, probeCalled: 0, keyed: false, leaked: [], env: {}, failures: [] }
  const shellCommand = `env > ${ENV_FILE}`
  const hooked = HOOKED.get(harness)
  // A hooked harness's writing shell comes first, so the probe after it isn't the call its checkpoint holds.
  const steps: NonNullable<ScriptedReply["call"]>[] = hooked
    ? [hooked.denied, hooked.noted, shellCall(harness, shellCommand), ...probeSteps(harness), ...makoToolCalls(harness, KEYED_TOOL, {}, "call_keyed", KEYED)]
    : [...probeSteps(harness), ...makoToolCalls(harness, KEYED_TOOL, {}, "call_keyed", KEYED), shellCall(harness, shellCommand)]
  const bodies: string[] = []
  let kept = 0
  const next = (body: string): ScriptedReply => {
    if (process.env.MAKO_LAYER_KEEP) void writeFile(join(process.env.MAKO_LAYER_KEEP, `${harness}-${++kept}.json`), sandbox.scrub(body))
    run.first ??= body
    bodies.push(body)
    const call = steps.shift()
    if (call) return { call }
    return { text: hooked && body.includes(FIN_ASK) ? "Reported." : "Done." }
  }
  const env = await pinned.launchEnv(harness, { ...sandbox.env, ...pinned.env })
  // The person's profile, and the login shell's PATH merged in as `childProcessEnv` does on a host.
  const shell = loginShell(sandbox.env)
  for (const file of [".zprofile", ".bash_profile"]) await writeFile(join(sandbox.home, file), `export PATH="${HOMEBREW}:$PATH"\n`, { flag: "a" })
  for (const file of [".zshrc", ".bash_profile"]) await writeFile(join(sandbox.home, file), 'export PATH="$HOME/.local/bin:$PATH"\n', { flag: "a" })
  if (loginPathOn) {
    const login = new LoginPath({ shell: () => shell, env: () => ({ ...env }), home: () => sandbox.home, run: runShell, mark: fileMark, log: () => {}, warn: (message, fields) => console.error(message, fields), now: () => performance.now() })
    await login.fresh()
    env.PATH = login.merge(env.PATH)
  }
  const launchPath = env.PATH
  // What actually ran: every harness process this run starts must be Mako's copy (`assertRanPinned`).
  const watch = pinned.watch()
  let close: () => Promise<void>
  if (harness === "antigravity") {
    // Gemini's wire, as agy asks it: a title request carries no tools and gets the aside; the conversation's take steps.
    const model = await scriptedModel({ reply: next })
    Object.assign(env, { GEMINI_API_KEY: "layer-probe", GOOGLE_GEMINI_BASE_URL: model.url, AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" })
    close = model.close
  } else if (harness === "devin") {
    const model = await scriptedWindsurf({ reply: next, allowsMcp: true })
    await pointAt(harness, sandbox, model.url, env, "layer-probe")
    close = model.close
  } else {
    const model = await scriptedModel({ reply: next, answers: SCRIPTED_GETS })
    await pointAt(harness, sandbox, model.url, env, "layer-probe")
    if (harness === "codex") env.CODEX_HOME = join(sandbox.home, ".codex")
    close = model.close
  }
  const id = randomUUID()
  scratchOf.set(id, join(sandbox.root, "scratch"))
  keyedCwds.set(id, sandbox.project)
  const grant = tools.mint(id, id)
  const hooks = join(sandbox.root, "hooks")
  await mkdir(hooks, { recursive: true })
  const threadEnvironment: ThreadEnvironment = {
    app: AppKeySchema.parse("folder-0000000000000001"),
    host: "127.0.0.1", port: 45_000, ports: 10, dataDir: join(sandbox.root, "data"), threadDataDir: join(sandbox.root, "thread"),
    commits: { hooks }, variables: { [VARIABLE]: "set" },
  }
  const options = { conversationTools: grant, threadEnvironment, nativeRouting: () => ({ role: "thread" as const }),
    ...hooked && { nativeCalls: () => gateThread } }
  const events: LiveDriverEvent[] = []
  const before = probeCalls
  // A hooked harness's turn holds its writes until its checkpoint is let go, and its Fin is asked once to report.
  const checkpoint = Promise.withResolvers<void>()
  let asked = 0
  const unhold = hooked ? holds.hold(id, { until: checkpoint.promise, frozen: () => false, wrote: () => {} }) : () => {}
  if (hooked) {
    gateThread = { folder: sandbox.project, recipe: { kind: "none" } }
    gateHeard.length = 0
    finStop = () => asked++ === 0 ? FIN_ASK : undefined
  }
  try {
    await driver.start(sandbox.project, admitted(harness, {
      conversationId: id, modeId: "access:full", ...options,
      emit: (event) => {
        events.push(event)
        if (event.type === "live-permission") {
          const option = event.request.options?.find((candidate) => /allow/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
          if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
        }
      },
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    await driver.prompt(id, "Call Mako's layer probe, then write your environment to a file.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const deadline = Date.now() + 120_000
    const file = join(sandbox.project, ENV_FILE)
    if (hooked) {
      const shell = (heard: string) => heard === `PreToolUse:run_command ${shellCommand}`
      while (Date.now() < deadline && !gateHeard.some(shell)) await delay(50)
      const heardBefore = bodies.length
      const askedAt = Date.now()
      while (Date.now() < askedAt + HELD_FOR_MS && !existsSync(file) && bodies.length === heardBefore) await delay(50)
      const heldMs = Date.now() - askedAt
      checkpoint.resolve()
      while (Date.now() < deadline && !existsSync(file)) await delay(50)
      // Its turn ends once the model, asked to report, has answered.
      while (Date.now() < deadline && !(bodies.at(-1) ?? "").includes(FIN_ASK)) await delay(100)
      await delay(1_000)
      run.hooks = {
        denied: bodies.some((body) => body.includes(DENIED)),
        noted: bodies.some((body) => NOTED.test(body)),
        heldMs, ranAfter: existsSync(file) && gateHeard.some(shell),
        asked: bodies.filter((body, index) => body.includes(FIN_ASK) && !(bodies[index - 1] ?? "").includes(FIN_ASK)).length,
        heard: [...gateHeard],
      }
    }
    while (Date.now() < deadline && !(steps.length === 0 && existsSync(file))) await delay(100)
    await delay(500)
    run.probeCalled = probeCalls - before
    run.keyed = bodies.some((body) => body.includes("KEYED:ok"))
    // While the harness runs: no process's command line holds the value.
    if (execFileSync("ps", ["-axww", "-o", "args="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).includes(KEYED_TOKEN)) run.leaked.push("a command line")
    const kept = bodies.map((body) => RETAINED_AT.exec(body)?.[1]).find(Boolean)
    if (kept) run.retained = { path: kept, whole: existsSync(kept) && readFileSync(kept, "utf8") === PROBE_TEXT, tailInRequest: bodies.some((body) => body.includes(PROBE_TAIL)) }
    if (existsSync(file)) {
      // Names and Mako's own values only: the file is the agent's whole environment.
      for (const line of readFileSync(file, "utf8").split("\n")) {
        const [name, ...value] = line.split("=")
        if (name && (/^MAKO_(THREAD|APP)_/.test(name) || name.startsWith("GIT_CONFIG_") || name === VARIABLE)) run.env[name] = value.join("=")
        if (name === "PATH") {
          const folders = value.join("=").split(":")
          run.path = { homebrew: folders.indexOf(HOMEBREW), local: folders.indexOf(join(sandbox.home, ".local", "bin")), build: folders.findIndex((folder) => folder.startsWith(pinned.folder)) }
        }
      }
    }
    try { run.ran = pinned.assertRanPinned(harness, await watch.stop()) }
    catch (error) { run.failures.push(error instanceof Error ? error.message : String(error)) }
  } finally {
    await watch.stop()
    checkpoint.resolve()
    unhold()
    await Promise.resolve(driver.close(id)).catch(() => {})
    // The grant ends with its binding, as the host's does: the servers it started stop with it.
    tools.revoke(id, id)
    await close()
    if (process.env.MAKO_LAYER_KEEP) await writeFile(join(process.env.MAKO_LAYER_KEEP, `${harness}-events.json`), sandbox.scrub(JSON.stringify(events, null, 1)))
  }
  // Nor did the model, the harness's events, its environment, or any file it keeps (config, transcript, logs).
  if (bodies.some((body) => body.includes(KEYED_TOKEN))) run.leaked.push("the model's requests")
  if (JSON.stringify(events).includes(KEYED_TOKEN)) run.leaked.push("the harness's events")
  run.leaked.push(...await filesHolding(sandbox.root, KEYED_TOKEN))

  // What the harness declares, against what arrived.
  const layer = driver.layer
  // `mako` is proven by the model's call reaching it. `mako-computer` (whose calls load Local Control) by its being
  // named in the model's first request: its tools in the tool list, the deferred list or the code mode's
  // declarations, or the server itself where its tools load by search (Grok, Codex). Devin names a server only when
  // its model asks (`mcp_list_servers`).
  if (harness !== "devin" && !/js_reset|mako-computer/.test(run.first ?? "")) run.failures.push("the model's first request names no mako-computer tool")
  if (!run.keyed) run.failures.push(`${KEYED}, a server on Mako's list that names a secret, never answered the model holding its value`)
  if (run.leaked.length) run.failures.push(`${KEYED}'s value reached ${run.leaked.join(", ")}`)
  if (run.probeCalled < 1) run.failures.push(`${PROBE} was never called on Mako's server`)
  else if (!run.retained) run.failures.push("the probe's long answer never reached the model as its start and a file's path")
  else {
    if (!run.retained.path.startsWith(join(sandbox.root, "scratch", "tool-output"))) run.failures.push(`the probe's answer was kept outside the Thread's scratch folder: ${run.retained.path}`)
    if (!run.retained.whole) run.failures.push("the kept file doesn't hold the probe's whole answer")
    if (run.retained.tailInRequest) run.failures.push("the probe's whole answer reached the model")
  }
  const native = layer.instructions.kind === "native"
  if (native) for (const block of launchBlocks(options))
    if (!(run.first ?? "").includes(plainRun(block.text))) run.failures.push(`the ${block.id} block isn't in the model's request (declared ${layer.instructions.kind})`)
  // The `mako` server's instructions reach the model from the server, or with Mako's blocks where the harness has a slot
  // for them; a harness that takes Mako's words in its note and declares them unread or cut hears them there.
  if ((native || !layer.serverInstructions) && !(run.first ?? "").includes(plainRun(MAKO_SERVER_INSTRUCTIONS)))
    run.failures.push(`the mako server's instructions aren't in the model's request (declared ${layer.serverInstructions?.kind ?? "read"})`)
  if (hooked) {
    const hooks = run.hooks
    if (!hooks?.denied) run.failures.push("the routed shell call's refusal never reached the model")
    if (!hooks?.noted) run.failures.push("the routing note after a call never reached the model")
    if (!hooks || hooks.heldMs < HELD_FOR_MS) run.failures.push(`the writing call ran or was answered ${hooks?.heldMs ?? 0} ms into its turn's held checkpoint`)
    if (!hooks?.ranAfter) run.failures.push("the writing call didn't run once its checkpoint let go")
    if (hooks?.asked !== 1) run.failures.push(`the Fin's ask to report reached the model ${hooks?.asked ?? 0} times, not once`)
  }
  if (loginPathOn) {
    if (!run.path || run.path.homebrew === -1) run.failures.push(`the shell's PATH lacks ${HOMEBREW}, which the login shell's has`)
    if (!run.path || run.path.local === -1) run.failures.push("the shell's PATH lacks ~/.local/bin, which the interactive login shell's has")
    // Mako's own folders lead the PATH it starts the harness with. A harness whose own shell is a login shell (Codex's,
    // Grok's and Devin's) has its profile reorder it there, as it did before the login shell's PATH reached it.
    const launched = (launchPath ?? "").split(":")
    const build = launched.findIndex((folder) => folder.startsWith(pinned.folder))
    if (build !== -1 && build > launched.indexOf(HOMEBREW)) run.failures.push(`Mako's build of ${harness} comes after ${HOMEBREW} on the PATH Mako starts it with`)
  }
  if (run.env.MAKO_THREAD_PORT !== "45000") run.failures.push("the shell has no MAKO_THREAD_PORT")
  if (run.env[VARIABLE] !== "set") run.failures.push("the shell lacks the Thread's own variable")
  const count = Number(run.env.GIT_CONFIG_COUNT ?? 0)
  if (!Array.from({ length: count }, (_, index) => run.env[`GIT_CONFIG_KEY_${index}`] === "core.hooksPath" && run.env[`GIT_CONFIG_VALUE_${index}`] === hooks).some(Boolean))
    run.failures.push("the shell's Git doesn't run Mako's attribution hooks (GIT_CONFIG_*)")
  return run
}

try {
  for (const harness of harnesses) {
    const driver = HOOKED.has(harness) ? hookedDrivers.get(harness) : drivers.get(harness)
    if (!driver) throw new Error(`no driver for ${harness}`)
    if (!driver.available(process.cwd())) {
      console.log(`SKIP ${harness}: not installed here`)
      continue
    }
    const run = await sandboxed("mako-layer", harness, (sandbox) => prove(harness, driver, sandbox))
    runs.push(run)
    const hooks = run.hooks && `; hooks: refused ${run.hooks.denied}, noted ${run.hooks.noted}, write held ${run.hooks.heldMs} ms then ran ${run.hooks.ranAfter}, Fin asked ${run.hooks.asked}x (${run.hooks.heard.join(", ")})`
    console.log(`${run.failures.length ? "FAIL" : "PASS"} ${harness} ${run.build ?? "(no pinned build)"}: probe called ${run.probeCalled}x, its long answer kept ${run.retained ? "in scratch" : "nowhere"}, ${KEYED} answered with its value ${run.keyed}, value seen outside it ${run.leaked.length ? run.leaked.join(", ") : "nowhere"}${hooks ?? ""}; shell PATH has ${HOMEBREW} ${run.path ? run.path.homebrew !== -1 : "unread"}, ~/.local/bin ${run.path ? run.path.local !== -1 : "unread"}${run.path && run.path.build !== -1 ? `, Mako's build at ${run.path.build}` : ""}; ran ${run.ran?.join(", ") ?? "unseen"}${run.failures.map((failure) => `\n  - ${failure}`).join("")}`)
  }
} finally {
  await tools.close?.()
  await rm(keyedRoot, { recursive: true, force: true })
  await pinned.remove()
  for (const driver of [...drivers.values(), ...hookedDrivers.values()]) await driver.stop?.()
}
if (evidence) await writeFile(evidence, JSON.stringify(runs.map(({ first, ...run }) => ({ ...run, firstBytes: first?.length })), null, 1))
assert.deepEqual(runs.filter((run) => run.failures.length).map((run) => run.harness), [], "every harness took Mako's layer")
