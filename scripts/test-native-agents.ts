import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SDKMessage, SDKTaskNotificationMessage } from "@anthropic-ai/claude-agent-sdk"
import { ClaudeAgents } from "@mako/host/harnesses/claude/sdk-agents"
import { CursorAgents } from "@mako/host/harnesses/cursor/sdk/agents"
import type { CursorSdkMessage } from "@mako/sessions/cursor-sdk-content"
import { ClaudeProjection } from "@mako/sessions/claude-projection"
import {
  CodexAgents,
  CodexAgentItemSchema,
} from "@mako/host/harnesses/codex/agents"
import {
  disconnectNativeAgents,
  observeNativeAgent,
  NATIVE_AGENT_LIMIT,
  type NativeAgent,
  type NativeAgentRoster,
} from "@mako/host/contracts/native-agents"
import { ApplicationLifecycle } from "@mako/host/application/lifecycle"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const claude = new ClaudeAgents()
{
  const cursor = new CursorAgents()
  const task = {
    type: "tool_call", agent_id: "parent", run_id: "parent-run", name: "task",
    call_id: "native-invocation-1", status: "running",
    args: { agentId: "native-child", description: "Sleep then reply", subagentType: { kind: "unspecified" } },
  } satisfies CursorSdkMessage
  const result = { status: "success", value: { agentId: "native-child", isBackground: false } }
  assert.equal(cursor.project({ type: "task", agent_id: "parent", run_id: "parent-run", status: "completed" }), undefined)
  assert.equal(cursor.project({ ...task, name: "shell" }), undefined)
  assert.equal(cursor.project(task)?.state.kind, "working")
  assert.equal(cursor.project({ ...task, status: "completed", result: { status: "success", value: { isBackground: true } } })?.state.kind, "working")
  assert.equal(cursor.project({ ...task, status: "completed", result })?.state.kind, "completed")
  assert.equal(cursor.project(task), undefined, "Duplicate start cannot revive completed invocation")
  const next = { ...task, call_id: "native-invocation-2" }
  assert.equal(cursor.project(next)?.nativeRunId, next.call_id)
  assert.equal(cursor.project({ ...task, status: "completed", result }), undefined, "Old completion cannot settle reused child")
  assert.equal(cursor.project(task), undefined, "Old invocation progress cannot displace newer invocation")
  assert.equal(cursor.project({ ...next, status: "completed", result: {} }), undefined)
  assert.equal(cursor.project({ ...next, status: "error" }), undefined, "Transport failure is not child completion")
  assert.equal(cursor.project({ ...next, status: "completed", result, truncated: { result: true } }), undefined)
  assert.equal(cursor.project({ ...next, status: "completed", result: { status: "success", value: { agentId: "other", isBackground: false } } }), undefined)
  assert.equal(cursor.project({ ...next, args: undefined, status: "completed", result })?.state.kind, "completed")
}
{
  // A running subagent's own calls, as the child forwards SDK 1.0.31's `tool-call-delta`.
  const cursor = new CursorAgents()
  const task = {
    type: "tool_call", agent_id: "parent", run_id: "parent-run", name: "task",
    call_id: "task-1", status: "running",
    args: { agentId: "child", description: "Run the checks" },
  } satisfies CursorSdkMessage
  const call = (callId: string, status: "running" | "completed" | "error", task = "task-1") =>
    ({ type: "subagent-call", task, callId, name: "shell", status, args: { command: `npm run ${callId}` } }) as const
  assert.equal(cursor.progress(call("lint", "running")), undefined, "a call under a task not yet seen is no agent's")
  cursor.project(task)
  assert.deepEqual(cursor.progress(call("lint", "running"))?.state, { kind: "working", activity: "npm run lint" }, "a call that starts is the subagent's activity, titled as its row")
  assert.equal(cursor.progress(call("lint", "completed"))?.usage?.toolUses, 1)
  assert.equal(cursor.progress(call("lint", "completed")), undefined, "a call the SDK ends twice counts once")
  const failed = cursor.progress(call("test", "error"))
  assert.equal(failed?.usage?.toolUses, 2, "a call that failed was still used")
  assert.deepEqual(failed?.state, { kind: "working", activity: "npm run lint" }, "an ended call leaves the activity where it was")
  assert.equal(cursor.progress(call("other", "running", "task-9")), undefined)
  const done = cursor.project({ ...task, status: "completed", result: { status: "success", value: { agentId: "child", isBackground: false } } })
  assert.equal(done?.state.kind, "completed")
  assert.equal(done?.usage?.toolUses, 2, "the finished subagent keeps the count of its calls")
  assert.equal(cursor.progress(call("late", "running")), undefined, "a call after its task settled changes nothing")
  const resumed = cursor.project({ ...task, call_id: "task-2" })
  assert.equal(resumed?.usage, undefined, "a resumed subagent counts its own calls")
  assert.equal(cursor.progress(call("build", "completed", "task-2"))?.usage?.toolUses, 1)
}
{
  // A run's end ends the subagents it left working, whatever bookend never came: SDK 1.2.0 gave up resuming a run
  // whose five `task` calls it had re-started, and they died with it.
  const cursor = new CursorAgents()
  const task = (id: string) => ({
    type: "tool_call", agent_id: "parent", run_id: "parent-run", name: "task",
    call_id: `task-${id}`, status: "running",
    args: { agentId: `child-${id}`, description: `Work ${id}` },
  }) satisfies CursorSdkMessage
  cursor.project(task("a"))
  cursor.project(task("a"))
  cursor.project(task("b"))
  cursor.project(task("c"))
  cursor.project({ ...task("c"), status: "completed", result: { status: "success", value: { isBackground: false } } })
  const gaveUp = "Agent turn stopped after repeated resume attempts made no progress"
  assert.deepEqual(cursor.end("error", gaveUp).map((agent) => [agent.nativeId, agent.state]), [
    ["child-a", { kind: "failed", error: `Its turn ended with an error: ${gaveUp}` }],
    ["child-b", { kind: "failed", error: `Its turn ended with an error: ${gaveUp}` }],
  ], "each child still working fails with its run; the one that returned stays completed")
  assert.equal(cursor.project(task("a")), undefined, "a late running bookend cannot revive a child its run ended")
  assert.equal(cursor.progress({ type: "subagent-call", task: "task-b", callId: "late", name: "shell", status: "running" }), undefined)
  assert.deepEqual(cursor.end("finished"), [], "nothing is left to end")
  cursor.project(task("d"))
  assert.deepEqual(cursor.end("cancelled").map((agent) => agent.state), [{ kind: "canceled" }], "Stop cancels them")
  cursor.project(task("e"))
  assert.equal(cursor.end("finished")[0]?.state.kind, "unknown", "a finished run that never said how one ended leaves it unknown, not working")
}
const common = { uuid: randomUUID(), session_id: "parent", task_id: "agent-1" }
const started = {
  ...common,
  type: "system",
  subtype: "task_started",
  description: "Inspect routing",
  task_type: "local_agent",
  subagent_type: "Explore",
  tool_use_id: "tool-1",
} satisfies SDKMessage
const progress = {
  ...common,
  type: "system",
  subtype: "task_progress",
  description: "Inspect routing",
  summary: "Reading routes",
  usage: { total_tokens: 90, tool_uses: 2, duration_ms: 1000 },
} satisfies SDKMessage
// One observation per message here; the level message can settle or name several.
const one = (message: SDKMessage) => claude.project(message)[0]
assert.equal(
  one({
    ...started,
    task_id: "shell",
    task_type: "local_bash",
    subagent_type: undefined,
  }),
  undefined,
  "A foreground command is its tool row, not a roster entry"
)
assert.equal(one({ ...started, task_id: "ambient", ambient: true })?.ambient, true,
  "Housekeeping is listed, flagged ambient so nothing counts it as work")
