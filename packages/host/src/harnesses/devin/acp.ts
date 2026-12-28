import { ACP_FILE_LINKS, acpInlineImages } from "../acp-prompt.js"
import type { NativeStores } from "@mako/sessions/read-only-sqlite"
import { DEVIN_ACP_HOOKS, devinUsageReading, type DevinBilled } from "@mako/sessions/harnesses"
import { devinHoldsWrites, prepareDevinMcp } from "./session-mcp.js"
import { devinResumePolicy } from "./resume.js"
import type { ProviderAcpSource } from "../acp-source.js"
import type { UsageObservation } from "../session-usage.js"
import { devinExecutable } from "./executable.js"
import { devinPermissionTitle } from "./permissions.js"
import { configureDevinEnvironment } from "./environment.js"
import { devinCompaction } from "./compaction.js"
import { DevinAgents, devinChildUpdate } from "./agents.js"
import { devinBackground } from "./background.js"
import { devinProviderTurns } from "./provider-turns.js"
import { devinNotification } from "./notifications.js"
import { devinMcpStartup } from "./mcp-startup.js"
import { DevinPlans } from "./plans.js"
import { hostWarn } from "../../base/host-log.js"
import { devinCheckpoint, devinFork } from "./fork.js"
import { devinSideQuestions } from "./side-questions.js"
import { NO_NATIVE_PROMPT_IDENTITY } from "../../contracts/native-prompt-identity.js"
import { adapters } from "../heavy.js"
import { DEVIN_LAYER } from "./layer.js"
import { DEVIN_ROUTING_VERIFIED, DEVIN_SPAWNS } from "./routing.js"
import { DEVIN_MODEL_TRACE_UNKNOWABLE, DEVIN_MODEL_TRACE_VIA } from "./model-trace-words.js"

/**
 * The session's running bill as the meter counts it: credits, else ACUs, the
 * one unit a seat is billed in. A seat billed by quota reports 0 of both,
 * which is no charge Mako can show, so it reads as none rather than as $0.
 */
function devinBill(billed: DevinBilled | undefined): UsageObservation[] {
  if (billed?.credits) return [{ kind: "costTotal", amount: billed.credits, currency: "credits" }]
  if (billed?.acus) return [{ kind: "costTotal", amount: billed.acus, currency: "ACUs" }]
  return []
}

