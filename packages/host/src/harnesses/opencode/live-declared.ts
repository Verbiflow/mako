import type { WriteHolds } from "../write-holds.js"
import { OPENCODE_MODEL_TRACE_UNKNOWABLE, OPENCODE_MODEL_TRACE_VIA } from "./model-trace-words.js"
import { realpath } from "node:fs/promises"
import { openCodeModelRoutes } from "./connections.js"
import type { NativeStores } from "@mako/sessions/read-only-sqlite"
import { openCodeReviewCommand } from "./review.js"
import { OPENCODE_PLAN_AGENT } from "@mako/sessions"
import { NO_NATIVE_EXCLUSION } from "../../contracts/execution-context.js"
import { openCodeRecordLocator } from "./resume-store.js"
import { discoverOpenCodeCatalog } from "./profile.js"
import { openCodeBinaryTarget } from "./updates.js"
import { openCodeProcessProbeFor } from "./process-probe.js"
import type { OpenCodeServers } from "./servers.js"
import type { OpenCodePool } from "./pool.js"
import { resolveOpenCodeInstallation, openCodeExecutable, locateOpenCodeSession, OpenCodeVersions } from "./installation.js"
import { configureOpenCodePermissions } from "./permissions.js"
import { OPENCODE_ROUTING_VERIFIED, OPENCODE_SPAWNS } from "./routing.js"
import { opencodeLayer } from "./layer.js"
import { OPENCODE_DEFAULT_MODE, openCodeLaunchAccess, openCodeModes } from "./access.js"
import { openCodeCheckpoint, openCodeForkDeclined, inspectOpenCodeSession, openCodeTurnReader } from "./resume.js"
import { loadedAtFirstUse, SessionCode, type DeclaredLiveDriver } from "../session-code.js"
import type { ToolDelivery } from "../tool-delivery.js"
import type { ProviderLiveDriver } from "../live-driver.js"

export const OPENCODE_NATIVE_IDENTITY = {
  kind: "unavailable",
  reason: "The native API reports provider configuration, not the effective identity for each selected model backend.",
} as const

/** Long enough for a cold server on a slow copy to read its catalog; a start that comes meanwhile isn't held by it. */
const PREFETCH_CATALOG_MS = 20_000

/** A start's environment before its conversation's own: Mako's agent variables out, the launch tier's preset in. */
function prefetchEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...base }
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_ENTRYPOINT
  configureOpenCodePermissions(env, openCodeLaunchAccess(undefined, undefined))
  return env
}

export interface OpenCodeDriverDependencies {
  toolDelivery?: ReadonlyMap<string, ToolDelivery>
  approvalRoot(): Promise<string>
  /** How this host opens OpenCode's stores. */
  stores: NativeStores
  /** The servers this host runs, which its sessions start on and the activity probe asks. */
  servers: OpenCodeServers
  /** Shared servers, one per folder's conversation on each (`OpenCodePool`); without it each conversation runs its own. */
  pool?: OpenCodePool
  /** Transport fault injection at the SDK boundary. */
  fetch?: typeof globalThis.fetch
  /** Where streams go (`HarnessContext.streams`); without it none are written. */
  streams?: string
  /** The host's OpenCode versions, shared with its other OpenCode runs; without it the driver keeps its own. */
  versions?: OpenCodeVersions
  /** Where Mako's plugin's calls that may write wait for their turn's checkpoint (`HarnessContext.writeHolds`). */
  writeHolds?: WriteHolds
  /** Where a prompt's attachments are staged (`stagedAttachmentsFolder`), which its agents read unasked. */
  attachments?: string
}

// Measured 2026-11-03 (`scripts/probe-steer-semantics.ts`): steered 4 s into a 15 s command, the model heard it
// 11.1 s later, once the command returned; a Stop ended the turn in 0.1 s. The command runs to its end.
export const OPENCODE_STEERING = { kind: "supported", lands: "step", hears: "at its next step, once the command it's running returns", via: "A prompt sent while the session is busy is read at its next step." } as const
export const OPENCODE_SIDE_QUESTIONS = { kind: "native", via: "`session.generate`, which answers from the session's context without adding to its history, with the side conversation's earlier exchanges ahead of each follow-up." } as const

/**
 * Every declaration of OpenCode's driver but those its session code answers itself (`live-driver.ts`, loaded by the
 * first session): the host reads these at every start, and the session code declares the same by spreading them.
 */
