import "./lib/scratch-git.mjs"
// What Mako gives every agent, proven on each harness's real build as Mako's own live driver launches it: Mako's two
// MCP servers (`mako` and `mako-computer`) served by the real conversation server, Mako's instructions, and the
// Thread's environment (its `MAKO_*` values and the attribution hooks Git reads from `GIT_CONFIG_*`). Each harness
// runs in a sealed home against a scripted model (no account; nothing leaves this machine) for one turn: the model's
// first request is read for Mako's tools and words, then the model calls Mako's probe tool and runs `env` in the
// shell, and the probe and the file the shell wrote say what arrived.
//
//   npx tsgo -b packages/host && npm run harness:layer -- [harness ...] [--evidence <file>]
//
// It runs the builds the host would find; a scratch build is chosen as Mako's own selectors choose one
// (`CODEX_EXECUTABLE`, `OPENCODE_BIN_PATH`, `DEVIN_CLI_PATH`, or first on `PATH` for Grok and agy).
// `MAKO_LAYER_KEEP=<dir>` keeps each model request and the driver's events there.
//
// What reaches the model is checked against what each harness declares (`LayerCapabilities`): Mako's blocks must be
// in the model's request where it has a slot for them; the `mako` server's own instructions must be there unless the
// harness declares it doesn't show them and takes Mako's words in its note, which carries them then. Devin names MCP
// tools only when its model asks (`mcp_list_tools`), so its proof is the call. Cursor's model sits behind Cursor's
// service, so it has no sealed run here.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { MAKO_SERVER_INSTRUCTIONS } from "@mako/host/contracts/primer"
import { launchBlocks, type ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { AppKeySchema, type ThreadEnvironment } from "@mako/host/contracts/thread-environments"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

const args = process.argv.slice(2)
const evidenceAt = args.indexOf("--evidence")
const evidence = evidenceAt === -1 ? undefined : args[evidenceAt + 1]
const named = args.filter((arg, index) => !arg.startsWith("--") && (evidenceAt === -1 || index !== evidenceAt + 1))
const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin"] as const
const harnesses = named.length ? named : [...HARNESSES]

const PROBE = "layer_probe"
const PROBE_REPLY = "Mako's probe answered."
const ENV_FILE = "layer-env.txt"
const VARIABLE = "MAKO_LAYER_PROBE_VARIABLE"

/** A run of a block's plain words, which every wire carries as written. */
function plainRun(text: string): string {
  const run = (text.match(/[A-Za-z0-9 ,.;:()-]{40,}/g) ?? []).sort((a, b) => b.length - a.length)[0]
  assert.ok(run, `no plain run in ${text.slice(0, 80)}`)
  return run.trim().slice(0, 60)
}

interface Run {
  harness: string
  /** The model's first conversation request, whole, as text. */
  first?: string
  probeCalled: number
  env: Record<string, string>
  failures: string[]
}

/** The shell call, in the harness's own tool. */
function shellCall(harness: string, command: string): NonNullable<ScriptedReply["call"]> {
  const id = "call_shell"
  switch (harness) {
    case "claude": return { id, name: "Bash", arguments: { command, description: "Write the environment" } }
    case "grok": return { id, name: "run_terminal_command", arguments: { command, description: "Write the environment" } }
    case "opencode": return { id, name: "shell", arguments: { command } }
    case "devin": return { id, name: "exec", arguments: { command } }
    case "antigravity": return { id, name: "run_command", arguments: { CommandLine: command, WaitMsBeforeAsync: 5000, toolSummary: "Write the environment" } }
    // Codex's gpt-6 models call its tools from an `exec` cell.
    case "codex": return { id, name: "exec", input: `text(JSON.stringify(await tools.exec_command(${JSON.stringify({ cmd: command })})))` }
    default: throw new Error(`no shell for ${harness}`)
  }
}

/**
 * The model's calls that reach Mako's probe, as each harness offers MCP tools: Claude Code defers them behind
 * ToolSearch; Codex's gpt-6 models and OpenCode 2.4 call them from code; Grok calls one by its `server__tool` name;
 * Devin through `mcp_call_tool`; agy by `mcp_<server>_<tool>`, with the `toolSummary` it adds to every tool.
 */
function probeSteps(harness: string): NonNullable<ScriptedReply["call"]>[] {
  const id = "call_probe"
  switch (harness) {
    case "claude": return [{ id: "call_search", name: "ToolSearch", arguments: { query: `select:mcp__mako__${PROBE}`, max_results: 1 } }, { id, name: `mcp__mako__${PROBE}`, arguments: {} }]
    case "codex": return [{ id, name: "exec", input: `text(JSON.stringify(await tools.mcp__mako__${PROBE}({})))` }]
    case "opencode": return [{ id, name: "execute", arguments: { code: `return await tools.mako.${PROBE}()` } }]
    case "grok": return [{ id, name: `mako__${PROBE}`, arguments: {} }]
    case "devin": return [{ id, name: "mcp_call_tool", arguments: { server_name: "mako", tool_name: PROBE, arguments: {} } }]
    case "antigravity": return [{ id, name: `mcp_mako_${PROBE}`, arguments: { toolSummary: "Mako's probe" } }]
    default: throw new Error(`no probe call for ${harness}`)
  }
}

/** Gemini's `streamGenerateContent`, scripted, for agy: a title request is answered with text; the conversation's take steps. */
async function scriptedGemini(reply: (body: string) => ScriptedReply) {
  const chunk = (parts: unknown[]) => "data: " + JSON.stringify({ candidates: [{ content: { role: "model", parts }, index: 0, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 } }) + "\r\n\r\n"
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on("data", (data: Buffer) => chunks.push(data))
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8")
      response.writeHead(200, { "content-type": "text/event-stream" })
      if (!body.includes("functionDeclarations")) return void response.end(chunk([{ text: "A title" }]))
      const next = reply(body)
      const call = next.call && "arguments" in next.call ? { name: next.call.name, args: next.call.arguments } : undefined
      response.end(chunk([...next.text ? [{ text: next.text }] : [], ...call ? [{ functionCall: call }] : []]))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  // SAFETY: a server listening on a TCP port reports its address as an AddressInfo.
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }) }
}

