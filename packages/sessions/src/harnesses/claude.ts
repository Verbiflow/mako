import { z } from "zod"
import { event, namesUsageLimit, type TranscriptEvent, type TurnCause } from "../events.js"
import { causeBody, outputBody, PROVIDER_TURN_FALLBACK, type ProviderTurnCause } from "../provider-turn.js"
import { exclusiveTokens, tokenCount, type HarnessTokens } from "./tokens.js"
import { defineVocabulary } from "./vocabulary.js"
import { cutOffTurn, DIRECT_MESSAGES, RETRY_MARKERS, SETUP_NOTICES, STOP_MARKER } from "../stream-merge.js"

/** Claude Code's hook events, held to the SDK's `HOOK_EVENTS` by `packages/host/src/harnesses/claude/vocabulary-check.ts`. */
export const CLAUDE_HOOK_EVENTS = [
  "PreToolUse", "PostToolUse", "PostToolUseFailure", "PostToolBatch", "Notification", "UserPromptSubmit", "UserPromptExpansion",
  "SessionStart", "SessionEnd", "Stop", "StopFailure", "Interrupt", "SubagentStart", "SubagentStop", "PreCompact", "PostCompact",
  "PreModelSwitch", "PostModelSwitch", "PermissionRequest", "PermissionDenied", "Setup", "TeammateIdle", "TaskCreated", "TaskCompleted",
  "Elicitation", "ElicitationResult", "ConfigChange", "WorktreeCreate", "WorktreeRemove", "InstructionsLoaded",
  "CwdChanged", "FileChanged", "DirectoryAdded", "MessageDisplay", "PreSkillShellCommand",
] as const

/**
 * The record types Claude Code 2.1.283 writes to a session transcript, from
 * its own loader's table of them. History draws `user`, `assistant`,
 * `system` and `attachment` records and reads the titles; the rest is
 * Claude Code's bookkeeping, such as 2.1.314's `tools-used`, the tools the
 * session has called so far, and 2.1.319's `session-owner` and
 * `resume-head-vouch`, which its loader keeps and drops as it reads. 2.1.326's are
 * provenance: `data-flow-records`, a ledger of where each response's
 * content came from that accumulates through the file, `data-flow-incomplete`,
 * which marks that ledger as partial, and `derived-from`, the session this one
 * was made from (the last one wins). 2.1.334's are bookkeeping: `api-request-resumed`,
 * a paused model request taken up again, kept beside `api-request`, and
 * `denial-counts`, how often permission was refused (the last one wins).
 * 2.1.337's `api-request-route` is bookkeeping too: which provider and kind of
 * credential a model request went through (`customEndpoint` and `key` under
 * Mako's scripted model), written beside each request.
 * `scripts/test-harness-records.ts` holds these
 * lists to the Claude Code the SDK bundles, naming what an upgrade adds.
 */
export const CLAUDE_RECORD_TYPES: readonly string[] = [
  "user", "assistant", "system", "attachment", "progress", "file-history-snapshot",
  "file-history-delta", "last-prompt", "continued-in", "content-replacement", "api-request-shape", "api-request-blob",
  "api-request", "fork-context-ref", "frame-link", "summary", "custom-title", "ended-by-model",
  "ai-title", "tag", "relocated", "agent-name", "agent-color", "agent-setting",
  "pr-link", "artifact-comment-monitor", "artifact-autoreact-ledger", "bridge-session", "history-suppression", "attribution-snapshot",
  "mode", "permission-mode", "isolation-latch", "dev-mods", "memory-mode", "atis-latch",
  "worktree-state", "cost-state", "queue-operation", "observer-ref", "tools-used",
  "resume-head-vouch", "session-owner", "data-flow-records", "data-flow-incomplete", "derived-from",
  "api-request-resumed", "denial-counts", "api-request-route",
]