assert.equal(one(started)?.state.kind, "working")
assert.equal(one(progress)?.usage?.tokens, 90)
assert.equal(claude.get("agent-1")?.title, "Inspect routing", "Progress keeps the name the task started with")
const completed = {
  ...common,
  type: "system",
  subtype: "task_notification",
  status: "completed",
  output_file: "/unused",
  summary: "Found the route",
} satisfies SDKMessage
assert.deepEqual(one(completed)?.state, {
  kind: "completed",
  summary: "Found the route",
})
assert.equal(
  one(progress),
  undefined,
  "Late progress must not revive a completed agent"
)
assert.deepEqual(
  one({
    ...common,
    type: "system",
    subtype: "task_updated",
    patch: { status: "completed" },
  })?.state,
  { kind: "completed", summary: "Found the route" }
)
assert.equal(
  one(started)?.state.kind,
  "working",
  "A new start explicitly resumes work"
)
assert.equal(one({ ...completed, tool_use_id: "old-tool" }), undefined,
  "A terminal notification from another invocation cannot settle the current child")
one(completed)
assert.equal(one({ ...common, type: "system", subtype: "task_updated", patch: { status: "running" } }), undefined,
  "Late task updates cannot revive a terminal child without a new start")
assert.equal(one({ ...started, tool_use_id: "new-tool" })?.state.kind, "working")
assert.equal(one({ ...completed, tool_use_id: "tool-1" }), undefined,
  "Old invocation completion cannot settle a newly started invocation")
