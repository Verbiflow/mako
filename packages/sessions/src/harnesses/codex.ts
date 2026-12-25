import { z } from "zod"
import { inclusiveTokens, tokenCount, type HarnessTokens } from "./tokens.js"
import { defineVocabulary } from "./vocabulary.js"
import { cutOffTurn, DIRECT_MESSAGES, RETRY_MARKERS, SETUP_NOTICES, STOP_MARKER } from "../stream-merge.js"

/**
 * The app server reports no tool list. Rollouts record `function_call`
 * names, with an MCP tool's server in its `namespace`, and a code cell's
 * calls as typed items, which the one decoder (`codex-records.ts`) names as
 * the model would have called them (`exec_command` for a command,
 * `apply_patch` for a file change, `mcp__s__t` for an MCP call).
 */
/** 0.176.0 loads these on demand: a model finds them through exec or tool_search, and calls them by these names. */
const DEFERRED = "0.176.0 defers it to a namespace (message_user, goals) a model finds through exec or tool_search; older builds list it, and a call keeps its name."
const MAKO_COMPUTER = "Mako's own computer tool, which Codex records by its bare name; no Codex build defines it."

export const CODEX_VOCABULARY = defineVocabulary({
  harness: "codex",
  checked: {
    version: "0.180.0",
    on: "2026-12-25",
    against: "the sealed model requests of 0.180.0's app-server: 23 tools across 36 model, plan and Apex configurations (scripts/fixtures/native-tools/codex-0.180.0.json), every one the same as 0.178.0's. In 0.178.0, compared with 0.177.4, only exec’s description changed in 33 configurations. 0.177.3's were 0.177.1's, 0.177.0's and 0.176.0's, and 0.177.3 lists gpt-6.3-astra, whose plain, plan and lead configurations carry exactly gpt-6.2-astra's tools; 0.176.0 defers request_user_input (the message_user namespace) and the goal tools (the goals namespace), which a model finds through exec or tool_search, adds list_agent_models wherever it can spawn, gives gpt-5.5 as a lead tool_search, drops web__run's finance, sports, time and weather parameters, and rewords exec and spawn_agent; 0.174.0 drops the web tool's special cases (OpenAI products and primary sources) from exec's and web__run's descriptions, with the same parameters; 0.173.0 rewords exec and spawn_agent for every model with the same parameters; 0.170.0 lists gpt-6.2-sol and gpt-6.2-astra, which alone add send_message_to_user_async and reword exec, and rewords spawn_agent for every model with the same parameters; generated app-server input types and scripted live/store decoder pairs",
  },
  mcp: ["s.t", "s: t"],
  tools: {
    // Codex draws a code cell only when it failed, after its calls' own rows.
    exec: { kind: "code", wraps: { form: "script", callsShown: true } },
    // A failed command that printed nothing answers `Exited with code 1` (`codexCommandOutput`); a rollout without typed items keeps Codex's own header.
    exec_command: { kind: "shell", aliases: ["shell", "local_shell"], effects: { exitText: /^(?:Chunk ID: \S+\nWall time: [^\n]*\nProcess e|E)xited with code (-?\d+)/ } },
    write_stdin: { kind: "shell-input" },
    wait: { kind: "shell-output", label: "Command output" },
    apply_patch: { kind: "edit" },
    read_file: { kind: "read", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    view_image: { kind: "read" },
    write_file: { kind: "write", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    append_to_file: { kind: "write", label: "Append", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    web_search: { kind: "web-search" },
    update_plan: { kind: "todo", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    request_user_input: { kind: "question", unlisted: DEFERRED },
    request_user_input_async: { kind: "question" },
    // A note to the person while the turn goes on; Codex answers it `{"accepted":true}`, live and in the rollout alike.
    send_message_to_user_async: { kind: "other", label: "Message to you" },
    spawn_agent: { kind: "agent" },
    send_message: { kind: "agent-message" },
    send_input: { kind: "agent-message", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    followup_task: { kind: "agent-message" },
    close_agent: { kind: "agent-message", label: "Close agent", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    interrupt_agent: { kind: "agent-message", label: "Interrupt agent" },
    resume_agent: { kind: "agent-message", label: "Resume agent", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    wait_agent: { kind: "agent-wait" },
    list_agents: { kind: "agents" },
    // The models a spawn can pick; offered wherever spawning is.
    list_agent_models: { kind: "other", label: "Agent models" },
    ToolSearch: { kind: "tool-search", aliases: ["tool_search"] },
    list_mcp_resources: { kind: "tool-search", label: "MCP resources" },
    list_mcp_resource_templates: { kind: "tool-search", label: "MCP resource templates" },
    read_mcp_resource: { kind: "read", label: "MCP resource" },
    js: { kind: "computer", unlisted: MAKO_COMPUTER },
    js_reset: { kind: "computer", label: "Reset script", unlisted: MAKO_COMPUTER },
    sleep: { kind: "wait" },
    review: { kind: "review", unlisted: "No model is given it: the row for the review mode `review/start` runs, which ends with its findings." },
    new_context: { kind: "other", label: "New context", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    get_context_remaining: { kind: "other", label: "Context left", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    list_windows: { kind: "list", label: "Context windows", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    list_items: { kind: "list", label: "History", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    read_item: { kind: "read", label: "History item", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    search_contents: { kind: "search", label: "Search history", unlisted: "0.166.0 defines it for no listed model; older rollouts record it." },
    get_goal: { kind: "other", label: "Goal", unlisted: DEFERRED },
    create_goal: { kind: "other", label: "New goal", unlisted: DEFERRED },
    update_goal: { kind: "other", label: "Update goal", unlisted: DEFERRED },
    clock__curr_time: { kind: "other", label: "Clock" },
    web__run: { kind: "web-search", label: "Web" },
  },
  concepts: {
    checked: {
      version: "0.180.0",
      on: "2026-12-25",
      against: "0.180.0's generated app-server inputs (since 0.178.0 they add optional fields Mako doesn't need: config/read's excludeOrigins, an agent message's fileEnvironment, and a function call output's kind and isSteer, which Mako's parser lets through; 0.178.0 changed only the TurnStartParams metadata comments since 0.177.4, whose types were the same as 0.177.3's, 0.177.1's, 0.177.0's and 0.176.0's; 0.176.0 adds thread/fork's useSearchMcp and an image generation input's path as the source computer wrote it, neither read by Mako) and harness:self-report: all 14 declared instruction and hook names found, all four skill locations listed; semantics retained from the prior native and developers.openai.com/codex checks at 0.159.3",
    },
    instructions: {
      files: ["AGENTS.override.md", "AGENTS.md"],
      rules: [],
      user: ["~/.codex/AGENTS.override.md", "~/.codex/AGENTS.md"],
      order: "The global file, then one file per directory from the project root down to the working directory (override first, then AGENTS.md, then project_doc_fallback_filenames), joined root first and capped at project_doc_max_bytes, 32 KiB. Never a folder below the working directory, nor @path imports.",
      walk: "repository", below: "never", imports: "none", onlyWithout: { "AGENTS.md": { name: "AGENTS.override.md", in: "folder" } }, limit: { bytes: 32 * 1024, of: "all" },
    },
    hooks: {
      config: ["~/.codex/hooks.json", "~/.codex/config.toml", ".codex/hooks.json", ".codex/config.toml"],
      events: ["PreToolUse", "PermissionRequest", "PostToolUse", "PreCompact", "PostCompact", "SessionStart", "SessionEnd", "UserPromptSubmit", "SubagentStart", "SubagentStop", "Stop", "Interrupt"],
      control: "Layers merge; project hooks load once the project is trusted, and non-managed hooks need trust by hash (/hooks). Exit 2 or permissionDecision deny blocks a tool; decision block on Stop continues the turn. Handlers: command, mcp_tool. The app-server reports runs as hook/started and hook/completed.",
    },
    skills: ["~/.codex/skills", "~/.agents/skills", ".codex/skills", ".agents/skills"],
    commands: { absent: "0.159 reads no prompt files: ~/.codex/prompts is retired and the binary has no /prompts: route; commands are skills, and a Claude or Cursor command is imported as a source-command-<name> skill." },
    agents: ["~/.codex/agents", ".codex/agents"],
    mcpConfig: ["~/.codex/config.toml", ".codex/config.toml"],
    output: {
      live: "app-server JSON-RPC over stdio",
      headless: ["exec --json"],
    },
    models: "app-server model/list",
  },
  storage: {
    checked: {
      version: "0.159.3",
      on: "2026-10-13",
      against: "openai/codex at c22a06c18 (rollout compression.rs, rollout_file_name.rs, seekable_reader.rs; thread-store rollout_lineage.rs, delete_thread.rs) and the rollouts codex-cli 0.159.3 wrote under ~/.codex",
    },
    where: "~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<thread>[_<rollout>].jsonl, flattened into ~/.codex/archived_sessions when archived, compressed in place after a week untouched and restored on resume; named in ~/.codex/session_index.jsonl and state_5.sqlite",
    encodings: ["plain", "zstd"],
    history: {
      continues: "session_meta.history_base: a revert's new rollout, or a fork, continues the rollout it names up to end_byte_offset",
      rewinds: "event_msg thread_rolled_back: the latest turns, whole",
      copies: "session_meta.forked_from_id on a fork that copied its source's rollout",
    },
    stream: [
      SETUP_NOTICES,
      RETRY_MARKERS,
      DIRECT_MESSAGES,
      STOP_MARKER,
      ...cutOffTurn(["tool"], "Codex 0.159.3 writes a call's function_call to the rollout with its output, so a call its process died under is never kept; the flows of 2026-10-16 stream one in a killed turn (01a144cf-05cb) whose rollout lacks it."),
      {
        holds: "stream",
        entry: { type: "event", label: /^Warning$/ },
        why: "Codex keeps no warning in its rollout: should_persist_event_msg (codex-rs/rollout/src/policy.rs) lists Warning among its transient events, as the decode pairs' server-error recordings on 0.150.0, 0.159.3 and 0.161.0 show.",
      },
      {
        holds: "order",
        entry: { type: "user", steered: true },
        why: "Codex takes a steered message into the model's history at the next step boundary, after the calls of the response it was sampling when turn/steer accepted it; Mako shows it where it was sent. Codex 0.159.3, flows of 2026-10-16, session 01a144cc-cbc2: the question's answer was steered at 13:00:38.429, and the rollout writes the `sleep` call the in-flight response made at 40.538 and the answer at 40.707, as the live `item/started userMessage` at 40.708 also says.",
      },
      {
        holds: "stream",
        entry: { type: "user", command: "review" },
        why: "Mako's /review prompt is its own words for the review it starts with `review/start`, which sends Codex no user message: the rollout keeps the review's EnteredReviewMode item (drawn as its own marker) and the review thread's generated prompt, never the words Mako showed. Codex 0.159.3, flows of 2026-10-16, session 01a144cd-cf33.",
      },
    ],
  },
})

/**
 * Codex's `TokenUsage` in its own terms, from either wire: `input` includes
 * cached input and cache writes, and `output` includes reasoning.
 */
export interface CodexTokenUsage {
  input: number
  cachedInput: number
  cacheWrite: number
  output: number
  reasoning: number
  /** Input and output together: the context the call filled. */
  total?: number
}

/** `TokenUsageBreakdown` on the app-server wire (`thread/tokenUsage/updated`'s `last` and `total`). */
export const CodexWireUsage = z.lazy(() => z.object({
  inputTokens: tokenCount,
  cachedInputTokens: tokenCount,
  cacheWriteInputTokens: tokenCount,
  outputTokens: tokenCount,
  reasoningOutputTokens: tokenCount,
  totalTokens: tokenCount,
}).transform((usage): CodexTokenUsage => ({
  input: usage.inputTokens ?? 0,
  cachedInput: usage.cachedInputTokens ?? 0,
  cacheWrite: usage.cacheWriteInputTokens ?? 0,
  output: usage.outputTokens ?? 0,
  reasoning: usage.reasoningOutputTokens ?? 0,
  total: usage.totalTokens ?? undefined,
})))

/** A rollout `token_count` event's `info.last_token_usage` and `info.total_token_usage`. */
export const CodexRolloutUsage = z.lazy(() => z.object({
  input_tokens: tokenCount,
  cached_input_tokens: tokenCount,
  cache_write_input_tokens: tokenCount,
  output_tokens: tokenCount,
  reasoning_output_tokens: tokenCount,
  total_tokens: tokenCount,
}).transform((usage): CodexTokenUsage => ({
  input: usage.input_tokens ?? 0,
  cachedInput: usage.cached_input_tokens ?? 0,
  cacheWrite: usage.cache_write_input_tokens ?? 0,
  output: usage.output_tokens ?? 0,
  reasoning: usage.reasoning_output_tokens ?? 0,
  total: usage.total_tokens ?? undefined,
})))

export function codexTokens(usage: CodexTokenUsage): HarnessTokens {
  return inclusiveTokens({
    input: usage.input,
    cacheRead: usage.cachedInput,
    cacheWrite: usage.cacheWrite,
    output: usage.output,
    reasoning: usage.reasoning,
  })
}

/**
 * How saved history takes a kind of rollout record: it reads it, skips it
 * as bookkeeping or a copy of another record, or holds content it doesn't
 * draw yet, which a saved thread reports as `undrawn`.
 */
export type CodexRecordReading = "read" | "skipped" | "undrawn"

/**
 * Every record Codex 0.159 persists to a rollout, from its rollout policy
 * (`codex-rs/rollout/src/policy.rs`), by serialized name. Codex's own
 * history builder (`thread_history.rs`) skips the same bookkeeping.
 * `scripts/test-harness-records.ts` holds these to the Codex Mako runs.
 */
export const CODEX_ROLLOUT_ITEMS = {
  session_meta: "read",
  turn_context: "read",
  compacted: "read",
  response_item: "read",
  event_msg: "read",
  token_usage_record: "skipped",
  world_state: "skipped",
  retained_context: "skipped",
  security_risk_score: "skipped",
  inter_agent_communication_metadata: "skipped",
  // Realtime voice, and messages between agents, which neither Codex's own history nor Mako draws.
  realtime_item: "skipped",
  inter_agent_communication: "skipped",
} as const satisfies Record<string, CodexRecordReading>

/** `response_item` payloads by `type`. */
export const CODEX_RESPONSE_ITEMS = {
  message: "read",
  reasoning: "read",
  local_shell_call: "read",
  function_call: "read",
  function_call_output: "read",
  custom_tool_call: "read",
  custom_tool_call_output: "read",
  tool_search_call: "read",
  tool_search_output: "read",
  web_search_call: "read",
  // Encrypted context for the model; the `compacted` record draws the boundary.
  compaction: "skipped",
  context_compaction: "skipped",
  configuration_update: "skipped",
  // The tools a turn offered the model beyond the session's own, for the next request.
  additional_tools: "skipped",
  // A message between agents: the task an agent was spawned on is its prompt; the rest are drawn from each agent call.
  agent_message: "read",
  image_generation_call: "undrawn",
} as const satisfies Record<string, CodexRecordReading>

/** Response items older Codex builds wrote that 0.159 no longer defines, or reads only as another's alias. */
export const CODEX_RETIRED_RESPONSE_ITEMS = {
  web_search_output: "read",
  // `compaction`'s earlier name.
  compaction_summary: "skipped",
  // Undo checkpoints, which never held conversation.
  ghost_snapshot: "skipped",
} as const satisfies Record<string, CodexRecordReading>

/** `event_msg` payloads by `type`. Legacy rollouts write the message events; paginated ones the `item_completed` items instead. */
export const CODEX_EVENTS = {
  task_started: "read",
  turn_started: "read",
  task_complete: "read",
  turn_complete: "read",
  turn_aborted: "read",
  thread_rolled_back: "read",
  thread_settings_applied: "read",
  token_count: "read",
  context_compacted: "read",
  entered_review_mode: "read",
  exited_review_mode: "read",
  item_completed: "read",
  // A legacy rollout's patch result: the FileChange item paginated ones write.
  patch_apply_end: "read",
  // Copies of the response items, which history reads instead.
  user_message: "skipped",
  agent_message: "skipped",
  agent_reasoning: "skipped",
  agent_reasoning_raw_content: "skipped",
  mcp_tool_call_end: "skipped",
  web_search_end: "skipped",
  // The goal is the app-server's `thread/goal/updated`; its turns open with their prompt record.
  thread_goal_updated: "skipped",
  // Each but an agent's end has its agent call, which history reads; live draws no end either.
  sub_agent_activity: "skipped",
  image_generation_end: "undrawn",
} as const satisfies Record<string, CodexRecordReading>

/** `item_completed` items by `type`: Codex's `TurnItem`. */
export const CODEX_TURN_ITEMS = {
  CommandExecution: "read",
  FileChange: "read",
  ContextCompaction: "read",
  Plan: "read",
  EnteredReviewMode: "read",
  ExitedReviewMode: "read",
  // Each has its response item, which history reads instead.
  UserMessage: "skipped",
  AgentMessage: "skipped",
  Reasoning: "skipped",
  WebSearch: "skipped",
  HookPrompt: "skipped",
  // A call a code cell made has no response item of its own; one the model made does, which history reads instead.
  McpToolCall: "read",
  DynamicToolCall: "read",
  CollabAgentToolCall: "read",
  ImageView: "read",
  // A spawn's `started` activity is the spawn's only record in multi-agent v2; the rest have their agent call.
  SubAgentActivity: "read",
  // No response item holds these.
  FunctionCallOutput: "read",
  Extension: "read",
  ImageGeneration: "undrawn",
} as const satisfies Record<string, CodexRecordReading>

/** `Extension` items by `kind` (`codex-rs/ext/items`). */
export const CODEX_EXTENSIONS = {
  "web.search": "read",
  "image_gen.generation": "read",
  // Its `sleep` call and output, which history reads, say the same.
  "clock.sleep": "skipped",
} as const satisfies Record<string, CodexRecordReading>

const readings = (...tables: Record<string, CodexRecordReading>[]) => new Map(tables.flatMap((table) => Object.entries(table)))
const ROLLOUT_READINGS = readings(CODEX_ROLLOUT_ITEMS)
const RESPONSE_READINGS = readings(CODEX_RESPONSE_ITEMS, CODEX_RETIRED_RESPONSE_ITEMS)
const EVENT_READINGS = readings(CODEX_EVENTS)
const TURN_ITEM_READINGS = readings(CODEX_TURN_ITEMS)
const EXTENSION_READINGS = readings(CODEX_EXTENSIONS)

/**
 * How saved history takes one rollout record, by its `type`, its payload's
 * and, for `item_completed`, its item's and an extension item's `kind`;
 * undefined for a kind Codex doesn't write.
 */
export function codexRecordReading(type: string, payload?: string, item?: string, extension?: string): CodexRecordReading | undefined {
  if (type === "response_item") return payload === undefined ? undefined : RESPONSE_READINGS.get(payload)
  if (type !== "event_msg") return ROLLOUT_READINGS.get(type)
  if (payload !== "item_completed") return payload === undefined ? undefined : EVENT_READINGS.get(payload)
  if (item !== "Extension") return item === undefined ? undefined : TURN_ITEM_READINGS.get(item)
  return extension === undefined ? undefined : EXTENSION_READINGS.get(extension)
}