/**
 * The `system` records Claude Code 2.1.278 to 2.1.314 makes; history draws
 * compactions, refusals and local commands. 2.1.293's additions are signals
 * for a host's UI and its bridge, and a title the transcript's title
 * records also hold. 2.1.310's are bookkeeping: an ephemeral mark a remote
 * client gets once a turn's events are stored (`checkpoint_done`), the
 * stand-in a rewind keeps for a message it can't return to whole
 * (`rewind_stand_in`), and a stream signal (`turn_began_before_init`).
 * 2.1.314's are signals for a remote client, never kept: a plugin's
 * placement (`placed`, written with `persist: false`) and the panes it
 * placed (`ui_placed`), and the prompts a resumed session still holds
 * (`inherited_asks_settled`). 2.1.319's are a stream's: the folder a run
 * started in, for the program that started it (`start_folder`), and the
 * writes a full disk lost as it exited (`session_writes_lost`), which the
 * live session shows as a warning. 2.1.322's are a plugin's notification for a
 * headless session's host and its cancel (`ui_notify`, `ui_notify_cancel`),
 * which Claude Code drops before its own stream, so no session keeps them.
 * 2.1.326's `voice_call_talk` is what was said aloud on a voice call beside
 * the session, which the host running it handed over as background: history
 * draws it as a marker, never as the person's prompt. Its
 * `late_allow_not_run` tells the program running it that an Allow answered
 * after its card closed ran nothing; it goes only to that program's stream,
 * and the transcript keeps the call's own result. 2.1.327's `shell_cwd` is the
 * folder a main-thread shell call left its shell in, sent on the stream only to
 * a host whose PostToolUse matcher asks for it in place of its own hook
 * (`sendsShellCwd`); Mako's hooks don't ask, and no transcript keeps it.
 * 2.1.334's `ui_audio` is a sound clip for a host's own player, sent only on
 * the stream to a host that plays one; no transcript keeps it. 2.1.336's
 * `subagent_file_changes` lists the files subagents and Stop hooks changed
 * since the last one (names and line counts, no hunks), kept and sent at a
 * turn's end where Bash edit diffs are on (by default in bypass and auto);
 * Claude Code's own view draws nothing for it, and nor does history. 2.1.337's
 * `ready_idle` tells a self-hosted runner, on its own activity copy of the
 * stream, that Claude Code has loaded with nothing to run; the SDK's stream
 * and the transcript never carry it.
 */
export const CLAUDE_SYSTEM_SUBTYPES: readonly string[] = [
  "agents_killed", "api_error", "api_retry", "away_summary", "background_tasks_changed",
  "bridge_state", "bridge_status", "checkpoint_done", "cloud_session_delta", "cloud_session_status",
  "code_change_published", "commands_changed", "compact_boundary", "control_request_progress", "dev_intent",
  "elicitation_complete", "feedback_draft_queued", "file_attachments_missing", "file_snapshot", "hook_progress",
  "hook_response", "hook_started", "informational", "inherited_asks_settled", "init",
  "instruction_size_warning", "local_command", "memory_recall", "memory_saved", "mirror_error",
  "model_consent_fallback", "model_fallback", "model_refusal_fallback", "model_refusal_no_fallback", "notification",
  "peer_message_hold", "per_turn_effort_changed", "permission_check_status", "permission_denied", "permission_retry",
  "placed", "plugin_install", "post_turn_summary", "rewind_stand_in", "scheduled_task_fire",
  "session_metadata", "session_state_changed", "session_title_changed", "status", "stop_hook_summary",
  "task_notification", "task_progress", "task_started", "task_summary", "task_updated",
  "thinking_tokens", "tool_host_result", "turn_began_before_init", "turn_duration", "turn_handoff_available",
  "turn_preempted", "turn_starting", "ui_focus", "ui_invalidate", "ui_log",
  "ui_panes", "ui_placed", "ui_scroll", "ui_status", "ui_toast",
  "vcs_state_changed", "worker_shutting_down", "session_writes_lost", "start_folder",
  "ui_notify", "ui_notify_cancel", "voice_call_talk", "late_allow_not_run",
  "shell_cwd", "ui_audio", "subagent_file_changes",
  "ready_idle",
]

