import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import type { SpawnOptions } from "node:child_process"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { mock } from "node:test"
import { z } from "zod"
import { processRunner } from "@mako/git/process-runner"
import type { JsonObject } from "@mako/host/contracts/json"
import { CallBounds } from "@mako/host/harnesses/call-bounds"
import { claudeCallHooks } from "@mako/host/harnesses/claude/call-hooks"
import { claudeSdkOptions } from "@mako/host/harnesses/claude/sdk-options"
import { CLAUDE_VERSIONS } from "@mako/host/harnesses/claude/versions"
import { createCodexEngine } from "@mako/host/harnesses/codex-app"
import { CODEX_VERSIONS } from "@mako/host/harnesses/codex/versions"
import { admitted } from "./fixtures/admitted-start.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { storedDefinitions } from "./native-tools.ts"

const conversationTools = { token: "", makoUrl: "http://127.0.0.1:1/mako", computerUrl: "http://127.0.0.1:1/computer" }
const starts = [{}, { resume: "previous" }, { fork: { nativeId: "previous", runId: "turn" } }]
const roles = ["thread", "lead", undefined] as const
const agents = ["Agent", "Task", "Workflow", "ListAgents", "ListPeers", "SendMessage", "TeamCreate", "TeamDelete"]
const managed = ["CronCreate", "ScheduleWakeup", "EnterWorktree", "ExitWorktree"]
const excluded = [...agents, ...managed]
const kept = ["AskUserQuestion", "EnterPlanMode", "ExitPlanMode", "Read", "Write", "Edit", "NotebookEdit", "Glob", "Grep", "Bash", "Monitor", "TaskStop", "TaskCreate", "Skill", "ToolSearch", "CronList", "CronDelete"]

const claudeRecords = storedDefinitions("claude")
const claude = claudeRecords.at(-1)!
assert.equal(claude.version, CLAUDE_VERSIONS.tested)
await sandboxed("policy", "claude", async ({ project, home }) => {
  for (const { name: modeId } of claude.configurations) for (const launch of starts) for (const role of roles) {
    for (const agentTeams of [true, false, undefined]) {
      const input = admitted("claude", {
        conversationId: "session", emit() {}, modeId, ...launch, tuning: { options: agentTeams === undefined ? {} : { agentTeams } },
        mcpSnapshot: async () => ({ cwd: project, generatedAt: 0, servers: [], providers: [] }),
        ...role && { conversationTools, nativeRouting: () => ({ role }), nativeCalls: () => ({ folder: project }) },
      }, { env: { HOME: home, CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "1" } })
      const { options } = await claudeSdkOptions(project, input, input.trace)
      assert.equal(options.permissionMode, modeId)
      assert.equal(options.resume, launch.resume ?? launch.fork?.nativeId)
      assert.equal(options.forkSession, launch.fork ? true : undefined)
      assert.equal(options.env?.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS, role || agentTeams === false ? "0" : "1")
      assert.equal(input.accountLaunch.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS, "1")
      assert.equal(options.agents, undefined)
      assert.equal(!!options.mcpServers?.mako, !!role)
      assert.equal(options.tools, undefined)
      assert.deepEqual(options.disallowedTools?.sort(), role ? [...excluded].sort() : undefined)
    }
  }

  const signal = new AbortController().signal
  const hooks = (limit?: string) => claudeCallHooks(new CallBounds("session"), {
    spawns: true, conversation: "session", calls: () => ({ folder: project, limit }),
  })
  const pre = (tool: string, input: JsonObject = {}, limit?: string) => hooks(limit).pre({
    hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: "id",
    session_id: "session", transcript_path: join(home, "transcript"), cwd: project,
  }, "id", { signal })
  const denial = z.object({ hookSpecificOutput: z.object({ permissionDecision: z.literal("deny"), permissionDecisionReason: z.string() }) })
  // Replay names only. Historical schemas say nothing about this launch's model visibility.
  for (const record of claudeRecords) {
    const tools = new Set(record.configurations.flatMap(config => Object.keys(config.tools)))
    assert.ok(tools.has("Agent") && tools.has("Bash"), record.version)
    for (const tool of tools) {
      const decision = await pre(tool, {})
      if (excluded.includes(tool)) denial.parse(decision)
      else assert.deepEqual(decision, {}, `${record.version} keeps ${tool}`)
    }
  }
  for (const tool of excluded) {
    const denied = denial.parse(await pre(tool, { subagent_type: "fin", isolation: "worktree" }))
    assert.match(denied.hookSpecificOutput.permissionDecisionReason, /mcp__mako__/)
    assert.equal(denial.parse(await pre(tool, {}, "unavailable")).hookSpecificOutput.permissionDecisionReason, "unavailable")
  }
  for (const tool of kept) assert.deepEqual(await pre(tool, { command: "git status" }), {}, tool)
  for (const tool of ["Bash", "Monitor", "PowerShell"])
    denial.parse(await pre(tool, { command: "git worktree add ../other" }))
  assert.deepEqual(await pre("Monitor", { ws: { url: "wss://example.com" } }), {})
  for (const action of ["create", "update", "create_webhook_trigger", "run"])
    denial.parse(await pre("RemoteTrigger", { action }))
  for (const action of ["list", "get", "list_runs", "get_run_log"])
    assert.deepEqual(await pre("RemoteTrigger", { action }), {})
})

