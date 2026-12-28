import { NO_NATIVE_PROMPT_IDENTITY } from "../../../contracts/native-prompt-identity.js"
import { NO_NATIVE_EXCLUSION } from "../../../contracts/execution-context.js"
import { homedir } from "node:os"
import type { ProviderBinding } from "../../../contracts/conversation-control.js"
import { inspectNativeSession as inspectNativeSource, type NativeResumeEvidence } from "../../native-continuation.js"
import { cursorProcessProbe } from "../process-probe.js"
import { cursorLegacyCheckpoint, cursorSdkCheckpoint } from "../resume.js"
import { CURSOR_PLAN_OPTION, cursorStoreOrigin } from "@mako/sessions"
import { CURSOR_SDK_DEFAULT_MODE, CURSOR_SDK_MODES } from "./modes.js"
import { cursorTurnReader } from "../turn-outcome.js"
import { cursorForkDeclined } from "./fork.js"
import { cursorLayer } from "../layer.js"
import { loadedAtFirstUse, SessionCode, type DeclaredLiveDriver } from "../../session-code.js"
import type { CursorSdkDriverDependencies } from "./driver.js"
import type { ProviderLiveDriver } from "../../live-driver.js"

export const CURSOR_NATIVE_IDENTITY = { kind: "reported", via: "SDK child me" } as const

export const CURSOR_SIDE_QUESTIONS = { kind: "fork", via: "SDK 1.2.0 has no side question, so Mako copies the agent's store to a new agent, resumes it with read-only tools and asks it there; closing the side conversation deletes the copy." } as const
export const CURSOR_CONTEXT_BREAKDOWN = { kind: "itemized", via: "Each checkpoint's `token_details.breakdown`: Cursor's own estimate by category (system prompt, tools, rules, skills, MCP, subagents, conversation), summing to its reading." } as const
export const CURSOR_PREFETCH_VIA = "The SDK's child, spawned as a session spawns it, until it answers `hello` with the SDK loaded, with the SDK's packages read alongside, and kept; once signed in, the account's models (1.3–1.5 s of a start, 2026-10-20), asked on that child and kept an hour for the start."
// Verified 2026-10-31 (SDK 1.2.0): a steer sent 20 s into a foreground
// `sleep 150` cut it short within 0.5 s and the model answered it; one
// sent while a `task` subagent worked was held until the subagent
// returned 136 s later, then delivered. The SDK answers a steer it holds
// when its run ends (`revert_to_followup`), and its words go as the next
// message: the queued one it came from is put back, else the client sends it. On 2026-11-03 a cloud Thread's steer
// was held 88 s, to its turn's end. Its receipt waits for that answer: Mako never sends the words a second way while
// Cursor still holds them.
export const CURSOR_STEERING = { kind: "supported", lands: "interrupt", answersOnEnd: true, hears: "at once, cutting a running command short; a running subagent finishes first", via: "A message sent while a run works cuts a running command short and the model continues with it; a running subagent finishes first. One the run ends before taking goes as the next message." } as const

/**
 * Every declaration of Cursor's driver but those its session code answers itself (`driver.ts`, loaded by the first
 * session): the host reads these at every start, and the session code declares the same by spreading them.
 */