/**
 * The attachments Claude Code 2.1.278 to 2.1.310 names: context it gives the model
 * beside a prompt. History reads only `queued_command`, a prompt the person
 * sent while a turn ran. 2.1.310's are context too: goals, the model's output
 * cap (`output_limit_note`), the project docs read, and a question carried
 * across a compaction (`projects_thread_ask`). 2.1.319's are context too: which
 * Claude app the person wrote from (`claude_app_notice`), PDF pages read for
 * a message (`message_pdf_reads`), and the views a widget shows
 * (`widget_context_hint`). 2.1.326's are context too: the project
 * instruction files a session didn't load (`instruction_files_not_loaded`),
 * a note that a linked computer runs its own copy of a plugin server
 * (`linked_plugin_tools_note`), and which tool results the model's next
 * requests replace with a stand-in (`tool_results_cut`), which changes only
 * what is sent, never the results the transcript keeps; a plugin's note to the
 * model (`plugin_note`); a long prompt also saved as a file for the model to
 * read (`prompt_as_file`), whose prompt the transcript keeps whole; and the
 * mark that a request left out files the person attached whole because they
 * no longer fit (`whole_texts_withdrawn`). 2.1.327's is context too: which
 * subagents have waited half a minute or more for a permission answer
 * (`agent_ask_notice`), so the model tells the person rather than taking a
 * chat message as that answer. 2.1.334's are context and bookkeeping: how a
 * prompt's attached file reached the model (`attachment_answer`, left out or
 * rendered), a new account's first-week check-ins (`first_week`), a plugin's
 * rules (`plugin_rules`), a reminder to report progress (`progress_reminder_sent`),
 * a Claude project's instructions carried into the session
 * (`projects_instructions`), the MCP servers a REPL session has
 * (`repl_mcp_servers`), and which tools a request offered or hid
 * (`tool_offer_record`). 2.1.336's are context too: the auto mode's rules,
 * given again only when they change (`auto_mode_rules`), and a routine that
 * fired, by its time, name and trigger (`routine_fire`). 2.1.337's are context
 * too: the names of files a remote client attached (`attached_file_names`), the
 * stand-in for prompts a refusal blocked, withdrawn from what's sent once
 * another model answers (`blocked_prompts_withdrawn`), and whether WebFetch may
 * open pages unasked (`web_fetch_scope_notice`, given in auto mode or when it
 * may not). History draws none of them.
 */
export const CLAUDE_ATTACHMENT_TYPES: readonly string[] = [
  "account_memory_recall", "advisor_stripped", "advisor_tool", "agent_listing_delta", "agent_mention",
  "already_read_file", "artifact_opening_prefetch", "async_hook_response", "async_hook_response_batch", "at_mention_reference",
  "attention_budget", "audio_transcript", "auto_mode", "auto_mode_exit", "bash_output_audience_note",
  "batching_reminder", "batching_reminder_sent", "budget_usd", "command_permissions", "compact_file_reference",
  "context_efficiency", "context_sections", "coordinator_context", "cowork_memory_context", "credential_org",
  "critical_system_reminder", "date", "date_change", "deferred_tools_delta", "deferred_tools_record",
  "diagnostics", "dir_sync_notice", "directory", "dynamic_skill", "edited_image_file",
  "edited_text_file", "elapsed_time_reminder", "environment", "file", "fork_briefing",
  "goal_status", "goals", "hook_additional_context", "hook_blocking_error", "hook_cancelled",
  "hook_deferred_tool", "hook_error_during_execution", "hook_non_blocking_error", "hook_permission_decision", "hook_plugin_listing",
  "hook_stopped_continuation", "hook_success", "hook_system_message", "inlined_image_paths", "instructions",
  "invoked_skills", "language", "max_turns_reached", "mcp_dropped_tools_delta", "mcp_instructions_delta",
  "mcp_resource", "memory_update", "model", "nested_memory", "opened_file_in_ide",
  "output_limit_note", "output_style", "output_style_instructions", "output_token_usage", "pdf_reference",
  "peer_mention", "plan_file_reference", "plan_mode", "plan_mode_exit", "plan_mode_reentry",
  "poll_events", "prefix_delta", "proactivity", "project_doc_reads", "projects_thread_ask",
  "prompt_render_point", "prompt_snapshot", "queued_command", "read_truncation_notice", "relevant_memories",
  "remote_session_change", "repl_mcp_needs_auth", "sandbox_instructions", "secondary_reminder", "secondary_reminder_sent",
  "selected_lines_in_diff", "selected_lines_in_ide", "session_context", "session_cron_carry", "session_settings",
  "silent_turn_reminder", "skill_listing", "skill_mention", "structured_output", "task_reminder",
  "task_status", "team_context", "teammate_mailbox", "teammate_shutdown_batch", "thinking_drop",
  "thinking_stripped", "thread_state", "todo_reminder", "token_usage", "tool_host_result_lines",
  "tool_hosts_correction", "tool_hosts_notice", "tool_search_usage_reminder", "total_tokens_reminder", "ultra_effort_enter",
  "ultra_effort_exit", "ultrathink_effort", "unknown_command_fallback", "withheld_memory", "workflow_keyword_request",
  "workflow_size_guideline_change", "claude_app_notice", "message_pdf_reads", "widget_context_hint",
  "instruction_files_not_loaded", "linked_plugin_tools_note", "tool_results_cut",
  "plugin_note", "prompt_as_file", "whole_texts_withdrawn",
  "agent_ask_notice",
  "attachment_answer", "first_week", "plugin_rules", "progress_reminder_sent", "projects_instructions",
  "repl_mcp_servers", "tool_offer_record",
  "auto_mode_rules", "routine_fire",
  "attached_file_names", "blocked_prompts_withdrawn", "web_fetch_scope_notice",
]

