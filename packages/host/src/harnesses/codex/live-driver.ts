import { prefetchProcess } from "../start-prefetch.js"
import { NO_NATIVE_PROMPT_IDENTITY } from "../../contracts/native-prompt-identity.js"
import { codexQuestionAnswer } from "./questions.js"
import { CodexQuestionReader } from "./question-reader.js"
import { codexExecutableCandidates, codexStartFiles, type CodexExecutables } from "./executable.js"
import { codexAccessModes, CODEX_DEFAULT_MODE } from "./access.js"
import { CODEX_PLAN_OPTION } from "@mako/sessions/model-catalog"
import type { ProviderLiveDriver } from "../live-driver.js"
import type { ProviderProcessProbe } from "../../threads/index.js"
import type { CodexEngine } from "../codex-app.js"
import type { HarnessContext } from "../host.js"
import { fileResumeEvidence } from "../native-continuation.js"
import { readCodexTurn } from "./turn-outcome.js"
import { NO_NATIVE_EXCLUSION } from "../../contracts/execution-context.js"
import { codexLayer } from "./layer.js"
import { CODEX_MODEL_TRACE_UNKNOWABLE, CODEX_MODEL_TRACE_VIA } from "./model-trace-words.js"

export const CODEX_NATIVE_IDENTITY = { kind: "reported", via: "app-server account/read" } as const