export function cursorLiveDeclared(dependencies: Pick<CursorSdkDriverDependencies, "stores" | "stateRoot" | "home">): Omit<DeclaredLiveDriver, "sideQuestions" | "contextBreakdown" | "startPrefetch" | "steering"> {
  const checkpoint = async (path: string, previous?: string): Promise<string | undefined> => {
    const origin = cursorStoreOrigin(path, { stateRoot: dependencies.stateRoot(), home: dependencies.home })
    if (!origin) return undefined
    if (origin.origin === "sdk") return cursorSdkCheckpoint(dependencies.stores, dependencies.stateRoot(), origin.directoryName, previous)
    return cursorLegacyCheckpoint(dependencies.stores, path, origin.sessionId)
  }

  /**
   * SDK-store resume requires source-scoped process evidence in addition to
   * the cooperating-host ledger. A `cursor-agent` store is only read here, so a CLI that
   * still has it open loses nothing when the SDK continues from a copy.
   */
  const inspectNativeSession = async (binding: ProviderBinding): Promise<NativeResumeEvidence> => {
    if (!binding.nativeId || !binding.path)
      return { kind: "unavailable", reason: "The saved binding does not name a Cursor session store." }
    const origin = cursorStoreOrigin(binding.path, { stateRoot: dependencies.stateRoot(), home: dependencies.home })
    if (!origin)
      return { kind: "unavailable", reason: "The saved binding does not point at a Cursor session store." }
    const sourcePath = binding.path
    if (origin.origin === "sdk") return inspectNativeSource(binding, cursorProcessProbe, async () => {
      const current = await checkpoint(sourcePath, binding.checkpoint)
      return current === undefined
        ? { kind: "unavailable", reason: "The Cursor session store is missing or unreadable." }
        : { kind: "available", checkpoint: current }
    })
    const current = await checkpoint(binding.path)
    if (current === undefined)
      return { kind: "unavailable", reason: "The Cursor session store is missing or unreadable." }
    return { kind: "available", checkpoint: current, strategy: "copy" }
  }

  return {
    provider: "cursor",
    launchEnvironment: { kind: "prepared", via: "SDK auth resolves its credential over the admitted account environment." },
    compaction: { kind: "automatic", reason: "Cursor summarizes the conversation on its server when the context fills, and the summary shows in the thread. SDK 1.2.0 can ask for one (`Agent.summarize()`), which Mako doesn't send yet." },
    goals: { kind: "mako", reason: "SDK 1.2.0 has no goal to set or read; Cursor's own goal tools stay inside its agent." },
    review: { kind: "mako", reason: "Cursor's SDK has no review; Bugbot reviews pull requests on Cursor's servers." },
    promptSuggestions: { kind: "unavailable", reason: "SDK 1.2.0 has no next-prompt suggestion." },
    sessionTitle: { kind: "unavailable", reason: "SDK 1.2.0 has no call that names an agent." },
    approvalEvidence: { kind: "no-interactive-requests", reason: "Local SDK runs expose no interactive approval request or answer method. Native tool availability and workspace hooks enforce access." },
    planning: { via: "setting", option: CURSOR_PLAN_OPTION.id, proposal: "createPlan's `plan` argument, built by a message that asks for the implementation",
      feedback: { kind: "next-message", reason: "createPlan asks nothing, so the turn ends with the plan." } },
    nativeAgents: { kind: "observed", via: "`task` tool calls and the subagent runs they start." },
    nativeRouting: { kind: "at-launch", via: "`disallowedTools: [\"task\"]` on the SDK's `Agent.create` and every `Agent.resume`, which removes the task tool. Cursor's SDK answers no call before it runs but the shell's, so a refusal can't name `agents_start`; the instructions do.", verified: { version: "1.2.0", how: "test:native-routing-cursor (2026-11-01), real turns asking for a subagent: a Thread switched off called no task tool and said it had none, as did that Thread resumed; one left on ran its task and its subagent was observed" } },
    layer: cursorLayer.capabilities,
    modelRoutes: { kind: "absent", reason: "Cursor's SDK runs its models through Cursor's own service and takes no endpoint of the person's." },
    modelTrace: {
      kind: "unavailable",
      reason: "Cursor's service builds each request from what the SDK sends it; the SDK's store keeps the conversation's turns as content-addressed blobs, never the request.",
      unknowable: [
        "The system prompt, the rules Cursor applied and where Mako's note sits among them.",
        "The tools and parameters of each request.",
        "A compaction's summary and how much it kept word for word.",
        "Each response's model id and stop reason.",
      ],
    },
    accountContinuation: { kind: "resumes", via: "Every account is a key over the one SDK store (`~/.mako/cursor-sdk`), so `Agent.resume` under another account's key opens the same agent: the SDK keeps no account on it, and each run sends the conversation from the client (`conversation_state` blob ids, each blob read from the local store over the run's stream, sealed with the agent's own key).", verified: "Read from @cursor/sdk 1.4.1's code, 2026-12-03 (`scripts/prove-cursor-account-switch.ts`), since Cursor's model runs only on its service: no account in the agent store, the key and team passed per call, and the service reading each blob from the client. Not run against the service with two accounts; a refusal hands off with history." },
    questions: { kind: "unavailable", reason: "Cursor doesn't offer its model `askQuestion` in a local SDK run, in agent or Plan mode, even when the run asks for the tool by name. A question that did come would be declined by the SDK itself." },
    attachments: {
      images: { kind: "inline", via: "The SDK's `images`, each image's bytes and type (`promptImages`)." },
      files: { kind: "text", via: "The staged file's name, type and path, appended to the prompt's words (`promptText`)." },
    },
    modeSwitching: { kind: "single", reason: "The SDK runs one mode, agent; Plan is a setting chosen with each message." },
    // Verified 2026-10-16 (SDK 1.0.31, `scripts/test-cursor-fork.ts`): each
    // run records the root it checkpointed last, the next run starts from
    // it, and a new agent indexed at a first run's root, its store a clone of
    // the source's, was resumed by the SDK and recalled the first turn's
    // codeword and not the second's.
    fork: {
      kind: "native",
      point: "run",
      via: "A new SDK agent whose store is a clone of the source's blobs and whose index row starts at the root the run checkpointed last (`runs.latest_checkpoint_ref_json`), resumed with `Agent.resume`.",
      declines: (source) => Promise.resolve(cursorForkDeclined(dependencies.stores, dependencies.stateRoot(), source)),
    },
    // SDK 1.7.0 keeps a shell it moved to the background running past its
    // run, in the agent's own list, until the agent closes (a local run's
    // `agentClosed`); 1.0.31 to 1.6.0 disposed it as the run ended. Checked
    // live on 1.7.0, 2026-12-25 (`scripts/prove-cursor-background-stop.ts`):
    // a backgrounded `sleep` outlived its turn, and Stop, during a turn and
    // between turns, ended it. Unobserved because Mako's roster doesn't show
    // those shells yet, so between turns the desk offers no Stop for them.
    backgroundStop: { kind: "unobserved", reason: "Cursor's SDK keeps a shell it moved to the background running past its run, until the agent closes, and reports no list of them, so Mako shows none and offers no Stop for them between turns. Stop during a turn ends them: once a shell or subagent has run, the SDK child closes the agent and resumes it in the same process. Closing the child, which an idle one does after two minutes, ends them too." },
    idleWindow: {
      ms: 2 * 60_000,
      evidence: "Measured 2026-11-19 (scripts/bench-cursor-idle.ts, SDK 1.4.0 and 1.4.1 alike): Mako's child rests at 182-201 MB after twelve turns of local reads and shell output (113 MB of results), and a new child opens the same agent to ready in 0.25-0.36 s at 142-146 MB, which typing in the composer hides (prewarm); production's working Cursor Fins hold 211 MB (fin-cost.json p75). Ten minutes kept that memory eight minutes longer to save a third of a second.",
    },
    turnRecovery: {
      kind: "continues",
      accepted: "The run ID the SDK returns for the sent message.",
      exit: "The SDK child's exit, unless Mako closed it, settles the running turn and the session failed and disconnected in one update.",
      tests: ["scripts/test-turn-recovery-live.mjs"],
    },
    resume: {
      kind: "native",
      via: "`Agent.resume` over the SDK's local store; a `cursor-agent` store is imported into it first.",
      wake: "The next message starts a new SDK child that resumes the agent; a run its killed child left active is expired by the next one (`run-records.ts`).",
      checkpoint,
      inspect: inspectNativeSession,
      readTurn: cursorTurnReader(dependencies.stores, dependencies.stateRoot, dependencies.home ?? homedir()),
      elsewhere: {
        via: "The SDK child files the agent under the new folder in its store (`relocateCursorAgent`), which finds an agent only under its own folder, then `Agent.resume`.",
        verified: "scripts/test-cursor-relocate.ts against SDK 1.0.31: not found from another folder as saved, resumed there with its checkpoint once filed; with real turns, the moved agent remembered its turn and its shell ran in the new folder after running in the old one.",
        fromWindows: "scripts/test-cursor-relocate.ts: an agent its store keeps under a Windows folder, resumed under `/` with its checkpoint once filed there. No turn: its model has no stand-in.",
      },
    },
    nativeIdentity: CURSOR_NATIVE_IDENTITY,
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    modes: CURSOR_SDK_MODES,
    defaultMode: CURSOR_SDK_DEFAULT_MODE,
    available: () => true,
  }
}