const MCP_RESOURCES = "Defined only beside an MCP server that offers resources; the capture runs with none."
const NATIVE_SEARCH = "The native build Mako runs searches through Bash with its bundled bfs and defines no such tool in any mode; saved sessions still record it."
const TODO_TOOLS = "Defined only with CLAUDE_CODE_ENABLE_TODO_TOOLS set, which Mako doesn't set; the 2.1.290 CLI's print run defines it."

/**
 * What Claude Code answers for a call it never ran: the person declined it,
 * a permission rule or hook denied it, its guard blocked it, or the
 * permission prompt itself failed. Seen in ~/.claude/projects and the SDK's
 * results through 2.1.293.
 */
const CLAUDE_REFUSALS = [
  /^The user doesn't want to proceed with this tool use/,
  /^User rejected tool use/,
  /^Permission to use \S+ (?:has been|was) denied/,
  /^(?:Error: )?Blocked: /,
  /^(?:Error: )?Tool permission request failed/,
]

export const CLAUDE_VOCABULARY = defineVocabulary({
  harness: "claude",
  checked: {
    version: "2.1.348",
    on: "2026-12-16",
    against: "the model request of the SDK's Claude Code 2.1.348, which Mako runs, in every Mako mode (scripts/fixtures/native-tools; the same tools since 2.1.283, AskUserQuestion's, Bash's and DesignSync's descriptions reworded in 2.1.314, DesignSync's again and PushNotification's status optional in 2.1.319, none changed in 2.1.322, Agent's, AskUserQuestion's, ExitWorktree's, Monitor's, Skill's, ToolSearch's and Workflow's descriptions reworded in 2.1.326 with the same parameters, and AskUserQuestion's, Bash's and ListAgents' descriptions reworded in 2.1.327, ListAgents taking an optional page `cursor`, and CronCreate's, DesignSync's, ListAgents' and SendMessage's descriptions reworded in 2.1.334, ToolSearch's max_results optional, none changed in 2.1.335 or 2.1.336, AskUserQuestion's and Bash's reworded in 2.1.337, Bash's shortened in 2.1.341 with the same parameters, and Bash's, EnterPlanMode's, ExitPlanMode's, ExitWorktree's and Workflow's descriptions reworded in 2.1.346 with the same parameters. In 2.1.348 only the descriptions of Bash, Read and Workflow changed), its print-run tools (scripts/fixtures/native-vocabulary/claude-init.json), and ~/.claude/projects through audit:tools as of 2026-10-06",
  },
  mcp: [],
  refusals: CLAUDE_REFUSALS,
  tools: {
    // `bashEditDiff` is the files Claude saw change while the command ran, which can include another process's writes.
    Bash: { kind: "shell", effects: { background: "run_in_background", exitText: /^(?:Error: )?Exit code (-?\d+)/, reported: { form: "edited-files", key: "bashEditDiff" } } },
    Monitor: { kind: "shell", effects: { background: true } },
    BashOutput: { kind: "shell-output", unlisted: "An older Claude Code's; saved sessions still record it." },
    TaskOutput: { kind: "shell-output", label: "Task output", unlisted: "An older Claude Code's; saved sessions still record it." },
    KillShell: { kind: "shell-stop", aliases: ["KillBash"], unlisted: "An older Claude Code's; saved sessions still record it." },
    TaskStop: { kind: "shell-stop", label: "Stop task" },
    Read: { kind: "read", aliases: ["NotebookRead"] },
    ReadMcpResourceTool: { kind: "read", label: "MCP resource", unlisted: MCP_RESOURCES },
    ReadMcpResourceDirTool: { kind: "list", label: "MCP resources", unlisted: MCP_RESOURCES },
    ListMcpResourcesTool: { kind: "tool-search", label: "MCP resources", unlisted: MCP_RESOURCES },
    Edit: { kind: "edit", aliases: ["MultiEdit"], effects: { edits: { old: "old_string", new: "new_string", all: "replace_all", list: "edits" }, reported: { form: "hunks", key: "structuredPatch" } } },
    NotebookEdit: { kind: "edit" },
    Write: { kind: "write", effects: { content: "content", reported: { form: "hunks", key: "structuredPatch", created: { key: "type", value: "create" } } } },
    LS: { kind: "list", unlisted: "An older Claude Code's; saved sessions still record it." },
    Grep: { kind: "search", unlisted: NATIVE_SEARCH },
    Glob: { kind: "find", unlisted: NATIVE_SEARCH },
    WebFetch: { kind: "web-fetch" },
    WebSearch: { kind: "web-search" },
    Agent: { kind: "agent", aliases: ["Task"] },
    Workflow: { kind: "agent", label: "Workflow" },
    SendMessage: { kind: "agent-message" },
    ListAgents: { kind: "agents" },
    TodoWrite: { kind: "todo", unlisted: "An older Claude Code's; saved sessions still record it." },
    TaskCreate: { kind: "todo", unlisted: TODO_TOOLS },
    TaskGet: { kind: "todo", unlisted: TODO_TOOLS },
    TaskList: { kind: "todo", unlisted: TODO_TOOLS },
    TaskUpdate: { kind: "todo", unlisted: TODO_TOOLS },
    EnterPlanMode: { kind: "mode", label: "Plan mode" },
    ExitPlanMode: { kind: "plan-exit" },
    AskUserQuestion: { kind: "question" },
    Skill: { kind: "skill", aliases: ["SlashCommand"] },
    ToolSearch: { kind: "tool-search" },
    ScheduleWakeup: { kind: "wait" },
    CronCreate: { kind: "other", label: "Schedule" },
    CronDelete: { kind: "other", label: "Remove schedule" },
    CronList: { kind: "other", label: "Schedules" },
    RemoteTrigger: { kind: "other", label: "Remote trigger", unlisted: "Not in the sealed capture, which has no claude.ai login; the 2.1.290 CLI's print run on one defines it." },
    EnterWorktree: { kind: "other", label: "Enter worktree" },
    ExitWorktree: { kind: "other", label: "Leave worktree" },
    PushNotification: { kind: "other", label: "Notify" },
    SendUserFile: { kind: "other", label: "Send file", unlisted: "An older Claude Code's; saved sessions still record it." },
    ReportFindings: { kind: "review" },
    DesignSync: { kind: "other", label: "Design sync" },
  },
  concepts: {
    checked: {
      version: "2.1.348",
      on: "2026-12-16",
      against: "SDK 0.3.348 types and the init recording, which adds ask_remote_control_permission_v1 and rewind_replaces_restart_v2. The hook list matches 0.3.346 (HOOK_EVENTS, unchanged from 0.3.283 to 0.3.327, adds PreSkillShellCommand in 0.3.334 and Interrupt in 0.3.335, which Mako sets no hook for, and none in 0.3.336, 0.3.337, 0.3.341 or 0.3.346; 0.3.346's terminal reason five_hour_line_reached, a turn stopped at the share of the 5-hour limit the person set for the session, which Mako's notice names, and its auto_mode_unchecked `nobody_to_ask`, a call outside auto mode refused for want of someone to approve it, which Mako's failed turn names without blaming auto mode; 0.3.346's settingsDelivery, which Mako sets to `argv` itself, since its inline settings hold no credential; 0.3.341's askWhenAutoModeCannotCheck, which sends a call auto mode couldn't check to canUseTool marked autoModeUnchecked instead of refusing it, is an option Mako doesn't set, so its calls stay refused as before; 0.3.336's permission answer may be classified `config`, an answer no person gave, which Mako never sends, as it answers only what the person or an Apex chose; mcpServersDelivery defaults to `initialize` from 0.3.334, which Mako sets itself; AgentDefinition's observer may name up to four agents in 0.3.326; Settings adds a plugin's `engines` and a sandbox auto-approval in 0.3.326 and a runner host's allowNestedModelAccessUnderForceLogin in 0.3.327, and AgentDefinition ignores an in-process MCP server in its mcpServers from 0.3.327, none of them where Mako reads or sets), code.claude.com docs (memory, hooks, skills, sub-agents, mcp, settings) as read on 2026-10-06, and the build the SDK bundles through harness:self-report",
    },
    instructions: {
      files: ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", ".claude/AGENTS.md"],
      rules: [".claude/rules"],
      user: ["~/.claude/CLAUDE.md", "~/.claude/rules"],
      order: "Managed policy, then the user's, then every directory from the filesystem root down to the working directory, concatenated, CLAUDE.local.md after CLAUDE.md; a subdirectory's files load when a tool touches it. AGENTS.md is read only in a project with no CLAUDE.md (instructionFiles claude-md-or-agents-md), so a subfolder's AGENTS.md is skipped beside a root CLAUDE.md. @path imports, four hops deep, but not in a file above the working directory (2.1.335, also on the bare CLI).",
      walk: "filesystem", below: "lazy", imports: "at-or-below-working-directory", onlyWithout: { "AGENTS.md": { name: "CLAUDE.md", in: "project" } },
    },
    hooks: {
      config: ["~/.claude/settings.json", ".claude/settings.json", ".claude/settings.local.json"],
      events: CLAUDE_HOOK_EVENTS,
      control: "Exit 2 blocks with stderr as the reason; exit 0 stdout JSON: continue, decision, hookSpecificOutput (PreToolUse permissionDecision allow|deny|ask|defer, updatedInput). Handlers: command, prompt, agent, http, mcp_tool. Also from plugin hooks/hooks.json and skill or agent frontmatter.",
    },
    skills: ["~/.claude/skills", ".claude/skills"],
    commands: { folders: ["~/.claude/commands", ".claude/commands"], note: "Merged into skills; command files still load, `dir/name.md` as /dir:name." },
    agents: ["~/.claude/agents", ".claude/agents"],
    mcpConfig: ["~/.claude.json", ".mcp.json"],
    output: {
      live: "Agent SDK over stream-json, with control requests",
      headless: ["text", "json", "stream-json"],
    },
    models: "SDK supportedModels() (control request list_models)",
  },
  storage: {
    checked: {
      version: "2.1.296",
      on: "2026-10-13",
      against: "the 2.1.296 binary's transcript writer (last-prompt, continued-in, forkedFrom) and the transcripts 2.1.283 wrote under ~/.claude/projects",
    },
    where: "~/.claude/projects/<working directory, non-alphanumerics as ->/<session>.jsonl, with <session>/subagents/; resuming appends to the same file",
    encodings: ["plain"],
    history: {
      branches: "parentUuid, with an explicit last-prompt's leafUuid after a rewind naming the message the conversation continues from (the nil id clears it)",
      copies: "forkedFrom.sessionId on /branch, --fork-session and a background continuation, whose source then names it in continued-in",
    },
    stream: [
      SETUP_NOTICES,
      RETRY_MARKERS,
      DIRECT_MESSAGES,
      STOP_MARKER,
      ...cutOffTurn(["tool", "text", "thinking"], "Claude Code 2.1.283 writes no tool_use whose turn was stopped or killed before its result, nor the words streamed before it; the flows of 2026-10-16 stream them in a stopped turn (71eaf23a) and a killed one (fb9a6b64) whose transcripts lack them."),
      {
        holds: "stream",
        entry: { type: "event", label: /^(Warning|Notice|Rate limited)$/ },
        why: "Claude Code streams its system notices (informational, notification, rate_limit_event) to its client and writes none to the transcript; the decode pairs' plan-mode recordings on 2.1.278, 2.1.293 and 2.1.296 stream an informational warning their transcripts lack.",
      },
    ],
  },
})