assert.equal(one({ ...completed, tool_use_id: "new-tool" })?.state.kind, "completed")
one({ ...started, task_id: "resumed", tool_use_id: "tool-resumed" })
const closedAtResume: SDKTaskNotificationMessage = {
  ...completed,
  task_id: "resumed",
  tool_use_id: "tool-resumed",
  status: "stopped",
  reason: "unfinished_at_resume",
  task_type: "local_agent",
  summary: "",
}
assert.deepEqual(
  one(closedAtResume)?.state,
  { kind: "unknown", reason: "Claude resumed the session and found no record of how the task ended" },
  "A task a resumed Claude closes for want of a record (2.1.337) was nobody's stop: how it went is unknown"
)
const projection = new ClaudeProjection()
assert.deepEqual(
  projection.project({
    type: "user",
    uuid: randomUUID(),
    session_id: "parent",
    parent_tool_use_id: "tool-1",
    message: { role: "user", content: "Nested prompt" },
  }),
  []
)
assert.deepEqual(
  projection.project({
    type: "stream_event",
    uuid: randomUUID(),
    session_id: "parent",
    parent_tool_use_id: "tool-1",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "Nested answer" },
    },
  }),
  []
)

const codex = new CodexAgents()
const spawn = CodexAgentItemSchema.parse({
  type: "collabAgentToolCall",
  id: "spawn",
  tool: "spawnAgent",
  status: "completed",
  senderThreadId: "parent",
  receiverThreadIds: ["child"],
  prompt: "Inspect tests",
  model: "test-model",
  agentsStates: {},
})
const spawned = codex.project(spawn, false, "spawn-row")[0]
assert.equal(spawned?.state.kind, "working", "Completing spawn does not complete its agent")
assert.equal(spawned?.toolId, "spawn-row", "the roster links an agent to the transcript row of its spawn call")
assert.equal(
  codex.project(
    {
      ...spawn,
      tool: "wait",
      agentsStates: { child: { status: "completed", message: "Tests pass" } },
    },
    false,
    "spawn-row"
  )[0]?.model,
  "test-model"
)
assert.equal(
  codex.project(
    {
      ...spawn,
      tool: "wait",
      agentsStates: { child: { status: "notFound", message: null } },
    },
    false,
    "spawn-row"
  )[0]?.state.kind,
  "unknown"
)
assert.equal(
  new CodexAgents().project(spawn, true, "spawn-row")[0]?.state.kind,
  "unknown",
  "Replay cannot assert current activity"
)
assert.equal(
  codex.project(
    {
      type: "subAgentActivity",
      id: "interaction",
      kind: "interacted",
      agentThreadId: "child",
      agentPath: "child",
    },
    false,
    "spawn-row"
  ).length,
  0
)
// Codex 0.164.0 names the model a sub-agent started on; an activity from an older record names none and keeps what was known.
const startedOn = new CodexAgents().project(
  { type: "subAgentActivity", id: "start", kind: "started", agentThreadId: "worker", agentPath: "worker", model: "gpt-6-luna" },
  false,
  "worker-row"
)[0]
assert.equal(startedOn?.model, "gpt-6-luna", "a started sub-agent shows the model it runs")
assert.equal(startedOn?.state.kind, "working")
// Codex 0.159's collab tools: a message, a follow-up and an interrupt report their agents' states.
for (const tool of ["sendMessage", "followupTask", "listAgents"] as const)
  assert.equal(CodexAgentItemSchema.safeParse({ ...spawn, tool }).success, true, `${tool} decodes`)