/**
 * Cursor's live driver as the host installs it: its declarations now, and the code that runs its sessions (the SDK's
 * child and its client, the decoder, the run ahead that keeps a child for the next start) loaded by the first session
 * or the first run ahead.
 */
export function createCursorLiveDriver(dependencies: CursorSdkDriverDependencies): ProviderLiveDriver {
  const code = new SessionCode(async () => (await import("./driver.js")).createCursorSdkDriver(dependencies))
  return loadedAtFirstUse(code, {
    ...cursorLiveDeclared(dependencies),
    sideQuestions: {
      ...CURSOR_SIDE_QUESTIONS,
      ask: code.call("ask a side question", (loaded) => loaded.sideQuestions.kind === "fork" ? loaded.sideQuestions.ask : undefined),
      close: code.call("close a side question", (loaded) => loaded.sideQuestions.kind === "fork" ? loaded.sideQuestions.close : undefined),
    },
    contextBreakdown: { ...CURSOR_CONTEXT_BREAKDOWN, read: code.call("read its context", (loaded) => loaded.contextBreakdown.kind === "itemized" ? loaded.contextBreakdown.read : undefined) },
    steering: { ...CURSOR_STEERING, steer: code.call("steer", (loaded) => loaded.steering.kind === "supported" ? loaded.steering.steer : undefined) },
    startPrefetch: {
      via: CURSOR_PREFETCH_VIA,
      files: code.call("list its start's files", (loaded) => loaded.startPrefetch?.files),
      run: code.call("run ahead", (loaded) => loaded.startPrefetch?.run),
      signedIn: code.call("ask ahead", (loaded) => loaded.startPrefetch?.signedIn),
      release: () => code.loaded?.startPrefetch?.release?.(),
    },
  })
}