/**
 * The `usage` Claude's API reports on each assistant message and on a
 * turn's result, as the SDK streams it and the session file saves it.
 * `input_tokens` leaves out what the cache supplied.
 */
export const ClaudeUsage = z.lazy(() => z.object({
  input_tokens: tokenCount,
  output_tokens: tokenCount,
  cache_read_input_tokens: tokenCount,
  cache_creation_input_tokens: tokenCount,
  cache_creation: z.object({ ephemeral_1h_input_tokens: tokenCount }).nullish().catch(undefined),
  /** `standard` or `fast`: the mode the call was made in. */
  speed: z.string().nullish().catch(undefined),
}))
export type ClaudeUsage = z.infer<typeof ClaudeUsage>

export function claudeTokens(usage: ClaudeUsage): HarnessTokens {
  return exclusiveTokens({
    input: usage.input_tokens,
    output: usage.output_tokens,
    cacheRead: usage.cache_read_input_tokens,
    cacheWrite: usage.cache_creation_input_tokens,
  })
}

/** The part of `cacheWrite` written to the one-hour cache, which Anthropic prices apart from the five-minute one. */
export function claudeHourCacheWrites(usage: ClaudeUsage): number {
  return usage.cache_creation?.ephemeral_1h_input_tokens ?? 0
}