/** The app-server engine loads with the first session; a host that never opens one never loads it. */
export function createCodexLiveDriver(probe: ProviderProcessProbe, context: Pick<HarnessContext, "dataRoot" | "streams" | "writeHolds">, executables?: CodexExecutables): ProviderLiveDriver {
  const questions = new CodexQuestionReader()
  let loading: Promise<CodexEngine> | undefined
  const engine = () => (loading ??= import("../codex-app.js").then(({ createCodexEngine }) => createCodexEngine(context, executables)))
  return {
    provider: "codex",
    launchEnvironment: { kind: "prepared", via: "app-server spawn consumes AdmittedStartOptions.accountLaunch." },
    makoInstructions: { via: "`turn/start` additionalContext as an application entry, which Codex gives the model as developer context and records as plumbing, never a user message." },
    ...context.writeHolds && { firstWrite: {
      via: "The PreToolUse command hook Mako's session config installs for `Bash|apply_patch` and every MCP tool (shell, file edits, servers, in code mode too), posting to the conversation server, which answers once the turn's checkpoint holds the workspace; on a launch serving Mako's tools. Where Codex's app-server reports the person's own hooks, process MCP servers or enabled plugins, every tool the hook sees waits, reads included.",
      openCommands: "`write_stdin` into a command left running runs no PreToolUse hook (Codex skips it as the continuation of a `Bash` call), so a turn holds no writes while one runs.",
    } },
    nativeIdentity: CODEX_NATIVE_IDENTITY,
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    approvalEvidence: { kind: "native-decisions", recovery: "retained-observer", nativeRequests: ["tool-permission"], coverage: "Native codex.tool_decision user events confirm once/session/decline/abort for a unique command or file approval. Repeated tool IDs, amendments and other request families remain unconfirmed. Normalized decisions survive reconnect; request-resolved alone is not confirmation." },
    planning: { via: "setting", option: CODEX_PLAN_OPTION.id, proposal: "The Plan collaboration mode's plan item, built by a message that asks for the implementation",
      feedback: { kind: "next-message", reason: "the plan arrives as the turn ends and nothing waits on an answer." } },
    resume: {
      kind: "native",
      via: "`thread/resume` on the app-server with the thread ID.",
      wake: "The next message starts a new `codex app-server` that resumes the thread.",
      ...fileResumeEvidence(probe),
      readTurn: readCodexTurn,
      refusesSecondWriter: {
        via: "Codex's rollout writer lock: `thread/resume` answers “thread already has an active writer” while another Codex process, an app-server or a terminal's, writes the thread.",
        verified: "`scripts/prove-codex-account-switch.ts` on 0.173.0, 2026-12-03: a second app-server's `thread/resume` was refused while the first held the thread, and went once it let go.",
      },
      elsewhere: {
        via: "`thread/resume` names the new folder as its `cwd`; Codex keeps rollouts by thread, and tells the model the new folder.",
        verified: "scripts/test-codex-resume-elsewhere-live.mjs against codex-cli 0.159.3 with a stand-in model.",
        fromWindows: "scripts/prove-windows-records.ts against codex-cli 0.180.0 with the scripted model: its store respelled as Windows writes it, it loaded in a new folder with its turns, told the model that folder and ran its command there.",
      },
    },
    fork: { kind: "native", point: "run", via: "`thread/fork` at a turn." },
    questions: {
      kind: "session",
      via: "`request_user_input` requests, answered on their own channel; the thread's history retires answered ones.",
      encodeAnswer: codexQuestionAnswer,
      history: (binding) => questions.read(binding),
    },
    nativeAgents: { kind: "observed", via: "`spawn_agent` calls and the agent threads they start." },
    nativeRouting: { kind: "at-launch", via: "`agents.enabled = false` in the config `thread/start`, `thread/resume` and `thread/fork` carry, which removes `spawn_agent` and the other multi-agent tools whatever the model declares. Codex runs no PreToolUse hook for `spawn_agent` (2026-12-03, a run of `test:native-routing-live` on 0.170.0 with the tool kept and named in the hook's matcher: the child ran all the same), so no refusal can name `agents_start`; the instructions do.", verified: { version: "0.170.0", how: "test:native-routing-live (2026-12-03), against the scripted model in a scratch home: on an ordinary Thread, that Thread resumed in a new app-server, and an Apex, no `spawn_agent` was offered and no subagent observed; with no Mako tools the child ran and was observed. harness:native-tools records every model with them removed (0.173.0)" } },
    windowsShell: "powershell",
    layer: codexLayer.capabilities,
    modelRoutes: { kind: "planned", wires: ["openai-chat", "openai-responses"], via: "A provider in `config.model_providers` (its `base_url`, `wire_api` and `env_key`) and `modelProvider` on `thread/start`; no adapter uses it yet." },
    accountContinuation: {
      kind: "resumes",
      via: "Every account's `CODEX_HOME` shares the sessions, `state_5.sqlite` and the index with `~/.codex`, so the other account's app-server resumes the same thread once the first lets go of it (`thread/unsubscribe`, then `thread/closed`). Its next request sends back the first account's sealed reasoning (`encrypted_content`); if OpenAI's service refuses it from another account, the message goes on once by itself in a new thread on that account with the conversation handed over (`continueWithHistory`).",
      verified: "`scripts/prove-codex-account-switch.ts` on 0.173.0 against the scripted model, 2026-12-03: the other account's app-server resumed the thread once the first let go of it (`thread/unsubscribe`, `thread/closed`; refused while it held it: “already has an active writer”), and its turn ran on its own token, carrying the whole conversation with the first account's sealed reasoning.",
    },
    attachments: {
      images: { kind: "inline", via: "A `localImage` input item naming the staged file, which Codex reads and sends to the model (`codexInput`)." },
      files: { kind: "text", via: "The staged file's name, type and path, appended to the prompt's words." },
    },
    contextBreakdown: { kind: "unavailable", reason: "The app-server reports token totals and the context window, not what fills it." },
    modelTrace: { kind: "recorded", via: CODEX_MODEL_TRACE_VIA, unknowable: CODEX_MODEL_TRACE_UNKNOWABLE, read: async (path) => (await import("./model-trace.js")).readCodexModelTrace(path) },
    modeSwitching: { kind: "native", via: "Each mode is an approval policy and sandbox, sent with each turn." },
    backgroundStop: { kind: "ends-on-stop", how: "Stop terminates exact native terminal IDs before interruption and checks again after settlement, including child threads. Stopped turn IDs retain a bounded guard for commands reported after interruption; failed native termination disconnects instead of claiming cleanup. Checked on Codex 0.159.3: foreground child exit and same-session follow-up. Closing ends terminals and subagents before the app-server exits." },
    startPrefetch: {
      via: "The app-server, launched as a start launches it, through `initialize` and an ephemeral `thread/start`, with its native build read alongside.",
      files: (env) => codexStartFiles(env, executables),
      run: async (env, cwd, owner, stop) => prefetchProcess(await (await import("../codex-app.js")).codexStartPrefetch(env, cwd, executables), cwd, owner, stop),
    },
    turnRecovery: {
      kind: "continues",
      accepted: "The turn/start response, which names the turn Codex began, before any of the turn runs.",
      exit: "The app-server's exit, or a stdin or spawn error, settles the session failed and disconnected in one update; the rollout path was reported when the thread started.",
      tests: ["scripts/test-turn-recovery-live.mjs"],
    },
    steering: {
      kind: "supported",
      lands: "step",
      // Measured again 2026-11-03: heard 0.0 s after the steer, the command cut short.
      // Seen with Codex 0.164.0 on gpt-6.1-sol (`scripts/probe-steer-semantics.ts`): steered 4 s into a 15 s command,
      // the code-mode cell yielded at once ("Script running with cell ID 1") and the model heard the message then.
      hears: "at once: a command it's running yields to the model and carries on in the background",
      via: "`turn/steer` adds the message to the running turn, read at its next step.",
      steer: async (...args) => (await engine()).steer(...args),
    },
    // Re-probed 2026-09-14 (app-server 0.147.0): after thread/compact/start a
    // resumed thread keeps the original turns' items and gains a
    // contextCompaction record — the earlier drop is fixed.
    compaction: {
      kind: "supported",
      start: async (id, actionId) =>
        (await engine()).compact(id, actionId),
    },
    goals: {
      kind: "native",
      via: "`thread/goal/set` and `thread/goal/clear`; `thread/goal/updated` and `cleared` report it, and Codex starts each turn toward an active goal itself.",
      budget: "harness",
      send: (command) => ({ via: "call", run: async (id) => (await engine()).goal(id, command) }),
    },
    promptSuggestions: {
      kind: "asked",
      via: "`thread/sample` on the app-server (0.173.0), a tool-free completion at low effort over the thread's context, for the turn that completed. A build without it suggests nothing.",
      ask: async (id, run, signal) => (await engine()).sample(id, run, signal),
    },
    sessionTitle: {
      kind: "native",
      via: "`thread/name/set` on the app-server, the name `codex resume` and Codex's app list the thread by.",
      set: async (id, title) => (await engine()).nameThread(id, title),
    },
    sideQuestions: {
      kind: "native",
      via: "Its `/side`, as its TUI runs it: an ephemeral `thread/fork` told the history is reference only, here with a read-only sandbox and no approvals. Each question is a turn on the fork, and closing unsubscribes it.",
      ask: async (id, question) => (await engine()).sideQuestion(id, question),
      close: async (id, side) => (await engine()).closeSide(id, side),
    },
    review: {
      kind: "native",
      via: "`review/start`, inline on the thread, as its `/review` runs it: uncommitted changes, a base branch or a commit. The turn's `exitedReviewMode` item carries the findings.",
      start: { via: "call", run: async (...args) => (await engine()).review(...args) },
    },
    available: () => codexExecutableCandidates().length > 0,
    start: async (...args) =>
      (await engine()).start(...args),
    prompt: async (...args) =>
      (await engine()).prompt(...args),
    permission: async (id, requestId, response, dispatch) => {
      const codex = await engine()
      dispatch.assertCurrent()
      dispatch.report(codex.permission(id, requestId, response))
    },
    cancel: async (id) => (await engine()).cancel(id),
    stopNativeAgent: async (id, nativeId) => (await engine()).stopBackground(id, nativeId),
    close: async (id) => (await engine()).close(id),
    modes: codexAccessModes(),
    defaultMode: CODEX_DEFAULT_MODE,
    setMode: async (...args) => {
      ;(await engine()).setMode(...args)
    },
    stop: () => {
      void loading?.then((codex) => codex.stop())
    },
  }
}
