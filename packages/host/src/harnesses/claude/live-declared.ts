import type { DeclaredLiveDriver } from "../session-code.js"
import type { LiveSessionMode } from "../../contracts/providers-acp.js"
import { NO_NATIVE_EXCLUSION } from "../../contracts/execution-context.js"
import { fileResumeEvidence } from "../native-continuation.js"
import { claudeApprovalAnswerDigest } from "./approval-observer.js"
import { claudeSubmitRunsServer } from "./person-code.js"
import { CLAUDE_SPAWNS } from "./routing.js"
import { claudeReviewCommand } from "./review.js"
import { readClaudeTurn } from "./turn-outcome.js"
import { claudeSessionCheckpoint } from "./session-checkpoint.js"
import { claudeProcessProbe } from "./process-probe.js"
import { claudeLayer } from "./layer.js"
import { CLAUDE_MODEL_TRACE_UNKNOWABLE, CLAUDE_MODEL_TRACE_VIA } from "./model-trace-words.js"
import type { ClaudeSdkDependencies } from "./sdk-driver.js"

/**
 * What Claude's live driver declares, without its session code (`sdk-driver.ts`): the host reads it at every start,
 * and the session code, loaded by the first session (`createClaudeLiveDriver`), declares the same by spreading it.
 */

export const CLAUDE_MODES: LiveSessionMode[] = [
  { id: "default", name: "Ask for approval", access: "ask", enforcement: "provider" },
  { id: "acceptEdits", name: "Accept edits", access: "edits", enforcement: "provider" },
  { id: "plan", name: "Plan", access: "plan", enforcement: "provider" },
  { id: "dontAsk", name: "Deny unapproved tools", access: "deny", enforcement: "provider" },
  { id: "auto", name: "Automatic approval review", access: "auto", enforcement: "provider" },
  { id: "bypassPermissions", name: "Bypass permissions", access: "full", enforcement: "provider" },
]

export const CLAUDE_NATIVE_IDENTITY = { kind: "reported", via: "SDK initialization.account" } as const

// Seen with the Agent SDK 0.3.314 (`scripts/probe-steer-semantics.ts`): steered 4 s into a 15 s command, the model
// heard it in the request after the command returned, and a Stop ended the turn in 0.2 s. Measured again
// 2026-11-03: heard 11.2 s after the steer, stopped in 0.1 s. It goes at priority `next`, so the command runs to its end.
export const CLAUDE_STEERING = { kind: "supported", lands: "step", hears: "at its next step, once the command or subagent it's running returns", via: "A message sent while a turn runs joins the running query and is read at its next step." } as const
export const CLAUDE_CONTEXT_BREAKDOWN = { kind: "itemized", via: "The Agent SDK's `getContextUsage`, by category." } as const
export const CLAUDE_SIDE_QUESTIONS = { kind: "native", via: "Its `/btw`, through the SDK's `side_question` control request, with the side conversation's earlier exchanges as its history." } as const

