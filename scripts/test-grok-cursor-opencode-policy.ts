// Replay recorded inventories through the current adapters. No provider, account, or model is started.
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import type { JsonObject } from "@mako/host/contracts/json"
import { loadSessionRequest, newSessionRequest } from "@mako/host/harnesses/acp"
import { acpLayer } from "@mako/host/harnesses/acp-layer"
import { callGateAnswer, HookCall } from "@mako/host/harnesses/call-gate"
import { cursorLayer } from "@mako/host/harnesses/cursor/layer"
import { SdkRequestSchema } from "@mako/host/harnesses/cursor/sdk/wire"
import { CURSOR_VERSIONS } from "@mako/host/harnesses/cursor/versions"
import { createGrokAcpSource } from "@mako/host/harnesses/grok/acp"
import { GROK_CALL_HOOKS } from "@mako/host/harnesses/grok/call-hooks"
import { GROK_VERSIONS } from "@mako/host/harnesses/grok/versions"
import { layerOf } from "@mako/host/harnesses/mako-layer"
import { configureOpenCodeCalls } from "@mako/host/harnesses/opencode/call-plugin"
import { configureOpenCodePermissions, excludeOpenCodeSpawns } from "@mako/host/harnesses/opencode/permissions"
import { openCodePoolPluginFolder } from "@mako/host/harnesses/opencode/pool-plugin"
import { RelayHost } from "@mako/host/harnesses/opencode/relay"
import { OPENCODE_SPAWNS } from "@mako/host/harnesses/opencode/routing"
import { OPENCODE_VERSIONS } from "@mako/host/harnesses/opencode/versions"
import { storedDefinitions } from "./native-tools.ts"

const RelayInput = z.object({ folder: z.string(), session: z.string().optional(), tool_name: z.string().optional(), tool_input: z.json().optional() })
const PluginModule = z.object({ default: z.object({ setup: z.instanceof(Function) }) })
const cwd = await mkdtemp(join(tmpdir(), "mako-routing-"))
const command = "git worktree add ../other"
const calls = { folder: cwd, shell: "unknown" as const, builds: { slots: 1, holders: ["other"] }, startRetries: ["retry"], limit: "Registration unavailable" }
const grok = createGrokAcpSource()
const acp = acpLayer("grok", grok.layer, grok.nativeRouting)
const hook = (toolName: string, toolInput: JsonObject = {}, hookEventName = "pre_tool_use") => ({ toolName, toolInput, hookEventName, cwd })
const before = (tool: string, input?: JsonObject) => GROK_CALL_HOOKS.answer(hook(tool, input), { folder: cwd }, true)

async function launches() {
  for (const role of [undefined, "thread", "lead"] as const) {
    const layer = layerOf(role ? { nativeRouting: () => ({ role }) } : {})
    const removed = acp.apply(layer, "session").spawnsOff()
    assert.equal(removed, Boolean(role))
    for (const resume of [undefined, "existing"]) {
      const request = resume ? loadSessionRequest(resume, cwd, grok, undefined, [], removed) : newSessionRequest(cwd, grok, undefined, [], removed)
      assert.equal(Boolean(request._meta?.["x.ai/hooks"]), removed)
      const launch = await grok.launch({ cwd, appPath: cwd, execPath: process.execPath, env: { HOME: cwd }, resume, nativeSpawnsOff: removed })
      assert.ok(launch)
      const env: NodeJS.ProcessEnv = {}
      launch.configureEnvironment(env)
      for (const name of ["GROK_SUBAGENTS", "GROK_WORKFLOWS"]) assert.equal(env[name], removed ? "0" : undefined)

      const noTask = cursorLayer.apply(layer, "session").noTask()
      const params = { cwd, stateRoot: cwd, create: !resume, agentId: "session", strictStores: true, noTask }
      const open = SdkRequestSchema.parse({ id: 1, method: "open", params: { ...params, calls: role && calls } })
      assert.ok(open.method === "open")
      assert.equal(open.params.noTask, role && true)
      assert.deepEqual(open.params.calls, role && calls)
      const send = SdkRequestSchema.parse({ id: 2, method: "send", params: { turn: "turn", text: "test", plan: true, calls: role && calls } })
      assert.ok(send.method === "send")
      assert.deepEqual(send.params.calls, role && calls)
    }
  }
}

function inventories() {
  for (const [name, pin] of [["cursor", CURSOR_VERSIONS.tested], ["grok", GROK_VERSIONS.tested], ["opencode", OPENCODE_VERSIONS.tested]] as const) {
    const records = storedDefinitions(name)
    assert.equal(records.at(-1)?.version, pin)
    for (const record of records) {
      const tools = new Set(record.configurations.flatMap(config => Object.keys(config.tools)))
      if (name === "grok") {
        for (const tool of ["scheduler_create", "spawn_subagent", "workflow"]) {
          assert.ok(tools.has(tool), record.version)
          assert.equal(before(tool).decision, "deny")
          assert.equal(GROK_CALL_HOOKS.answer(hook(tool), calls, true).reason, calls.limit)
        }
        for (const tool of tools) {
          if (!["scheduler_create", "spawn_subagent", "workflow"].includes(tool)) assert.deepEqual(before(tool), {}, tool)
        }
        for (const config of record.configurations.filter(c => c.name.endsWith(", lead"))) {
          assert.ok(!config.tools.spawn_subagent && !config.tools.workflow, record.version)
          assert.ok(config.tools.read_file && config.tools.run_terminal_command)
        }
      } else if (name === "opencode") {
        assert.ok(tools.has("subagent") && tools.has("read"))
        for (const tool of tools) assert.equal(callGateAnswer("pre", { tool_name: tool }, {}, "session", undefined, OPENCODE_SPAWNS).decision === "block", tool === "subagent" || tool === "task")
      } else assert.ok(tools.has("task") && tools.has("read") && tools.has("shell"))
    }
    console.log(name, records.length, "recorded versions through", pin)
  }
}

