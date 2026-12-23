import type {
  HookCallback,
  SDKMessage,
  SDKRateLimitInfo,
  SDKResultMessage,
  TerminalReason,
} from "@anthropic-ai/claude-agent-sdk"
import { compactionFailedEvent, event, mcpServerFailedEvent, messageEvent, modelChangedEvent, resetTime, turnFailedEvent, usageLimitEvent, type TranscriptEvent, type UsageLimit } from "@mako/sessions/events"
import type { NativeNotice } from "../../contracts/native-activity.js"
import { claudeMessageKind, knownClaudeMessageKind } from "./sdk-message-kinds.js"

const NOTHING: readonly NativeNotice[] = []

/** The `init` statuses of an MCP server Claude could not start, in Mako's words. */
const MCP_FAILURES = new Map([["failed", "could not connect"], ["needs-auth", "sign-in required"]])

/**
 * What Claude's own reports mean in Mako's shared vocabulary: compaction,
 * retries, usage limits, model fallbacks, notices and why a turn stopped.
 * One per session, so a limit or notification Claude repeats is said once.
 */
export class ClaudeNotices {
  /** Claude said it is compacting and has not yet said it stopped. */
  private compacting = false
  /** What the PostCompact hook reported, for the boundary that follows it. */
  private summary: string | undefined
  private readonly said = new Set<string>()
  /** The turn's refusal is already on record; its `refusal` stop adds nothing. */
  private refused = false
  /** Dates a retry; recorded sessions decode against a fixed clock. */
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  /** Read before decoding the terminal result, which clears the turn's notice state. */
  declined(message: SDKResultMessage): boolean {
    return this.refused || message.stop_reason === "refusal"
  }

  readonly hook: HookCallback = async (input) => {
    if (input.hook_event_name === "PostCompact" && !input.agent_id) this.summary = input.compact_summary
    return {}
  }

  /** `undefined` for a message this SDK does not declare. */
  decode(message: SDKMessage): readonly NativeNotice[] | undefined {
    if (!knownClaudeMessageKind(claudeMessageKind(message))) return undefined
    if (message.type === "rate_limit_event") return this.rateLimit(message.rate_limit_info)
    if (message.type === "result") return this.stopped(message)
    if (message.type !== "system") return NOTHING
    switch (message.subtype) {
      case "status":
        if (message.status === "compacting") {
          this.compacting = true
          return [{ kind: "activity", activity: { kind: "compacting" } }]
        }
        if (!this.compacting) return NOTHING
        this.compacting = false
        return message.compact_result === "failed"
          ? [{ kind: "event", event: compactionFailedEvent(message.compact_error) }, { kind: "activity", activity: null }]
          : [{ kind: "activity", activity: null }]
      case "compact_boundary": {
        const { trigger, pre_tokens, post_tokens, duration_ms } = message.compact_metadata
        const summary = this.summary
        this.compacting = false
        this.summary = undefined
        return [{ kind: "compacted", compaction: {
          trigger: trigger === "auto" ? "automatic" : "manual",
          tokensBefore: pre_tokens,
          tokensAfter: post_tokens,
          durationMs: duration_ms,
          summary,
        } }]
      }
      case "api_retry":
        return [{ kind: "activity", activity: {
          kind: "retrying",
          attempt: message.attempt,
          maxAttempts: message.max_retries,
          reason: message.no_response
            ? "No response from the API"
            : `${sentence(message.error)}${message.error_status ? ` (${message.error_status})` : ""}`,
          retryAt: this.now() + message.retry_delay_ms,
        } }]
      case "model_refusal_fallback":
        this.refused = false
        return notice(modelChangedEvent(
          message.original_model,
          message.fallback_model,
          message.scope === "local" ? "for one reply after a refusal" : "after a refusal",
          refusalText(message.content, message.api_refusal_explanation),
        ))
      case "model_refusal_no_fallback":
        this.refused = true
        return notice(turnFailedEvent(`${message.original_model} declined the request`,
          refusalText(message.content, message.api_refusal_explanation)))
      case "informational":
        // `info` is the CLI's transcript-mode detail; a tool's progress line is superseded by its result.
        if (message.level === "info" || message.tool_use_id) return NOTHING
        return notice(message.level === "warning" ? warning(message.content) : messageEvent("Notice", message.content))
      case "notification":
        return this.once(`notification\0${message.key}\0${message.text}`) ? notice(messageEvent("Notice", message.text)) : NOTHING
      case "local_command_output":
        return notice(messageEvent("Notice", message.content))
      case "session_writes_lost":
        return notice(warning(writesLost(message.lost, message.error_code)))
      case "hook_response":
        return message.outcome === "error"
          ? notice({ ...event("Warning", `${message.hook_name} hook failed`, message.stderr || message.output), tone: "warning", setup: true })
          : NOTHING
      case "init":
        // Every turn opens with `init` and the servers' and plugins' status again.
        return [
          ...message.mcp_servers.flatMap((server): NativeNotice[] => {
            const reason = MCP_FAILURES.get(server.status)
            return reason !== undefined && this.once(`mcp\0${server.name}\0${server.status}`)
              ? notice(mcpServerFailedEvent(server.name, reason))
              : []
          }),
          ...(message.plugin_errors ?? []).flatMap((error): NativeNotice[] =>
            this.once(`plugin\0${error.plugin}\0${error.message}`)
              ? notice({ ...messageEvent(`${error.plugin} plugin didn't load`, error.message, "warning"), setup: true })
              : []),
        ]
      default:
        return NOTHING
    }
  }

