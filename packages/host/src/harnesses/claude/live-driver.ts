import { realpath } from "node:fs/promises"
import { z } from "zod"
import { prefetchProcess } from "../start-prefetch.js"
import { claudeRuntime } from "./runtime.js"
import type { ClaudeSdkDependencies } from "./sdk-driver.js"
import { CLAUDE_CONTEXT_BREAKDOWN, CLAUDE_SIDE_QUESTIONS, CLAUDE_STEERING, claudeLiveDeclared } from "./live-declared.js"
import { loadedAtFirstUse, SessionCode } from "../session-code.js"
import { claudeExecutablePath } from "./sdk-process.js"
import type { ProviderLiveDriver } from "../live-driver.js"
import { ClaudeSettingsReader } from "./approval-settings.js"
import { approvalRoot, type HarnessContext } from "../host.js"
import { heavy } from "../../base/heavy-packages.js"
import { stagedAttachmentsFolder } from "../../base/host-environment.js"
import { KeptOutputs, keptOutputsIn } from "@mako/sessions"
import type { AccountRoot } from "../accounts-common.js"
import { claudeConfigDir } from "./accounts.js"

/** The SDK's stream-JSON mode, which its sessions run in, and its first control request. */
const CLAUDE_SDK_ARGS = ["--output-format", "stream-json", "--verbose", "--input-format", "stream-json"]
const CLAUDE_INITIALIZE = JSON.stringify({ type: "control_request", request_id: "prefetch", request: { subtype: "initialize" } })
const ControlResponse = z.lazy(() => z.object({ type: z.literal("control_response") }).loose())

export function createClaudeLiveDriver(context: Pick<HarnessContext, "dataRoot" | "userRoot" | "stores" | "streams" | "writeHolds" | "builds">, accounts: AccountRoot): ProviderLiveDriver {
  const settings = new ClaudeSettingsReader()
  const dependencies: ClaudeSdkDependencies = {
    available: () => claudeRuntime() !== null,
    configure: async (cwd, options, trace) =>
      (await import("./sdk-options.js")).claudeSdkOptions(cwd, options, trace, stagedAttachmentsFolder(context.userRoot)),
    loadSdk: async () => void await heavy.claudeAgentSdk.load("claude session"),
    query: async (input) => (await heavy.claudeAgentSdk.load("claude session")).query(input),
    prepareApprovals: async (input) =>
      (await import("./permission-observer.js")).prepareClaudePermissionObserver({ ...input, root: approvalRoot(context), settings }),
    configDir: (account) => claudeConfigDir(accounts, account),
    streams: context.streams,
    // Per user beside the session archive, as the history reader keeps them.
    outputs: new KeptOutputs(keptOutputsIn(context.userRoot), context.stores),
    ...context.writeHolds && { writeHolds: context.writeHolds, personCodeRuns: (config) => settings.personCodeRuns(config) },
    ...context.builds && { builds: context.builds },
  }
  // The driver that runs sessions, the Agent SDK's stream and its parsers, loaded by the first session.
  const code = new SessionCode(async () => (await import("./sdk-driver.js")).createClaudeSdkDriver(dependencies))
  const driver = loadedAtFirstUse(code, {
    ...claudeLiveDeclared(dependencies),
    available: () => dependencies.available(),
    stopNativeAgent: code.call("stopNativeAgent", (loaded) => loaded.stopNativeAgent),
    skillsChanged: code.call("skillsChanged", (loaded) => loaded.skillsChanged),
    steering: { ...CLAUDE_STEERING, steer: code.call("steer", (loaded) => loaded.steering.kind === "supported" ? loaded.steering.steer : undefined) },
    compaction: { kind: "supported", start: code.call("compact", (loaded) => loaded.compaction.kind === "supported" ? loaded.compaction.start : undefined) },
    contextBreakdown: { ...CLAUDE_CONTEXT_BREAKDOWN, read: code.call("read its context", (loaded) => loaded.contextBreakdown.kind === "itemized" ? loaded.contextBreakdown.read : undefined) },
    sideQuestions: {
      ...CLAUDE_SIDE_QUESTIONS,
      ask: code.call("ask a side question", (loaded) => loaded.sideQuestions.kind === "native" ? loaded.sideQuestions.ask : undefined),
      close: code.call("close a side question", (loaded) => loaded.sideQuestions.kind === "native" ? loaded.sideQuestions.close : undefined),
    },
    hostWarmup: {
      via: "What a host's first Claude launch loads into the host: the settings reader's worker (which loads the Agent SDK to resolve Claude Code's settings), the Agent SDK's package, and the module that builds a session's options. A first launch took about 300 ms a later one doesn't, most of it these (2026-11-18).",
      pieces: [
        { name: "the settings reader's worker", load: async () => void await settings.warm() },
        { name: "the Agent SDK", load: async () => void await heavy.claudeAgentSdk.load("a first launch, ahead") },
        { name: "session options", load: async () => void await import("./sdk-options.js") },
      ],
    },
    startPrefetch: {
      via: "The Claude Code build a session runs, in the SDK's stream-JSON mode, through `initialize`, with its binary read alongside: its first `initialize` on a copy took 3.5 s alone, 0.9 s so (2026-10-20); and the settings reader each start checks before it spawns, its SDK loaded.",
      files: async (env) => {
        const runtime = claudeRuntime(env)
        return runtime ? [await realpath(claudeExecutablePath(runtime.executable)).catch(() => runtime.executable)] : []
      },
      run: async (env, cwd, owner, stop) => {
        const runtime = claudeRuntime(env)
        const exchange = [{ send: CLAUDE_INITIALIZE, answer: ControlResponse }]
        // Beside it, the settings reader every start checks before it spawns loads the SDK, kept for the start.
        // And what the start loads into the host before it spawns: the Agent SDK and its options (0.1 s before the
        // spawn, the event loop held 0.28 s, on a copy).
        const [answered] = await Promise.all([
          prefetchProcess(runtime ? { command: claudeExecutablePath(runtime.executable), args: CLAUDE_SDK_ARGS, env, exchange } : undefined, cwd, owner, stop),
          settings.warm(),
          heavy.claudeAgentSdk.load("read a start ahead").catch(() => undefined),
          import("./sdk-options.js").catch(() => undefined),
        ])
        return answered
      },
    },
  })
  return {
    ...driver,
    // The settings worker outlives every session it checked for; its port would keep the host's event loop alive.
    stop: () => {
      driver.stop?.()
      settings.close()
    },
  }
}