/**
 * What a Claude Code task notification reports, from its `status` and the
 * summary sentence Claude Code writes. The summary is the only place Claude
 * puts the command's name and exit code, in these shapes (Claude Code 2.1,
 * every shape found in this machine's sessions on 2026-10-12):
 * `Background command "…" completed (exit code 0)`,
 * `Background command "…" failed with exit code 1`,
 * `Background command "…" was stopped`,
 * `Background shell command didn't finish before the previous session ended`,
 * `Agent "…" finished`, `Agent "…" failed: <why>`, `Monitor event: "…"`,
 * `Monitor "…" stream ended`. A summary in no known shape keeps only what
 * `status` says.
 */
export function claudeTaskCause(summary: string, status?: string): TurnCause | undefined {
  const text = summary.replace(/\s+/g, " ").trim()
  const quoted = (rest: string) => /^"(.*)"(?=\s|$)/.exec(rest)?.[1]?.slice(0, 200)
  const failed = claudeAgentFailure(text)
  if (failed) {
    const cause: TurnCause = { kind: "agent", outcome: "failed" }
    if (failed.name) cause.name = failed.name
    if (namesUsageLimit(failed.error)) cause.limit = {}
    return cause
  }
  const command = /^Background command (".*")\s+(completed|failed|was stopped)\b(.*)$/.exec(text)
  if (command) {
    const exit = /exit code (-?\d+)/.exec(command[3] ?? "")?.[1]
    const exitCode = exit === undefined ? undefined : Number(exit)
    const outcome = command[2] === "was stopped" ? "stopped" : command[2] === "failed" || (exitCode !== undefined && exitCode !== 0) ? "failed" : "finished"
    const cause: TurnCause = { kind: "command", outcome }
    const name = quoted(command[1]!)
    if (name) cause.name = name
    if (exitCode !== undefined) cause.exitCode = exitCode
    return cause
  }
  if (/^Background (?:shell )?command didn't finish\b/.test(text)) return { kind: "command", outcome: "unfinished" }
  const agent = /^Agent (".*")\s+(?:finished|completed|failed|was stopped)$/.exec(text)
  if (agent) {
    const cause: TurnCause = { kind: "agent", outcome: claudeOutcome(status) }
    const name = quoted(agent[1]!)
    if (name) cause.name = name
    return cause
  }
  const monitorEvent = /^Monitor event: (".*")$/.exec(text)
  if (monitorEvent) {
    const name = quoted(monitorEvent[1]!)
    return name ? { kind: "monitor", outcome: "event", name } : { kind: "monitor", outcome: "event" }
  }
  const monitorEnded = /^Monitor (".*") stream ended$/.exec(text)
  if (monitorEnded) {
    const name = quoted(monitorEnded[1]!)
    return name ? { kind: "monitor", outcome: "ended", name } : { kind: "monitor", outcome: "ended" }
  }
  if (!status) return undefined
  const said = text.slice(0, 200)
  return said ? { kind: "task", outcome: "finished", name: said } : { kind: "task", outcome: "finished" }
}

/**
 * A `<task-notification>` as Claude Code 2.1 writes it into the session
 * (the prompt of the turn it runs on it, or a queued command inside one),
 * field by field. Every shape on this machine on 2026-10-12: a command's
 * carries its output file and status, an agent's its report (`<result>`)
 * and `<usage>`, a monitor's what it printed (`<event>`).
 */
export interface ClaudeTaskNotification {
  taskId?: string
  toolUseId?: string
  outputFile?: string
  status?: string
  summary?: string
  /** An agent's report, as it wrote it. */
  result?: string
  /** What a monitor printed since its last event. */
  event?: string
  /** How long an agent ran. */
  durationMs?: number
}

/** The text between the first `<tag>` and the last `</tag>`, or `undefined`. */
function tagged(text: string, tag: string): string | undefined {
  const open = text.indexOf(`<${tag}>`)
  const close = text.lastIndexOf(`</${tag}>`)
  return open < 0 || close < open ? undefined : text.slice(open + tag.length + 2, close)
}

/**
 * Claude Code escapes `&`, `<` and `>` inside a notification's free text (an
 * agent's report, a monitor's output). `&amp;` goes last, so a report that
 * quoted `&lt;` reads `&lt;`, not `<`.
 */
function unescaped(text: string): string {
  return text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")
}

/** The note Claude Code puts before a report it neutralized, addressed to the model, not the reader. */
const HARNESS_NOTE = /^\[harness: [^\]\n]*\]\s*/