/** Devin's ACP source, reading Devin's store as `stores` opens it. */
export function createDevinAcpSource(stores: NativeStores): ProviderAcpSource {
  const { nativeSource, ...resume } = devinResumePolicy(stores)
  return {
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    nativeSource,
    resume: {
      kind: "native",
      via: "ACP `session/load` with the session ID.",
      wake: "The next message starts a new `devin` ACP agent that loads the session, replaying its history.",
      ...resume,
      elsewhere: {
        via: "The same `session/load` with the new folder as its `cwd`; Devin's store is global and keeps the first folder on record.",
        verified: "scripts/test-devin-relocate-live.ts against devin 3000.10.23 (Devin.app's CLI), signed in: loaded with its turns, and its next turn remembered them and named the new folder.",
        fromWindows: "scripts/prove-windows-records.ts against devin 3000.18.13 with the scripted model: its store respelled as Windows writes it, it loaded in a new folder with its turns, told the model that folder and ran its command there.",
      },
    },
    fork: {
      kind: "native",
      point: "checkpoint",
      via: "Devin's revert extension: `forkFromStep` copies the session through the node its history ended at when the turn did. A turn from before Mako recorded that node goes as a transcript.",
      checkpoint: (session) => devinCheckpoint(stores, session),
      open: devinFork,
    },
    questions: { kind: "request", via: "The `ask_user_question` tool's request." },
    modelTrace: {
      kind: "recorded",
      via: DEVIN_MODEL_TRACE_VIA,
      unknowable: DEVIN_MODEL_TRACE_UNKNOWABLE,
      read: async (path) => (await import("./model-trace.js")).readDevinModelTrace(stores, path),
    },
    attachments: { images: acpInlineImages("its `initialize` advertises `promptCapabilities.image`, and the `image-prompt` pair shows it read."), files: ACP_FILE_LINKS },
    provider: "devin",
    approvalEvidence: { kind: "native-decisions", recovery: "retained-observer", nativeRequests: ["structured-question"], coverage: "Structured question selections from exact native tool events and the saved main branch. Tool permission choices remain submission-only." },
    planning: { via: "mode", mode: "plan", proposal: "write_plan's rendered plan file, built by answering exit_plan_mode's permission request",
      feedback: { kind: "next-message", reason: "its plan approval is ACP's session/request_permission, whose answer is an option id, and devin 3000.10.23 reads no words with a rejection." } },
    ...DEVIN_ACP_HOOKS,
    hookWrites: {
      via: "The PreToolUse command hook the launch's copy of `config.json` appends for every tool of its that may write (the shell, the file tools, a subagent's and an MCP server's included; its reads don't run it), posting to the conversation server, which answers once the turn's checkpoint holds the workspace; Devin runs no tool before its hooks exit. Only on a launch that routes calls and where no hook or process MCP server of the person's own runs beside it.",
      // A slash command or a shell line may run on submission with no tool call between; which do can't be told surely.
      submitRuns: (text) => /^\s*[/!]/.test(text),
    },
    clientCapabilities: { _meta: { "cognition.ai/subagentSupport": true } },
    nativeRouting: { kind: "per-call", via: "The PreToolUse command hook the launch's copy of `config.json` appends refuses `run_subagent` before it runs, with words naming `agents_start` that the model reads as the call's result (`Tool rejected: …`). On a launch with Mako's hooks (one routing calls).", verified: DEVIN_ROUTING_VERIFIED, spawns: DEVIN_SPAWNS },
    layer: DEVIN_LAYER,
    modelRoutes: { kind: "absent", reason: "Devin runs its models through Devin's own service and takes no endpoint of the person's." },
    accountContinuation: { kind: "resumes", via: "Every account's data folder links Devin's own `sessions.db` (only `credentials.toml` is its own), so `session/load` under another account opens the same session and its next turn sends the whole conversation, signed thinking included, on that account's key.", verified: "Devin 3000.16.11 against the scripted Windsurf server, 2026-12-03 (`scripts/prove-devin-account-switch.ts`): a session made on one account's key loaded under another's, and its next request carried the first account's turns and signed thinking on the second key alone. Devin's service accepting another seat's signed thinking isn't observable there; a refusal hands off with history." },
    agents: { kind: "observed", via: "`run_subagent` calls, whose usage arrives tagged with the subagent's ID.", child: devinChildUpdate, observe: input => new DevinAgents(input) },
    observeBackground: devinBackground,
    providerTurns: devinProviderTurns,
    decodeNotification: devinNotification,
    usageUpdate: (meta) => {
      const reading = devinUsageReading(meta)
      const billed = devinBill(reading.billed)
      if (reading.of === "repeat") return { of: "repeat", observations: billed }
      const spent: UsageObservation[] = reading.tokens ? [{ kind: "spent", tokens: reading.tokens }] : []
      return { of: reading.of, observations: [...spent, ...billed] }
    },
    mcpStartup: devinMcpStartup,
    plans: () => new DevinPlans(),
    permissionTitle: devinPermissionTitle,
    backgroundStop: { kind: "ends-on-stop", how: "Stop kills each running background shell with killBackgroundShell, and its session/cancel ends each background subagent, with or without a running turn; no turn follows. Closing closes stdin, which ends them; a signal would leave them running." },
    compaction: devinCompaction,
    goals: { kind: "mako", reason: "Devin has no goal; its `/loop` repeats one prompt until a review of the diff passes." },
    sideQuestions: devinSideQuestions,
    promptSuggestions: { kind: "unavailable", reason: "Its ACP (CLI 3000.16.11) sends no next prompt." },
    review: {
      kind: "mako",
      reason: "Devin has no command that only reviews: its `/loop` reviews the diff and fixes it. It has a read-only review subagent, which Mako's prompt hands the review to.",
      reviewer: "Hand the review to your review subagent: call `run_subagent` with the `subagent_review` profile, and report what it finds.",
    },
    // Measured 2026-11-03 (`scripts/probe-steer-semantics.ts`): steered 4 s into a 15 s command, the model heard it
    // 6.0 s later, when Devin handed the command back; a Stop ended the turn in 0.1 s. The command runs to its end.
    steering: { kind: "supported", hears: "at its next step, once its running command returns (Devin hands a long one back after about 10 s)", via: "A prompt sent while a turn runs is read at its next step.", wire: "concurrent-prompt" },
    access: {
      native: { edits: "accept-edits", auto: "smart", chat: "ask", plan: "plan", full: "bypass" },
      default: "edits",
    },
    nativeModes: [
      { id: "accept-edits", name: "Code" },
      { id: "smart", name: "Smart" },
      { id: "ask", name: "Ask" },
      { id: "plan", name: "Plan" },
      { id: "bypass", name: "Bypass Permissions" },
    ],
    available: () => devinExecutable() !== null,
    async launch(options) {
      return {
        command: devinExecutable() ?? "devin",
        args: ["acp"],
        // Its handshake's `agentInfo.version` is `0.0.0-dev` from every release (3000.10.23 and 3000.11.205 alike), which
        // names no build; `devin --version` names it (`devin 3000.11.205 (6dea39440ae3)`), in about 10 ms. The version a
        // launch runs is what Mako stamps the session's records with, which a restore weighs (`restoreGate`).
        versionArgs: ["--version"],
        configureEnvironment: configureDevinEnvironment,
        prepareMcp: (servers, env, holdsWrites) => prepareDevinMcp(servers, env, options.routesCalls === true, holdsWrites === true),
        ...options.routesCalls === true && { holdsWrites: devinHoldsWrites },
        async prepareApprovals({ previous, publish }) {
          const { DevinApprovalObserver, readDevinApprovalDecisions } = await adapters.devinApprovals.load("devin approvals")
          if (options.nativePath && options.resume) {
            try {
              for (const decision of readDevinApprovalDecisions(stores, options.nativePath, previous.filter(p => p.sessionId === options.resume))) publish(decision)
            } catch { hostWarn("devin", "Native answer history could not be reconciled") }
          }
          return new DevinApprovalObserver(publish, previous)
        },
      }
    },
  }
}