  private rateLimit(info: SDKRateLimitInfo): readonly NativeNotice[] {
    if (info.status === "allowed" || !this.once(`limit\0${info.status}\0${info.rateLimitType}\0${info.resetsAt}`)) return NOTHING
    const limit = info.rateLimitType ? LIMITS[info.rateLimitType] : "usage limit"
    // Claude Code reports epoch seconds.
    const resetsAt = info.resetsAt ? info.resetsAt * 1000 : undefined
    const resets = resetsAt ? `resets ${resetTime(resetsAt, this.now())}` : ""
    if (info.status === "allowed_warning") {
      // Said once a window and reset in the conversation, however many times Claude restarts (`TranscriptEvent.nearLimit`).
      const near: UsageLimit = resetsAt ? { window: limit, resetsAt } : { window: limit }
      const used = usedShare(info)
      return notice({ ...warning(line(used === undefined ? `Approaching your ${limit}` : `${used}% of your ${limit} used`, resets)), nearLimit: near })
    }
    if (info.isUsingOverage) return notice(event("Notice", `Reached your ${limit} · using extra usage`))
    const refused: UsageLimit = resetsAt ? { window: limit, resetsAt } : { window: limit }
    return notice(usageLimitEvent({ ...event("Rate limited", line(`Reached your ${limit}`, resets)), tone: "warning" }, refused))
  }

  /** A turn that ended for a reason worth knowing. A failed turn's error shows on its request instead. */
  private stopped(message: SDKResultMessage): readonly NativeNotice[] {
    const refused = this.refused
    this.refused = false
    if (message.is_error || (refused && message.stop_reason === "refusal")) return NOTHING
    const reason = claudeStopReason(message)
    return reason ? notice(warning(reason)) : NOTHING
  }

  private once(key: string): boolean {
    if (this.said.has(key)) return false
    this.said.add(key)
    return true
  }
}

/** Why the turn stopped, in plain words, unless it simply finished or was stopped. */
export function claudeStopReason(message: SDKResultMessage): string | undefined {
  return (message.terminal_reason && TERMINAL[message.terminal_reason]) ||
    (message.stop_reason ? STOPS.get(message.stop_reason) : undefined)
}

/**
 * Since 2.1.337 a turn whose auto mode refused calls it couldn't check ends `is_error` with the model's last answer as
 * its `result` (`permission_denials`' `auto_mode_unchecked`): the turn didn't do all it was asked, so it fails, but
 * what failed is the refused calls, not the answer. Undefined for every other result.
 */