/** A `<task-notification>`'s fields, or `undefined` when `text` isn't one. */
export function parseClaudeTaskNotification(text: string): ClaudeTaskNotification | undefined {
  const trimmed = text.trimStart()
  if (!trimmed.startsWith("<task-notification>")) return undefined
  const notification: ClaudeTaskNotification = {}
  const line = (tag: string) => tagged(trimmed, tag)?.replace(/\s+/g, " ").trim() || undefined
  const taskId = line("task-id")
  const toolUseId = line("tool-use-id")
  const outputFile = line("output-file")
  const status = line("status")
  const summary = line("summary")
  if (taskId) notification.taskId = taskId
  if (toolUseId) notification.toolUseId = toolUseId
  if (outputFile) notification.outputFile = outputFile
  if (status) notification.status = status
  if (summary) notification.summary = summary.slice(0, 500)
  const result = tagged(trimmed, "result")
  if (result?.trim()) notification.result = unescaped(result).replace(HARNESS_NOTE, "").trim()
  const event = tagged(trimmed, "event")
  if (event?.trim()) notification.event = unescaped(event).trim()
  const duration = /^\d+$/.exec(line("duration_ms") ?? "")?.[0]
  if (duration) notification.durationMs = Number(duration)
  return notification
}

/**
 * The turn Claude Code runs on a task notification, or the marker for one
 * it took in mid-turn: its summary as the sentence, what settled, and what
 * there is to read. `output` is the tail of a command's output file, which
 * the notification itself never carries.
 */