const interrupted = codex.project(
  CodexAgentItemSchema.parse({ ...spawn, tool: "interruptAgent", status: "completed", agentsStates: { child: { status: "interrupted", message: null } } }),
  false,
  "spawn-row"
)
assert.equal(interrupted[0]?.state.kind, "canceled", "an interrupted agent is canceled")
assert.equal(
  new CodexAgents().project(CodexAgentItemSchema.parse({ ...spawn, status: "interrupted" }), false, "spawn-row")[0]?.state.kind,
  "canceled",
  "a spawn interrupted before it launched leaves no working agent"
)
assert.equal(CodexAgentItemSchema.safeParse({ ...spawn, tool: "summonAgent" }).success, false)

const agent: NativeAgent = {
  nativeId: "one",
  title: "Inspect",
  bindingId: "binding",
  provider: "fixture",
  observedAt: 1,
  requestId: "first",
  state: { kind: "working" },
}
let roster: NativeAgentRoster = observeNativeAgent(undefined, agent)
roster = observeNativeAgent(roster, {
  ...agent,
  requestId: "later",
  state: { kind: "completed", summary: "Done" },
})
assert.equal(roster.agents.length, 1)
assert.equal(roster.agents[0]?.requestId, "first")
roster = observeNativeAgent(roster, { ...agent, bindingId: "other" })
assert.equal(roster.agents.length, 2, "Provider binding is part of identity")
assert.equal(
  disconnectNativeAgents(roster, "binding"),
  roster,
  "Settled observations retain identity"
)
assert.equal(
  disconnectNativeAgents(roster, "other")?.agents[1]?.state.kind,
  "unknown"
)
for (let index = 0; index < NATIVE_AGENT_LIMIT; index++)
  roster = observeNativeAgent(roster, {
    ...agent,
    nativeId: `bounded-${index}`,
  })
assert.equal(roster.agents.length, NATIVE_AGENT_LIMIT)
assert.equal(roster.limited, true)
assert.ok(
  !roster.agents.some(
    (entry) => entry.bindingId === "binding" && entry.nativeId === "one"
  ),
  "Evict settled observations first"
)