export function claudeUncheckedActions(message: SDKResultMessage): string | undefined {
  if (!message.is_error) return undefined
  const unchecked = message.permission_denials.filter((denial) => denial.auto_mode_unchecked !== undefined)
  if (!unchecked.length) return undefined
  const tools = [...new Set(unchecked.map((denial) => denial.tool_name))]
  const named = tools.length === 1 ? tools[0]! : `${tools.slice(0, -1).join(", ")} and ${tools.at(-1)!}`
  // Since 2.1.346 a call outside auto mode that needed a person's approval, with nobody to ask, is refused the same
  // way. Auto mode had no part in it, so it isn't named.
  if (unchecked.every((denial) => denial.auto_mode_unchecked === "nobody_to_ask")) {
    return `Claude didn't run ${named}: it needed an approval and nobody could be asked`
  }
  // A check that never runs here refuses the same call again; one that gave no verdict (an outage) may answer later.
  const why = unchecked.every((denial) => denial.auto_mode_unchecked === "no_check_in_session")
    ? "its safety check doesn't run in this session"
    : "its safety check gave no verdict"
  return `Auto mode didn't run ${named}: ${why}`
}

const TERMINAL = {
  blocking_limit: "The context window is full",
  rapid_refill_breaker: "The context refilled too fast after compaction",
  prompt_too_long: "The conversation is too long for the model",
  image_error: "An image could not be processed",
  model_error: "The model failed",
  api_error: "The API failed",
  malformed_tool_use_exhausted: "Tool calls kept arriving malformed",
  stop_hook_prevented: "A stop hook ended the turn",
  hook_stopped: "A hook ended the turn",
  max_turns: "Reached the turn limit",
  budget_exhausted: "Reached the spending limit",
  // Since 2.1.346: the share of the 5-hour usage limit the person set for this session is used up, so Claude
  // finished the step it was on and stopped.
  five_hour_line_reached: "Reached this session's share of the 5-hour limit",
  structured_output_retry_exhausted: "Structured output kept failing validation",
  tool_deferred_unavailable: "A deferred tool was unavailable",
  turn_setup_failed: "The turn could not start",
  // Since 2.1.356 (SDK 0.3.356): Claude ended the conversation itself; Claude Code takes no more turns in it and says
  // to start a new session.
  conversation_ended: "Claude ended this conversation; a new conversation can carry on",
  completed: undefined,
  aborted_streaming: undefined,
  aborted_tools: undefined,
  tool_deferred: undefined,
  background_requested: undefined,
} satisfies Record<TerminalReason, string | undefined>

const STOPS = new Map([
  ["max_tokens", "The reply hit the output token limit"],
  ["model_context_window_exceeded", "The reply hit the context window limit"],
  ["refusal", "The model declined to continue"],
])

const LIMITS = {
  five_hour: "5-hour limit",
  seven_day: "weekly limit",
  seven_day_opus: "weekly Opus limit",
  seven_day_sonnet: "weekly Sonnet limit",
  seven_day_overage_included: "weekly limit",
  overage: "extra usage limit",
} satisfies Record<NonNullable<SDKRateLimitInfo["rateLimitType"]>, string>

/**
 * How much of the window Claude says is used, as a whole percent: its
 * reading (`utilization`), else the threshold it just passed
 * (`surpassedThreshold`), each a 0–1 fraction as the usage reading's
 * `utilization` is (`claudeRateLimitWindow`).
 */
function usedShare(info: SDKRateLimitInfo): number | undefined {
  const share = info.utilization ?? info.surpassedThreshold
  return share !== undefined && Number.isFinite(share) && share > 0 ? Math.round(share * 100) : undefined
}

function notice(marker: TranscriptEvent): NativeNotice[] {
  return [{ kind: "event", event: marker }]
}

function warning(text: string): TranscriptEvent {
  return messageEvent("Warning", text, "warning")
}

/** What Claude Code couldn't save as it exited (`session_writes_lost`), and why, in Mako's words. */
function writesLost(lost: readonly string[], code: string): string {
  const why = code === "EDQUOT" ? "the disk quota is used up" : code === "ENOSPC" ? "the disk is full" : `it couldn't write (${code})`
  const what = lost.includes("transcript")
    ? "part of this conversation, so resuming it may miss what it said"
    : "its settings changes"
  return `Claude Code couldn't save ${what}: ${why}.`
}

function refusalText(content: string, explanation: string | null | undefined): string {
  return explanation ? `${content}\n\n${explanation}` : content
}

function line(...parts: string[]): string {
  return parts.filter(Boolean).join(" · ")
}

function sentence(code: string): string {
  const words = code.replace(/_/g, " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}