export function openCodeLiveDeclared(dependencies: OpenCodeDriverDependencies & { versions: OpenCodeVersions }): Omit<DeclaredLiveDriver, "stopNativeAgent" | "compaction" | "sideQuestions" | "steering" | "approvalAnswerDigest"> {
  const { stores, versions } = dependencies
  const probe = openCodeProcessProbeFor(dependencies.servers)
  return {
    provider: "opencode",
    launchEnvironment: { kind: "prepared", via: "Native API launch consumes AdmittedStartOptions.accountLaunch." },
    makoInstructions: { via: "An instructions file named in `OPENCODE_CONFIG_CONTENT`, which OpenCode appends. Never an agent's `prompt`, which replaces the provider's own." },
    ...dependencies.writeHolds && { firstWrite: { via: "Mako's plugin's `execute.before`, which OpenCode awaits before every tool (code mode's nested calls included) and which posts to the conversation server, answered once the turn's checkpoint holds the workspace; only on a launch serving Mako's tools, with none of the person's own OpenCode plugins or hooks." } },
    nativeIdentity: OPENCODE_NATIVE_IDENTITY,
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: { kind: "accepted-message-id", evidence: "OpenCode v2 session.prompt returns the accepted inbox ID; the native user message stores that same ID. Commands without that receipt remain uncorrelated." },
    planning: { via: "mode", mode: OPENCODE_PLAN_AGENT, proposal: "The Plan agent's reply to a step that ends its turn, built by a message to Build",
      feedback: { kind: "next-message", reason: "the plan is the Plan agent's reply, and nothing waits on an answer." } },
    approvalEvidence: {
      kind: "native-decisions",
      recovery: "retained-observer",
      nativeRequests: ["tool-permission", "structured-question"],
      coverage: "OpenCode v2 native API permission and form requests with exact session-scoped identities, answered through the same API. Decisions are retained per connection; requests pending when the server exits end with it.",
    },
    nativeAgents: { kind: "observed", via: "`subagent` task calls and the child sessions they start." },
    nativeRouting: { kind: "per-call", via: "Mako's plugin throws on `subagent` (`task` before 2.2) before it runs, with words naming `agents_start` that the model reads as the call's error. On a launch with Mako's plugin (one routing calls).", verified: OPENCODE_ROUTING_VERIFIED, spawns: OPENCODE_SPAWNS },
    layer: opencodeLayer.capabilities,
    modelRoutes: openCodeModelRoutes,
    accountContinuation: { kind: "unsupported", reason: "OpenCode keeps one login per model provider inside the database that holds its sessions, and Mako reads them without ever choosing one (a second login of a provider would split that database), so there is no other account of it to go on under." },
    questions: { kind: "request", via: "The `question` tool's form, answered with `form.reply`." },
    attachments: {
      images: { kind: "inline", via: "A file part whose URL is the image as a `data:` URL (`openCodePrompt`)." },
      files: { kind: "link", via: "A file part whose URL is the staged file's `file:` URL, which OpenCode reads into the prompt: a text file's words under its name, a PDF as a document beside its path. Any other file, and one too long for a prompt, is named with its type and path in the prompt's words (`openCodePrompt`). Its folder is an allowed `external_directory`, so a read of it asks nothing." },
    },
    contextBreakdown: { kind: "unavailable", reason: "OpenCode reports token totals per message, not what fills the context." },
    modelTrace: { kind: "recorded", via: OPENCODE_MODEL_TRACE_VIA, unknowable: OPENCODE_MODEL_TRACE_UNKNOWABLE, read: async (path) => (await import("./model-trace.js")).readOpenCodeModelTrace(path) },
    modeSwitching: { kind: "native", via: "Each mode is an OpenCode agent, switched on the running session with `session.switchAgent`." },
    backgroundStop: { kind: "ends-on-stop", how: "Stop interrupts every subagent session still executing and then removes every running shell of the conversation's sessions, once the interrupted turn settles, and at once with no turn running; closing does both before the server exits. OpenCode 2.0.1 keeps a background shell and a background subagent through an interrupt, and a shell past its server's exit." },
    startPrefetch: {
      via: "The native server through what a start waits on: its folder's plugins active and its catalog read, with its binary read alongside. On a copy, a server after it was up with its plugins active in 0.85–1.0 s, against 1.25–1.3 s after its binary read alone and 2.0–2.3 s cold; the run ahead itself takes 2.2–2.8 s, so a start that comes sooner stops it (2026-10-20).",
      files: async (env) => {
        const installation = await resolveOpenCodeInstallation(prefetchEnvironment(env), versions).catch(() => undefined)
        if (!installation) return []
        // `opencode2` may be the 47-byte shim that runs its sibling `opencode`: read the binary it runs.
        const binary = openCodeBinaryTarget(installation.command)
        return [await realpath(binary).catch(() => binary)]
      },
      run: async (base, cwd, _owner, stop) => {
        const env = prefetchEnvironment(base)
        const installation = await resolveOpenCodeInstallation(env, versions).catch(() => undefined)
        if (!installation) return false
        return discoverOpenCodeCatalog(installation.command, env, cwd, dependencies.servers, AbortSignal.any([stop, AbortSignal.timeout(PREFETCH_CATALOG_MS)])).then(() => true, () => false)
      },
    },
    turnRecovery: {
      kind: "continues",
      accepted: "The server's acceptance of the prompt into the session's inbox, or its echo on the event stream.",
      exit: "The server's exit settles the session failed and disconnected in one update.",
      tests: ["scripts/test-opencode-live.ts"],
    },
    goals: { kind: "mako", reason: "OpenCode has no goal; each prompt runs one turn." },
    review: {
      kind: "native",
      via: "Its built-in `/review` command, through `session.command`: the uncommitted changes with no argument, else a commit hash or a base branch. It runs as a subtask, and its reply is prose.",
      start: { via: "message", text: openCodeReviewCommand },
    },
    promptSuggestions: { kind: "unavailable", reason: "Its server (2.4.4) sends no next prompt. The `promptSuggestions` its build holds is the Claude Agent SDK it bundles." },
    sessionTitle: { kind: "not-built", reason: "Its server takes a session's title (`session.update`), and titles its sessions itself; Mako doesn't send it the Thread's yet." },
    fork: { kind: "native", point: "run", via: "`session.fork` at a message.", declines: (source) => openCodeForkDeclined(stores, source) },
    resume: {
      kind: "native",
      via: "The session ID on a new `opencode serve`, which reads the session from its own store.",
      wake: "The next message starts a new `opencode serve` that reopens the session.",
      checkpoint: (path) => openCodeCheckpoint(stores, path),
      inspect: (binding) => inspectOpenCodeSession(stores, binding, probe),
      readTurn: openCodeTurnReader(stores),
      locate: async (binding, _cwd, env) => binding.nativeId ? locateOpenCodeSession(stores, binding.nativeId, env) : undefined,
      elsewhere: {
        via: "OpenCode's `session.move` to the new folder as the session resumes there; it keeps the folder on the session and runs its tools in it.",
        verified: "scripts/test-opencode-relocate-live.ts against opencode v2.0.1 with its free hosted model: remembered its turns and ran `pwd` in the new folder, and in the old one without the move.",
        fromWindows: "scripts/prove-windows-records.ts against OpenCode 2.6.7 with the scripted model: its store respelled as Windows writes it, it loaded in a new folder with its turns, told the model that folder and ran its command there.",
      },
    },
    nativeSource: (path, nativeId) => {
      const source = openCodeRecordLocator(path)
      return source && source.nativeId === nativeId
        ? { path: source.database, record: `${source.v2 ? "v2" : "unmarked"}:${source.nativeId}` }
        : undefined
    },
    modes: openCodeModes,
    defaultMode: OPENCODE_DEFAULT_MODE,
    available: () => openCodeExecutable() !== null,
  }
}