/** Every declaration of Claude's driver but those the session code answers itself. */
export function claudeLiveDeclared(dependencies: Pick<ClaudeSdkDependencies, "writeHolds" | "prepareApprovals" | "configDir">): Omit<DeclaredLiveDriver, "steering" | "compaction" | "contextBreakdown" | "sideQuestions" | "available" | "startPrefetch"> {
  return {
    provider: "claude",
    launchEnvironment: { kind: "prepared", via: "SDK configuration consumes AdmittedStartOptions.accountLaunch." },
    makoInstructions: { via: "`systemPrompt.append` on the claude_code preset, which Claude Code keeps out of its transcript." },
    ...dependencies.writeHolds && { firstWrite: { via: "The PreToolUse callback Mako registers, which every tool call passes, a subagent's included, and which Claude Code awaits before the tool runs.", submitRuns: claudeSubmitRunsServer } },
    nativeIdentity: CLAUDE_NATIVE_IDENTITY,
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: { kind: "supplied-message-id", evidence: "SDKUserMessage.uuid is dispatch.attemptId; the native history reader preserves it as the user entry ID." },
    approvalEvidence: { kind: "native-decisions", recovery: "retained-observer", nativeRequests: ["structured-question", ...(dependencies.prepareApprovals ? ["tool-permission" as const] : [])], coverage: "Parent AskUserQuestion results in the saved branch; parent tool decisions from the bundled runtime's local native event exporter, retained before delivery. Existing telemetry configuration, custom runtimes, child tools and MCP elicitation retain submission evidence unless a matching observer is available. Missing native events never confirm an answer." },
    planning: { via: "mode", mode: "plan", proposal: "ExitPlanMode's `plan` input, built by answering its permission request",
      feedback: { kind: "in-refusal", via: "the deny message of ExitPlanMode's permission answer, which Claude reads as the tool's result" } },
    approvalAnswerDigest: claudeApprovalAnswerDigest,
    resume: {
      kind: "native",
      via: "The Agent SDK's `resume` option with the session ID, after the session file is checked.",
      wake: "The next message starts a new `claude` process that resumes the session from its file.",
      ...fileResumeEvidence(claudeProcessProbe, claudeSessionCheckpoint),
      readTurn: readClaudeTurn,
      async locate(binding) {
        const account = binding.executionContext?.account
        const name = account?.kind === "configured" ? account.name : "default"
        const { ClaudeTranscript } = await import("./sdk-transcript.js")
        return new ClaudeTranscript(dependencies.configDir(name)).locate(binding.nativeId)
      },
      elsewhere: {
        via: "The same `resume` from the new folder: Claude finds the session by ID and keeps writing its file under the folder it started in.",
        verified: "scripts/test-claude-resume-elsewhere-live.mjs against Claude Code 2.1.290 with a stand-in model.",
        fromWindows: "scripts/prove-windows-records.ts against Claude Code 2.1.358 with the scripted model: its store respelled as Windows writes it, it loaded in a new folder with its turns, told the model that folder and ran its command there.",
      },
    },
    fork: { kind: "native", point: "checkpoint", via: "The Agent SDK's `forkSession` at a checkpoint (`resumeSessionAt`)." },
    questions: { kind: "request", via: "AskUserQuestion reaches Mako as a tool approval carrying its questions; the answers return as the tool's input." },
    nativeAgents: { kind: "observed", via: "Agent and Workflow tool calls and their sidechain messages." },
    nativeRouting: { kind: "per-call", via: "The PreToolUse callback Mako registers refuses every `Agent` (`Task`) call, in the turn or the background and of any type but Mako's own `fin`, and every `Workflow`, with words naming `agents_start` that the model reads as the call's result; agent teams are off; SubagentStart adds the native-child paragraph to a subagent that runs anyway.", verified: { version: "2.1.334", how: "test:native-routing-live (2026-12-03), against the scripted model in a scratch home: on an ordinary Thread and an Apex the model's `Agent` call (in the turn, `general-purpose`) was refused and the model read the agents_start message next, no subagent asked the model or was observed; with no Mako tools the child ran and was observed" }, spawns: CLAUDE_SPAWNS },
    layer: claudeLayer.capabilities,
    modelTrace: { kind: "recorded", via: CLAUDE_MODEL_TRACE_VIA, unknowable: CLAUDE_MODEL_TRACE_UNKNOWABLE, read: async (path) => (await import("./model-trace.js")).readClaudeModelTrace(path) },
    modelRoutes: { kind: "planned", wires: ["anthropic"], via: "`ANTHROPIC_BASE_URL` and a key in one launch's environment, the account profile's own sign-in left as it is; no adapter uses it yet." },
    accountContinuation: { kind: "resumes", via: "Every account's profile links the CLI's own `projects` store, so `resume` under another account opens the same session file, and its next turn sends the transcript to the API on that account's credentials; nothing of the session is kept on Anthropic's side.", verified: "Claude Code 2.1.335, 2026-12-03 (`scripts/prove-claude-account-switch.ts`): in a scratch home with no `~/.claude`, one account signed in through Mako's login and an older one with a store of its own, a session started on the first resumed under the second; the scripted model heard only the second account's token, with the first account's prompt, answer and thinking block and signature in the request, and the older store was merged into the shared one at its launch." },
    modeSwitching: { kind: "native", via: "Claude Code's permission modes, set on the running query with `setPermissionMode`." },
    backgroundStop: { kind: "ends-on-stop", how: "Stop interrupts the turn, drops what the process had queued and stops each background task (`interrupt` with `cancel_queued`, `stop_task`), with or without a running turn, and keeps the process; a CLI that can't, or doesn't within two seconds, has its process closed instead, which ends them, and the next prompt resumes the session. One task stops alone through the SDK's `stopTask`, from its row in the Agents panel." },
    turnRecovery: {
      kind: "continues",
      accepted: "The SDK's echo of the prompt's user message, as the turn starts.",
      exit: "The SDK stream's failure when the process dies settles the session failed and disconnected in one update, with the transcript found by session ID when no hook has reported it yet.",
      tests: ["scripts/test-claude-sdk.ts", "scripts/test-turn-recovery-live.mjs"],
    },
    goals: {
      kind: "native",
      via: "The `/goal` command as a message; Claude has no pause, so Mako pauses with `/goal clear` and resumes by setting the goal again. Its Stop hook's feedback reports each unmet verdict as the turn runs, and the transcript's newest `goal_status` record reports where it stands at the turn's end.",
      budget: "mako",
      send: (command) => ({ via: "message", texts: [command.kind === "set" || command.kind === "resume" ? `/goal ${command.objective}` : "/goal clear"] }),
    },
    promptSuggestions: {
      kind: "pushed",
      via: "The Agent SDK's `promptSuggestions` option, set as the session launches: Claude Code sends one `prompt_suggestion` after a turn's `result`, from that turn's prompt cache. It sends none on a session's first turn, in plan mode, after an API error or near the plan's limit.",
    },
    sessionTitle: { kind: "not-built", reason: "The Agent SDK names a running session only through a control request it doesn't expose (`rename_session`); its `renameSession` appends to the session's file beside the process writing it." },
    review: {
      kind: "native",
      via: "Its `/code-review` command as a message, the target as its argument. Launched with `CLAUDE_CODE_REPORT_FINDINGS`, it reviews inline and reports through `ReportFindings`.",
      start: { via: "message", text: claudeReviewCommand },
    },
    attachments: {
      images: { kind: "inline", via: "A base64 `image` block of a PNG, JPEG, GIF or WebP under 20 MB, read from the staged file (`claudeInputContent`)." },
      files: { kind: "text", via: "The staged file's name, type and path, appended to the prompt's words; its folder's reads allowed at launch (`Read(//<folder>/**)`), so its model reads it unasked." },
    },
    modes: CLAUDE_MODES,
    defaultMode: "default",
  }
}