// Check actual app-server requests separately from the pinned model inventories.
await sandboxed("policy", "codex", async ({ project, home }) => {
  const granted: boolean[] = []
  const spawn = processRunner.spawn
  const server = mock.method(processRunner, "spawn", (command: string, args: readonly string[], options: SpawnOptions) => {
    if (args[0] !== "app-server") return spawn(command, args, options)
    granted.push(options.env?.MAKO_CONVERSATIONS_TOKEN !== undefined)
    return spawn(process.execPath, [resolve("scripts/fixtures/fake-codex-app-server.mjs")], options)
  })
  const engine = createCodexEngine({ dataRoot: home })
  const log = join(home, "calls")
  const request = z.object({ method: z.string(), agents: z.boolean().optional(), multiAgent: z.boolean().optional() })
  try {
    for (const launch of starts) for (const role of roles) {
      const input = admitted("codex", {
        conversationId: "session", emit() {}, ...launch,
        ...role && { conversationTools, nativeRouting: () => ({ role }), nativeCalls: () => ({ folder: project }) },
      }, { env: { CODEX_EXECUTABLE: process.execPath, HOME: home, CODEX_HOME: home, PATH: process.env.PATH, MAKO_FAKE_CODEX_LOG: log, MAKO_CONVERSATIONS_TOKEN: "" } })
      await engine.start(project, input)
      await engine.close(input.conversationId)
      assert.equal(input.accountLaunch.env.MAKO_CONVERSATIONS_TOKEN, "")
      assert.equal(granted.at(-1), !!role)
      const calls = readFileSync(log, "utf8").trim().split("\n").map(line => request.parse(JSON.parse(line)))
      const open = calls.findLast(call => ["thread/start", "thread/resume", "thread/fork"].includes(call.method))!
      assert.equal(open.method, launch.fork ? "thread/fork" : launch.resume ? "thread/resume" : "thread/start")
      assert.equal(open.agents, role ? false : undefined)
      assert.equal(open.multiAgent, role ? false : undefined)
    }
  } finally {
    server.mock.restore()
  }
})

const codexRecords = storedDefinitions("codex")
const codex = codexRecords.at(-1)!
const group = new Set(["spawn_agent", "followup_task", "send_message", "interrupt_agent", "list_agents", "wait_agent", "list_agent_models"])
for (const record of codexRecords) {
  assert.ok(record.configurations.some(config => Object.hasOwn(config.tools, "spawn_agent")), record.version)
  // Two early captures have only the positive control.
  for (const config of record.configurations.filter(each => each.name.endsWith(", lead"))) {
    const names = Object.keys(config.tools)
    assert.deepEqual(names.filter(name => group.has(name)), [], record.version)
    assert.ok(names.includes("exec") || names.includes("exec_command"), record.version)
  }
}
assert.equal(codex.version, CODEX_VERSIONS.tested)
const routed = codex.configurations.filter(config => config.name.endsWith(", lead"))
assert.ok(routed.length)
for (const config of routed) {
  const baseline = codex.configurations.find(each => each.name === config.name.slice(0, -", lead".length))!
  // This build bundles list_agent_models with delegation. Everything else must survive.
  assert.deepEqual(Object.keys(config.tools).sort(), Object.keys(baseline.tools).filter(tool => !group.has(tool)).sort())
}
console.log(`Claude Code ${claude.version} launch and hook policy, Codex ${codex.version} recorded inventories and app-server config passed`)