/**
 * OpenCode's live driver as the host installs it: its declarations now, and the code that runs its sessions (its
 * server's client, the decoder, its interactions) loaded by the first session.
 */
export function createOpenCodeLiveDriver(dependencies: OpenCodeDriverDependencies): ProviderLiveDriver {
  const shared = { ...dependencies, versions: dependencies.versions ?? new OpenCodeVersions() }
  const code = new SessionCode(async () => (await import("./live-driver.js")).createOpenCodeDriver(shared))
  return loadedAtFirstUse(code, {
    ...openCodeLiveDeclared(shared),
    stopNativeAgent: code.call("stopNativeAgent", (loaded) => loaded.stopNativeAgent),
    // An approval is answered only in a session, which loaded the code.
    approvalAnswerDigest: (request, response) => code.loaded?.approvalAnswerDigest?.(request, response),
    compaction: { kind: "supported", start: code.call("compact", (loaded) => loaded.compaction.kind === "supported" ? loaded.compaction.start : undefined) },
    steering: { ...OPENCODE_STEERING, steer: code.call("steer", (loaded) => loaded.steering.kind === "supported" ? loaded.steering.steer : undefined) },
    sideQuestions: {
      ...OPENCODE_SIDE_QUESTIONS,
      ask: code.call("ask a side question", (loaded) => loaded.sideQuestions.kind === "native" ? loaded.sideQuestions.ask : undefined),
      close: code.call("close a side question", (loaded) => loaded.sideQuestions.kind === "native" ? loaded.sideQuestions.close : undefined),
    },
  })
}