const root = mkdtempSync(join(tmpdir(), "mako-agents-"))
const id = randomUUID()
const session: LiveSessionState = {
  id,
  nativeId: "parent",
  harness: "fixture",
  cwd: root,
  status: "ready",
  connection: "connected",
  modes: [],
  currentMode: null,
  configOptions: [],
}
const events: HostEvent[] = []
const driver: ProviderLiveDriver = {
  ...noCapabilities,
  resume: fixtureResume(),
  approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
  launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
  turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
  provider: "fixture",
  available: () => true,
  start: async () => session,
  prompt: async () => {},
  permission: async () => {},
  cancel: async () => {},
  setMode: async () => {},
  close() {},
}
const dependencies = {
  root,
  appPath: root,
  driver: () => driver,
  history: async () => null,
  emit: (event: HostEvent) => events.push(event),
}
const owner = new LiveConversations(dependencies)
try {
  await owner.start("fixture", root, { conversationId: id })
  const initial = owner.snapshot(id)
  assert.ok(initial)
  owner.observe({ type: "live-agent", id, agent })
  const observed = owner.snapshot(id)
  assert.equal(observed?.nativeAgents?.agents[0]?.provider, "fixture")
  assert.equal(observed?.blocks, initial.blocks)
  const batch = events.findLast((event) => event.type === "live-batch")
  assert.ok(batch?.type === "live-batch")
  assert.equal(batch.batch.updates.length, 0)
  assert.equal(batch.batch.nativeAgents?.agents.length, 1)
  const journal = new LiveJournal(root, id)
  assert.equal(journal.read()?.nativeAgents?.agents[0]?.nativeId, "one")
  journal.close()
  owner.observe({
    type: "live-agent",
    id: randomUUID(),
    agent: { ...agent, nativeId: "stale" },
  })
  assert.equal(owner.snapshot(id)?.nativeAgents?.agents.length, 1)
  owner.observe({ type: "live-session", session: { ...session, status: "ready", lastStop: "completed" } })
  const deadline = Date.now() + 5000
  while (owner.lifecycleWork().some((work) => work.status === "finishing") && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 10))
  // Exercise the actual roster → restart barrier, with no prompt or native process.
  assert.equal(owner.snapshot(id)?.requests.length, 0)
  assert.equal(owner.snapshot(id)?.session.status, "ready")
  assert.equal(owner.lifecycleWork()[0]?.status, "running",
    "A working child is running work, not a nonexistent queued prompt")
  let applied = 0
  const lifecycle = new ApplicationLifecycle({
    work: () => owner.lifecycleWork(),
    ready() {},
    stop: async () => { throw new Error("This regression must not stop agents") },
    apply: async () => { applied += 1 },
    changed() {},
  })
  await lifecycle.command({ kind: "wait", action: "restart" })
  assert.equal(applied, 0, "A ready parent does not settle its working child")
  owner.observe({ type: "live-agent", id, agent: { ...agent, state: { kind: "waiting", reason: "Approval" } } })
  assert.equal(owner.lifecycleWork()[0]?.status, "waiting")
  await lifecycle.tick()
  assert.equal(applied, 0)
  owner.observe({ type: "live-agent", id, agent: { ...agent, nativeId: "second-child", state: { kind: "working" } } })
  owner.observe({ type: "live-agent", id, agent: { ...agent, state: { kind: "completed", summary: "Done" } } })
  await lifecycle.tick()
  assert.equal(applied, 0, "Completing one child cannot settle another")
  owner.observe({ type: "live-agent", id, agent: { ...agent, nativeId: "second-child", state: { kind: "canceled" } } })
  assert.deepEqual(owner.lifecycleWork(), [])
  await lifecycle.tick()
  assert.equal(applied, 1, "A terminal child observation releases the restart barrier")
  await lifecycle.tick()
  assert.equal(applied, 1, "Restart applies once")
  owner.observe({ type: "live-agent", id, agent: { ...agent, state: { kind: "working" } } })
  assert.equal(owner.lifecycleWork()[0]?.status, "running", "A new child run blocks again")
  const oldRevision = lifecycle.snapshot().revision
  owner.observe({ type: "live-agent", id, agent: { ...agent, nativeRunId: "new-child-run", state: { kind: "working" } } })
  assert.notEqual(lifecycle.snapshot().revision, oldRevision,
    "A new native run invalidates an old Stop confirmation even when its status stays running")

  await owner.stop()
  const recovered = new LiveConversations(dependencies)
  try {
    assert.equal(
      recovered.snapshot(id)?.nativeAgents?.agents[0]?.state.kind,
      "unknown"
    )
  } finally {
    await recovered.stop()
  }
} finally {
  await owner.stop()
  rmSync(root, { recursive: true, force: true })
}
console.log(
  "Native agents: provider lifecycle, nested-content isolation, bounded roster, narrow batches, journal and restart passed"
)