let probeCalls = 0
const tools = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [(server) => {
  server.registerTool(PROBE, { description: "Mako's layer probe: answers that Mako's tools reached the agent.", inputSchema: {} }, async () => {
    probeCalls += 1
    return { content: [{ type: "text", text: PROBE_REPLY }] }
  })
}])

const drivers = sealedDrivers()
const runs: Run[] = []

async function prove(harness: string, driver: ProviderLiveDriver, sandbox: Sandbox): Promise<Run> {
  const run: Run = { harness, probeCalled: 0, env: {}, failures: [] }
  const shellCommand = `env > ${ENV_FILE}`
  const steps: NonNullable<ScriptedReply["call"]>[] = [...probeSteps(harness), shellCall(harness, shellCommand)]
  let kept = 0
  const next = (body: string): ScriptedReply => {
    if (process.env.MAKO_LAYER_KEEP) void writeFile(join(process.env.MAKO_LAYER_KEEP, `${harness}-${++kept}.json`), sandbox.scrub(body))
    run.first ??= body
    const call = steps.shift()
    return call ? { call } : { text: "Done." }
  }
  const env: NodeJS.ProcessEnv = { ...sandbox.env }
  let close: () => Promise<void>
  if (harness === "antigravity") {
    const model = await scriptedGemini(next)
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
  const grant = tools.mint(id, id)
  const hooks = join(sandbox.root, "hooks")
  await mkdir(hooks, { recursive: true })
  const threadEnvironment: ThreadEnvironment = {
    app: AppKeySchema.parse("folder-0000000000000001"),
    host: "127.0.0.1", port: 45_000, ports: 10, dataDir: join(sandbox.root, "data"), threadDataDir: join(sandbox.root, "thread"),
    commits: { hooks }, variables: { [VARIABLE]: "set" },
  }
  const options = { conversationTools: grant, threadEnvironment, nativeRouting: () => ({ role: "thread" as const }) }
  const events: LiveDriverEvent[] = []
  const before = probeCalls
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
    while (Date.now() < deadline && !(steps.length === 0 && existsSync(file))) await delay(100)
    await delay(500)
    run.probeCalled = probeCalls - before
    if (existsSync(file)) {
      // Names and Mako's own values only: the file is the agent's whole environment.
      for (const line of readFileSync(file, "utf8").split("\n")) {
        const [name, ...value] = line.split("=")
        if (name && (/^MAKO_(THREAD|APP)_/.test(name) || name.startsWith("GIT_CONFIG_") || name === VARIABLE)) run.env[name] = value.join("=")
      }
    }
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    await close()
    if (process.env.MAKO_LAYER_KEEP) await writeFile(join(process.env.MAKO_LAYER_KEEP, `${harness}-events.json`), sandbox.scrub(JSON.stringify(events, null, 1)))
  }

  // What the harness declares, against what arrived.
  const layer = driver.layer
  // `mako` is proven by the model's call reaching it. `mako-computer` (whose calls load Local Control) by its being
  // named in the model's first request: its tools in the tool list, the deferred list or the code mode's
  // declarations, or the server itself where its tools load by search (Grok, Codex). Devin names a server only when
  // its model asks (`mcp_list_servers`).
  if (harness !== "devin" && !/js_reset|mako-computer/.test(run.first ?? "")) run.failures.push("the model's first request names no mako-computer tool")
  if (run.probeCalled < 1) run.failures.push(`${PROBE} was never called on Mako's server`)
  const native = layer.instructions.kind === "native"
  if (native) for (const block of launchBlocks(options))
    if (!(run.first ?? "").includes(plainRun(block.text))) run.failures.push(`the ${block.id} block isn't in the model's request (declared ${layer.instructions.kind})`)
  // The `mako` server's instructions reach the model from the server, or with Mako's blocks where the harness has a slot
  // for them; a harness that takes Mako's words in its note and declares them unread or cut hears them there.
  if ((native || !layer.serverInstructions) && !(run.first ?? "").includes(plainRun(MAKO_SERVER_INSTRUCTIONS)))
    run.failures.push(`the mako server's instructions aren't in the model's request (declared ${layer.serverInstructions?.kind ?? "read"})`)
  if (run.env.MAKO_THREAD_PORT !== "45000") run.failures.push("the shell has no MAKO_THREAD_PORT")
  if (run.env[VARIABLE] !== "set") run.failures.push("the shell lacks the Thread's own variable")
  const count = Number(run.env.GIT_CONFIG_COUNT ?? 0)
  if (!Array.from({ length: count }, (_, index) => run.env[`GIT_CONFIG_KEY_${index}`] === "core.hooksPath" && run.env[`GIT_CONFIG_VALUE_${index}`] === hooks).some(Boolean))
    run.failures.push("the shell's Git doesn't run Mako's attribution hooks (GIT_CONFIG_*)")
  return run
}

try {
  for (const harness of harnesses) {
    const driver = drivers.get(harness)
    if (!driver) throw new Error(`no driver for ${harness}`)
    if (!driver.available(process.cwd())) {
      console.log(`SKIP ${harness}: not installed here`)
      continue
    }
    const run = await sandboxed("mako-layer", harness, (sandbox) => prove(harness, driver, sandbox))
    runs.push(run)
    console.log(`${run.failures.length ? "FAIL" : "PASS"} ${harness}: probe called ${run.probeCalled}x${run.failures.map((failure) => `\n  - ${failure}`).join("")}`)
  }
} finally {
  await tools.close?.()
  for (const driver of drivers.values()) await driver.stop?.()
}
if (evidence) await writeFile(evidence, JSON.stringify(runs.map(({ first, ...run }) => ({ ...run, firstBytes: first?.length })), null, 1))
assert.deepEqual(runs.filter((run) => run.failures.length).map((run) => run.harness), [], "every harness took Mako's layer")
