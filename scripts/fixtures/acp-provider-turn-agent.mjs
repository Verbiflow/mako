// An ACP agent replaying what grok 1.0.41 and devin 3000.6.14 sent on
// 2026-09-27 around a turn each started itself after background work finished.
// The prompt text names the recorded sequence to play once the prompted turn
// has ended.
import { Readable, Writable } from "node:stream"
import { AgentSideConnection, RequestError, ndJsonStream } from "@agentclientprotocol/sdk"

const sessionId = "provider-turn-fixture"
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let cancelled
let interjected
let nativeMode = "default"

new AgentSideConnection((connection) => {
  const update = (value) => connection.sessionUpdate({ sessionId, update: value })
  const chunk = (sessionUpdate, text) => update({ sessionUpdate, content: { type: "text", text } })
  const taskCompleted = () => connection.extNotification("_x.ai/task_completed", {
    sessionId,
    update: { sessionUpdate: "task_completed", task_snapshot: {
      task_id: "01a0-task", command: "sleep 8; echo BG-DONE", description: "Sleep briefly then print BG-DONE",
      exit_code: 0, signal: null, explicitly_killed: false, output: "BG-DONE\n", kind: "bash",
      start_time: { secs_since_epoch: 1790475450, nanos_since_epoch: 508212000 }, end_time: { secs_since_epoch: 1790475458, nanos_since_epoch: 708212000 },
    } },
  })
  // grok 1.0.44's own words for a background subagent that wakes it, from a store's `_x.ai/session/update` lines.
  const subagentWakes = async () => {
    await connection.extNotification("_x.ai/session_notification", { sessionId, update: { sessionUpdate: "subagent_spawned", subagent_id: "01a0c67b", parent_session_id: sessionId, child_session_id: "01a0c67b", subagent_type: "general-purpose", description: "Sleep 20 then reply" } })
    await connection.extNotification("_x.ai/session_notification", { sessionId, update: { sessionUpdate: "subagent_finished", subagent_id: "01a0c67b", child_session_id: "01a0c67b", status: "completed", tool_calls: 2, turns: 1, duration_ms: 32944, tokens_used: 14941, output: "CHILD_DONE_GROK_A", will_wake: true } })
  }
  // grok 1.0.70's spend around a subagent, from two real sessions: one it waited on, whose calls its parent's turn
  // counts, and one that woke it, whose calls no turn of its parent's counts (`GrokWokenSpend`).
  const spent = (inputTokens, cachedReadTokens, outputTokens) => ({ inputTokens, cachedReadTokens, cacheCreationTokens: 0, outputTokens, totalTokens: inputTokens + outputTokens })
  const turnSpent = (session, prompt_id, usage) => connection.extNotification("_x.ai/session_notification", { sessionId: session, update: { sessionUpdate: "turn_completed", prompt_id, stop_reason: "end_turn", usage } })
  const spawned = (child) => connection.extNotification("_x.ai/session_notification", { sessionId, update: { sessionUpdate: "subagent_spawned", subagent_id: child, parent_session_id: sessionId, child_session_id: child, subagent_type: "general-purpose", description: "Reply with a marker" } })
  const finished = (child, will_wake) => connection.extNotification("_x.ai/session_notification", { sessionId, update: { sessionUpdate: "subagent_finished", subagent_id: child, child_session_id: child, status: "completed", tool_calls: 0, turns: 1, duration_ms: 2184, output: "CHILD_DONE_GROK", will_wake } })
  const turnCompleted = (stop_reason) => connection.extNotification("_x.ai/session_notification", {
    sessionId, update: { sessionUpdate: "turn_completed", prompt_id: "task-completed-01a0-task", stop_reason, elapsed_ms: 1798 },
  })
  const agentStopped = (cause) => connection.extNotification("_cognition.ai/agent_stopped", { cause, stats: {}, sessionId })
  const subagentStarted = () => update({
    sessionUpdate: "tool_call_update", toolCallId: "ag1", status: "in_progress",
    _meta: { "cognition.ai/subagent_started": { agentId: "ag1", title: "Run the checks", task: "Run the checks", profile: "General", depth: 1, isBackground: true, model: "SWE-2 High" } },
  })
  const subagentCompleted = (success, summary) => update({
    sessionUpdate: "tool_call_update", toolCallId: "ag1", status: success ? "completed" : "failed",
    _meta: { "cognition.ai/subagent_completed": { agentId: "ag1", success, summary, depth: 1 } },
  })
  const subagentFinishes = async () => {
    await update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All checks passed." }, _meta: { "cognition.ai/subagent_context": { parentAgentId: "ag1" } } })
    await subagentCompleted(true, "All checks passed.")
    await chunk("agent_thought_chunk", "The subagent finished; I should report it.")
  }
  const sequences = {
    // agy 1.5.22 says nothing over ACP of a run it starts itself but its output: a schedule's firing, after the turn.
    async "stored-own-turn"() {
      await chunk("agent_message_chunk", "Own words one.")
      await chunk("agent_message_chunk", " Own words two.")
    },
    async "stored-trailing"() {
      await chunk("agent_message_chunk", " Trailing.")
    },
    async "devin-self-started"() {
      await subagentFinishes()
      await chunk("agent_message_chunk", "The checks passed.")
      await agentStopped("complete")
    },
    async "devin-self-cancelled"() {
      await subagentFinishes()
      await new Promise((resolve) => { cancelled = resolve })
      await agentStopped("cancelled")
    },
    async "devin-subagent-stopped"() {
      await new Promise((resolve) => { cancelled = resolve })
      await subagentCompleted(false, "[Error] Canceled by user")
      await agentStopped("cancelled")
    },
    async "self-started"() {
      await taskCompleted()
      await pause(20)
      await chunk("agent_thought_chunk", "The background task finished.")
      await chunk("agent_message_chunk", "It printed BG-DONE.")
      await turnCompleted("end_turn")
    },
    async "subagent-woke"() {
      await subagentWakes()
      await pause(20)
      await chunk("agent_message_chunk", "The subagent replied CHILD_DONE_GROK_A.")
      await turnCompleted("end_turn")
    },
    async cancelled() {
      await taskCompleted()
      await pause(20)
      await chunk("agent_thought_chunk", "Reading the output")
      await new Promise((resolve) => { cancelled = resolve })
      await turnCompleted("cancelled")
      await chunk("agent_thought_chunk", " after the cancel")
    },
    async unannounced() {
      await chunk("agent_message_chunk", "A late chunk with no announced turn.")
    },
  }
  // Played once a prompted turn that left them waiting has ended.
  const afterwards = {
    async "grok-wake-race"() {
      await turnCompleted("end_turn")
      await pause(20)
      await chunk("agent_thought_chunk", "The background subagent finished.")
      await chunk("agent_message_chunk", "The subagent replied CHILD_DONE_GROK_A.")
      await turnCompleted("end_turn")
    },
    async "devin-midturn-completion"() {
      await agentStopped("complete")
    },
    async "grok-subagent-wakes"() {
      await turnSpent("wake-child", "child-turn", spent(10806, 1792, 46))
      await finished("wake-child", true)
      await pause(20)
      await chunk("agent_message_chunk", "The subagent finished and replied CHILD_DONE_GROK.")
      await turnSpent(sessionId, "subagent-completed-wake-child", spent(17607, 14720, 405))
    },
  }
  // Played inside the prompted turn, as grok 1.0.44 and devin 3000.10.23
  // send them mid-turn.
  const grokUpdate = (update, session = sessionId) => connection.extNotification("_x.ai/session_notification", { sessionId: session, update })
  const inline = {
    async "native-grok"() {
      await grokUpdate({ sessionUpdate: "hook_execution", hook: "PreToolUse" })
      await grokUpdate({ sessionUpdate: "auto_compact_started", tokens_used: 403803, context_window: 500000, percentage: 81, reason: "Context window 81% full" })
      await grokUpdate({ sessionUpdate: "auto_compact_started", tokens_used: 1, context_window: 2, percentage: 50, reason: "A child session" }, "child-session")
      await grokUpdate({ sessionUpdate: "compaction_checkpoint", checkpoint_id: "c1" })
      await grokUpdate({ sessionUpdate: "auto_compact_completed", tokens_before: 403803, tokens_after: 21289, elapsed_ms: 94952, summary_preview: null })
      await grokUpdate({ sessionUpdate: "session_summary_generated", session_summary: "Compacted fixture" })
      // A loop's firing, on the method grok 1.0.46 sends it on: state for Grok's tasks pane, not the transcript.
      await connection.extNotification("_x.ai/scheduled_task_fired", { sessionId, update: { sessionUpdate: "scheduled_task_fired", task_id: "t1", prompt: "Check the deploy", human_schedule: "every hour", next_fire_at: "2026-10-08T13:00:00Z", subagent_id: "loop-1" } })
      await update({ sessionUpdate: "session_info_update", title: "Renamed by the agent" })
    },
    // grok 1.0.24 sends each prompt back as it starts the turn; so does Devin to a client that groups messages.
    async "echoes-prompt"() {
      await update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "echoes-" }, _meta: { promptIndex: 0 } })
      await update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "prompt" }, _meta: { promptIndex: 0 } })
      await chunk("agent_message_chunk", "Answered once.")
    },
    async "grok-subagent-foreground"() {
      await spawned("foreground-child")
      await turnSpent("foreground-child", "child-turn", spent(10806, 1792, 38))
      await finished("foreground-child", false)
      await turnSpent(sessionId, "foreground-turn", spent(42626, 18432, 220))
    },
    async "grok-subagent-wakes"() {
      await spawned("wake-child")
      await turnSpent(sessionId, "wake-turn", spent(29262, 16640, 159))
    },
    // Updates the ACP SDK refuses: Grok's own kinds on ACP's method (one
    // completion sent twice, as a replay would), a kind nobody declares, and
    // a known kind missing a required field.
    async "refused-updates"() {
      const own = (update, eventId) => connection.sessionUpdate({ sessionId, update, _meta: { eventId, agentTimestampMs: 1 } })
      await own({ sessionUpdate: "auto_compact_started", tokens_used: 1000, context_window: 2000, percentage: 50 }, "fixture-1")
      const completed = { sessionUpdate: "auto_compact_completed", tokens_before: 1000, tokens_after: 200, elapsed_ms: 4200, summary_preview: null }
      await own(completed, "fixture-2")
      await own(completed, "fixture-2")
      await grokUpdate({ sessionUpdate: "future_vendor_kind", value: { evidence: 42 } })
      await update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "" }, discardedNativeField: { evidence: 43 } })
      await update({ sessionUpdate: "mystery_update", value: 1 })
      await update({ sessionUpdate: "tool_call", toolCallId: "no-title" })
      await chunk("agent_message_chunk", "Still streaming.")
    },
    // grok 1.0.44 answering /compact, recorded 2026-10-01: only the
    // completion its automatic compactions also send, then the turn's end.
    async "/compact"() {
      await grokUpdate({ sessionUpdate: "auto_compact_completed", tokens_before: 23278, tokens_after: 9100, summary_preview: null })
    },
    // The running turn reads a message steered in through `_x.ai/interject`.
    async steered() {
      const text = await new Promise((resolve) => { interjected = resolve })
      await chunk("agent_message_chunk", `Steered: ${text}`)
    },
    async "native-mode"() {
      await chunk("agent_message_chunk", `Native mode ${nativeMode}.`)
    },
    // grok 1.0.46 with its own model, 2026-10-12 (probe-provider-turn): the
    // subagent finished 0.6 s before the turn that spawned it completed, and
    // Grok ran the wake once it had.
    async "grok-wake-race"() {
      await subagentWakes()
    },
    // devin 3000.10.23 with its own model, 2026-10-12 (probe-provider-turn): a
    // background subagent that finished while its parent's turn still ran is
    // taken into that turn, which answers it before agent_stopped.
    async "devin-midturn-completion"() {
      await subagentStarted()
      await chunk("agent_message_chunk", "started")
      await update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All checks passed." }, _meta: { "cognition.ai/subagent_context": { parentAgentId: "ag1" } } })
      await subagentCompleted(true, "All checks passed.")
      await chunk("agent_thought_chunk", "A notification arrived; I should acknowledge it.")
      await chunk("agent_message_chunk", "The checks passed.")
    },
    async "native-devin"() {
      await connection.extNotification("_cognition.ai/connection_retry", { sessionId, attempt: 1, maxAttempts: 5, isStreamRetry: true })
      await chunk("agent_message_chunk", "Reconnected.")
      await connection.extNotification("_cognition.ai/turn_stats", { sessionId, turnClientMessageId: "m1" })
      await connection.extNotification("_cognition.ai/agent_stopped", { sessionId, cause: "quota_exhausted", errorMessage: "You have used all of your credits.", stats: {} })
    },
    async "native-devin-gave-up"() {
      await connection.extNotification("_cognition.ai/connection_retry", { sessionId, attempt: 1, maxAttempts: 5, isStreamRetry: true })
      await connection.extNotification("_cognition.ai/turn_stats", { sessionId, turnClientMessageId: "m2" })
      await connection.extNotification("_cognition.ai/agent_stopped", { sessionId, cause: "quota_exhausted", errorMessage: "You have used all of your credits.", stats: {} })
    },
  }
  return {
    async initialize() {
      return { protocolVersion: 1, agentCapabilities: { loadSession: process.env.FIXTURE_PROVIDER === "provider-turn-grok-load" } }
    },
    // grok 1.0.46 loading a session left in plan, probed 2026-10-05: the
    // response lists no modes; the replay carries the mode it restored.
    async loadSession() {
      await update({ sessionUpdate: "current_mode_update", currentModeId: "plan" })
      nativeMode = "plan"
      return {}
    },
    // MCP servers failing while the session opens, before its id reaches
    // the client, as grok 1.0.44 and devin 3000.10.23 report them.
    async newSession() {
      if (process.env.FIXTURE_PROVIDER === "provider-turn-modes") return {
        sessionId,
        modes: { currentModeId: "default", availableModes: [
          { id: "default", name: "Default" }, { id: "plan", name: "Plan" },
          { id: "refused", name: "Refused" }, { id: "slow", name: "Slow" },
        ] },
      }
      if (process.env.FIXTURE_PROVIDER === "provider-turn-grok") {
        await connection.extNotification("_x.ai/mcp/servers_updated", { mcpServers: [{ name: "okserver" }, { name: "crashes" }] })
        await connection.extNotification("_x.ai/mcp/server_status", { sessionId, name: "crashes", status: "unavailable", reason: "handshake_failed",
          detail: "MCP server 'crashes' handshake failed: connection closed: initialize response" })
        await connection.extNotification("_x.ai/mcp/server_status", { sessionId, name: "okserver", status: "ready", reason: "initialized" })
      }
      if (process.env.FIXTURE_PROVIDER === "provider-turn-devin") {
        const output = (channel, message, session = "") => connection.extNotification("_cognition.ai/output", { sessionId: session, channel, level: "warn", message })
        await output("MCP: missing", "MCP server 'missing' connection failed: cannot find binary path")
        await output("MCP", "Failed to connect to MCP server 'missing' for description: cannot find binary path")
        await output("MCP: crashes", "MCP server 'crashes' connection failed: connection closed: initialize response", sessionId)
        await output("MCP", "Failed to connect to MCP server 'crashes' for description: connection closed: initialize response", sessionId)
      }
      return { sessionId }
    },
    // grok 1.0.46, probed 2026-10-05: the message is queued, echoed, and read by the running turn.
    async extMethod(method, params) {
      if (method !== "_x.ai/interject") throw RequestError.methodNotFound(method)
      if (!interjected) return { result: { status: "rejected" } }
      await connection.extNotification("_x.ai/session/interjection", { sessionId, text: params.text })
      setTimeout(() => interjected(params.text), 10)
      return { result: { status: "queued" } }
    },
    async authenticate() {
      return {}
    },
    async setSessionMode({ modeId }) {
      if (modeId === "refused") throw new RequestError(-32000, "Native mode refused")
      if (modeId === "slow") await pause(300)
      nativeMode = modeId
      return {}
    },
    async prompt(params) {
      const name = params.prompt.find((block) => block.type === "text")?.text ?? ""
      await chunk("agent_message_chunk", `Started ${name}.`)
      // A process that dies mid-turn, after its first output and before the
      // prompt's response, as the Cursor SDK child did on an unhandled
      // rejection. Its pipe closes first and the exit follows, as a runtime
      // flushing its logs on the way out does.
      if (name === "exits-mid-turn") {
        await pause(50)
        process.stdout.end()
        setTimeout(() => process.exit(70), 300)
        return new Promise(() => {})
      }
      if (inline[name]) {
        await inline[name]()
        setTimeout(() => void afterwards[name]?.(), 30)
        return { stopReason: "end_turn" }
      }
      if (name.startsWith("devin-")) {
        await subagentStarted()
        await agentStopped("complete")
      }
      setTimeout(() => void sequences[name]?.(), 30)
      return { stopReason: "end_turn" }
    },
    async cancel() {
      cancelled?.()
    },
  }
}, ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