export function claudeTaskTurn(notification: ClaudeTaskNotification, output?: string): ProviderTurnCause {
  const reason = notification.summary ?? PROVIDER_TURN_FALLBACK
  const cause = claudeTaskCause(reason, notification.status ?? "completed")
  const turn: ProviderTurnCause = cause ? { reason, cause } : { reason }
  switch (cause?.kind) {
    case "agent":
      if (notification.taskId) cause.agentId = notification.taskId
      if (notification.durationMs !== undefined) cause.durationMs = notification.durationMs
      turn.body = causeBody(notification.result ?? claudeAgentFailure(reason)?.error)
      break
    case "monitor": {
      const event = notification.event
      const first = event?.split("\n", 1)[0]?.trim()
      if (first) cause.output = first.slice(0, 200)
      if (event && (event.includes("\n") || event.length > 200)) turn.body = outputBody(event)
      break
    }
    case "command":
      turn.body = outputBody(output)
      break
  }
  if (!turn.body) delete turn.body
  return turn
}

/** Whether the notification's body is a command's output, which only the task's output file holds. */
export function claudeTaskReadsOutput(notification: ClaudeTaskNotification): boolean {
  return claudeTaskCause(notification.summary ?? PROVIDER_TURN_FALLBACK, notification.status ?? "completed")?.kind === "command"
}

/** The marker for a notification Claude took in while a turn ran, live and saved alike. */
export function claudeTaskMarker(turn: ProviderTurnCause): TranscriptEvent {
  const marker = event(turn.reason, undefined, turn.body)
  if (turn.cause) marker.cause = turn.cause
  return marker
}

/**
 * `Agent "…" failed: <why>`, the summary Claude Code 2.1 writes for an agent
 * an error ended, such as `Agent terminated early due to an API error: You've
 * hit your session limit · resets 3:20am (…) (error type rate_limit, HTTP 429…)`.
 */
function claudeAgentFailure(summary: string): { name?: string; error: string } | undefined {
  const match = /^Agent "(.*?)" failed: (.+)$/.exec(summary)
  if (!match) return undefined
  const name = match[1]!.slice(0, 200)
  return name ? { name, error: match[2]! } : { error: match[2]! }
}

/** A task notification's `status`: completed, failed, stopped or killed. */
function claudeOutcome(status: string | undefined): "finished" | "failed" | "stopped" {
  return status === "failed" ? "failed" : status === "stopped" || status === "killed" ? "stopped" : "finished"
}