function commands() {
  for (const tool of ["monitor", "run_terminal_command"]) {
    assert.match(String(before(tool, { command }).reason), /worktree_move/)
    assert.deepEqual(before(tool, { command: "tail -f output.log" }), {})
    assert.match(String(GROK_CALL_HOOKS.answer(hook(tool, { command: "gh pr checks" }, "post_tool_use"), { folder: cwd }).additionalContext), /pull_request_status/)
    for (const pre of [true, false]) assert.deepEqual(GROK_CALL_HOOKS.shell?.(hook(tool, { command }, pre ? "pre_tool_use" : "post_tool_use")), { command, before: pre })
  }
  assert.equal(before("run_terminal_command", { command: "sleep 120" }).decision, "deny")
  assert.deepEqual(before("run_terminal_command", { command: "sleep 120", block_until_ms: 0 }), {})
  assert.deepEqual(before("monitor", { command: "sleep 120" }), {})
  assert.match(String(before("scheduler_create", { durable: true, fire_immediately: true }).reason), /automation.*wait/)
  assert.deepEqual(GROK_CALL_HOOKS.answer(hook("spawn_subagent"), {}, false), {})
}

function permissions() {
  const custom = { permissions: [{ action: "edit", resource: "*", effect: "ask" }] }
  const agent = z.object({ permissions: z.array(z.json()) })
  const config = z.object({ agents: z.object({ build: agent, plan: agent, custom: agent }) })
  for (const tier of ["ask", "edits", "full"] as const) {
    const env = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ agents: { custom, plan: custom } }) }
    configureOpenCodePermissions(env, tier)
    const prior = config.parse(JSON.parse(env.OPENCODE_CONFIG_CONTENT)).agents
    const managed = { ...env }
    excludeOpenCodeSpawns(managed)
    const next = config.parse(JSON.parse(managed.OPENCODE_CONFIG_CONTENT)).agents
    assert.deepEqual(next.custom, custom)
    for (const name of ["build", "plan"] as const) {
      assert.deepEqual(next[name].permissions, [...prior[name].permissions, ...["subagent", "task"].map(action => ({ action, resource: "*", effect: "deny" }))])
    }
    assert.deepEqual(config.parse(JSON.parse(env.OPENCODE_CONFIG_CONTENT)).agents, prior)
  }
}

async function plugins() {
  const gate = { url: "https://gate.invalid", token: "fixture" }
  const relay = new RelayHost("fixture", "https://relay.invalid", async () => undefined, () => {})
  relay.register(cwd, { env: {}, files: [], gate })
  const tokenFile = join(cwd, "fixture")
  await writeFile(tokenFile, "fixture")
  let failure = ""
  const original = globalThis.fetch
  try {
    globalThis.fetch = async (url, init) => {
      const target = new URL(String(url))
      const data = HookCall.parse(JSON.parse(String(init?.body)))
      if (target.hostname === "relay.invalid") {
        const response = await relay.answer(target.pathname, RelayInput.parse(data))
        return Response.json(response.body, { status: response.status })
      }
      assert.equal(target.hostname, "gate.invalid")
      if (failure === "offline") throw new Error("offline")
      if (failure === "503") return Response.json({}, { status: 503 })
      if (failure === "invalid") return Response.json({ unexpected: true })
      return Response.json(callGateAnswer("pre", data, { folder: cwd }, "session", undefined, OPENCODE_SPAWNS))
    }
    for (const pooled of [false, true]) {
      const folder = pooled ? await openCodePoolPluginFolder() : await configureOpenCodeCalls({}, "session", gate)
      assert.ok(folder)
      const module = PluginModule.parse(await import(pathToFileURL(join(folder, "server.js")).href))
      type Hook = (call: { sessionID: string; tool: string; input: JsonObject }) => Promise<void>
      const hooks = new Map<string, Hook>()
      const options = pooled ? { relay: relay.url, tokenFile } : gate
      await module.default.setup({ options, location: { directory: cwd }, tool: { hook: (name: string, run: Hook) => hooks.set(name, run) } })
      for (const sessionID of ["new", "resumed"]) {
        relay.adopt(cwd, sessionID)
        const run = (tool: string, input: JsonObject = {}) => hooks.get("execute.before")!({ sessionID, tool, input })
        for (const tool of ["subagent", "task"]) await assert.rejects(run(tool), /agents_start/)
        await assert.rejects(run("shell", { command }), /worktree_move/)
        await run("shell", { command: "git status" })
        for (failure of ["offline", "503", "invalid"]) {
          for (const tool of ["task", "subagent", "shell", "bash"]) await assert.rejects(run(tool, { command }), /could not check/)
          for (const tool of ["read", "question", "execute"]) await run(tool)
        }
        failure = ""
      }
    }
  } finally {
    globalThis.fetch = original
  }
}

try {
  await launches()
  inventories()
  commands()
  permissions()
  await plugins()
  console.log("Grok, Cursor and OpenCode adapter policy passed")
} finally {
  await rm(cwd, { recursive: true, force: true })
}
