import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"

type Kind<Message> = Message extends { type: "system"; subtype: infer Subtype extends string }
  ? `system/${Subtype}`
  : Message extends { type: infer Type extends string } ? Type : never

/**
 * Where each message reaches the user: `shown` in the transcript or status
 * row, `state` on the live session, or `ignored` as bookkeeping. Every
 * message the SDK Mako builds against declares is listed; Claude Code can be
 * newer than the SDK, and a message outside this list is logged once so its
 * arrival is on record.
 */
const KNOWN = {
  assistant: "shown",
  user: "shown",
  result: "shown",
  stream_event: "shown",
  rate_limit_event: "shown",
  "system/compact_boundary": "shown",
  "system/status": "shown",
  "system/api_retry": "shown",
  "system/model_refusal_fallback": "shown",
  "system/model_refusal_no_fallback": "shown",
  "system/local_command_output": "shown",
  "system/informational": "shown",
  "system/notification": "shown",
  /** Only a failed hook; Mako asks for no hook events, so these are startup hooks. */
  "system/hook_response": "shown",
  "system/task_notification": "shown",
  "system/task_started": "shown",
  "system/task_updated": "shown",
  "system/task_progress": "shown",
  /** A full disk lost lines of the transcript or Claude's own settings: resuming may miss part of the conversation. */
  "system/session_writes_lost": "shown",
  "system/init": "state",
  "system/background_tasks_changed": "state",
  "system/commands_changed": "state",
  conversation_reset: "state",
  /** Its tool's result carries the denial. */
  "system/permission_denied": "ignored",
  tool_progress: "ignored",
  tool_use_summary: "ignored",
  auth_status: "ignored",
  /** Nothing in the transcript: the driver reads it before decoding and passes it on as `live-prompt-suggestion` (`claudePromptSuggestion`). */
  prompt_suggestion: "ignored",
  "system/hook_started": "ignored",
  "system/hook_progress": "ignored",
  "system/control_request_progress": "ignored",
  "system/plugin_install": "ignored",
  "system/thinking_tokens": "ignored",
  "system/session_state_changed": "ignored",
  "system/worker_shutting_down": "ignored",
  "system/files_persisted": "ignored",
  "system/memory_recall": "ignored",
  "system/elicitation_complete": "ignored",
  "system/mirror_error": "ignored",
} satisfies Record<Kind<SDKMessage>, "shown" | "state" | "ignored">

/**
 * Kinds Claude Code sends that the SDK's types don't declare yet, with the
 * CLI they were first seen from. Parse these before reading them. A kind the
 * SDK starts typing fails to compile here: move it to `KNOWN` and read it
 * through the SDK's type.
 */
const NEWER = untyped({
  /**
   * Claude Code 2.1.283: each prompt Mako sends, by its uuid, is `queued`,
   * `started`, `completed` or `cancelled`. `queued` arrives before the turn's
   * `init`, so it can acknowledge the initial prompt. A steer waits for its start. Still untyped in
   * SDK 0.3.293.
   */
  command_lifecycle: "state",
  /**
   * Claude Code 2.1.326: an Allow that came after its card closed ran
   * nothing, and why. The call's own result already says how it ended.
   * Untyped in SDK 0.3.326.
   */
  "system/late_allow_not_run": "ignored",
  /**
   * Claude Code 2.1.336: at a turn's end, the files its subagents and Stop
   * hooks changed since the last one (`bash_edit_diff`: names and line counts,
   * no hunks), sent where Bash edit diffs are on, as they are by default in
   * bypass and auto. Mako refuses native subagents and sets no Stop hook, and
   * Claude Code's own view draws nothing for it. Untyped in SDK 0.3.336.
   */
  "system/subagent_file_changes": "ignored",
})

function untyped<const Kinds extends Record<string, "shown" | "state" | "ignored">>(
  kinds: Kinds & { readonly [Typed in Kind<SDKMessage>]?: never }
): Kinds {
  return kinds
}

const CommandLifecycleSchema = z.lazy(() => z.object({
  type: z.literal("command_lifecycle"),
  command_uuid: z.string(),
  state: z.string(),
}))

/** A prompt's progress through Claude Code's queue, from a CLI newer than the SDK's types. */
export function claudeCommandLifecycle(message: SDKMessage): z.infer<typeof CommandLifecycleSchema> | undefined {
  // Every message comes through here: one this can't be stops on its `type`, where a failed parse would build an error.
  const kind: string = message.type
  if (kind !== "command_lifecycle") return undefined
  return CommandLifecycleSchema.safeParse(message).data
}

/**
 * Whether `message` ends a turn Claude Code started itself on a notification (its `origin`), one that didn't take
 * Mako's message `id`: its result names neither it nor anything else (2.1.283: a notice of background work found
 * stopped as a session reopened, `num_turns` 0, recorded 2026-10-23).
 */
/**
 * A result that doesn't end the turn: a steer aborted the step it landed in,
 * a reply streaming or a command running, and Claude opens a query for it
 * after this result (Claude Code 2.1.278 and 2.1.293, `steered-shell`
 * pairs); or more turns are queued behind it.
 */
export function claudeTurnGoesOn(message: SDKMessage, steered: boolean): boolean {
  if (message.type !== "result") return false
  if (steered && (message.terminal_reason === "aborted_streaming" || message.terminal_reason === "aborted_tools")) return true
  return (message.queued_turn_count ?? 0) > 0
}

/** The next prompt Claude Code suggests after a turn (`promptSuggestions`), or undefined for any other message or an empty one. */
export function claudePromptSuggestion(message: SDKMessage): string | undefined {
  if (message.type !== "prompt_suggestion") return undefined
  return message.suggestion.trim() || undefined
}

export function claudeOwnTurnEnded(message: SDKMessage, id: string): boolean {
  if (message.type !== "result") return false
  return message.origin?.kind === "task-notification" && message.user_message_uuid !== id && !(message.user_message_uuids ?? []).includes(id)
}

/** The ids of the messages Mako sent that `message` shows Claude Code took: a queued command, a user message, or the ones a reply answers. */
export function claudeAcknowledged(message: SDKMessage): Set<string> {
  const ids = new Set<string>()
  const lifecycle = claudeCommandLifecycle(message)
  if (lifecycle && (lifecycle.state === "queued" || lifecycle.state === "started" || lifecycle.state === "completed")) ids.add(lifecycle.command_uuid)
  if (message.type === "user" && message.uuid) ids.add(message.uuid)
  if ("user_message_uuid" in message && message.user_message_uuid)
    ids.add(message.user_message_uuid)
  if ("user_message_uuids" in message)
    for (const id of message.user_message_uuids ?? []) ids.add(id)
  return ids
}

const kinds = (where: "shown" | "state" | "ignored") =>
  [...Object.entries(KNOWN), ...Object.entries(NEWER)].flatMap(([kind, place]) => place === where ? [kind] : [])

/** Kinds the decoder or driver turns into something the user sees or the session reads. */
export const CLAUDE_DECODED_KINDS: ReadonlySet<string> = new Set([...kinds("shown"), ...kinds("state")])
/** Kinds known as bookkeeping; they decode to nothing. */
export const CLAUDE_SILENT_KINDS: ReadonlySet<string> = new Set(kinds("ignored"))

export function claudeMessageKind(message: SDKMessage): string {
  return message.type === "system" ? `system/${message.subtype}` : message.type
}

/** Whether this SDK declares the kind; one it does not is a newer Claude Code's. */
export function knownClaudeMessageKind(kind: string): boolean {
  return Object.hasOwn(KNOWN, kind) || Object.hasOwn(NEWER, kind)
}
