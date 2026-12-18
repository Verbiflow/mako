import { acpDefaultMode, acpSessionModes } from "./acp-access.js"
import { acpClientCapabilities, type ProviderAcpSource } from "./acp-source.js"
import { heavy } from "../base/heavy-packages.js"
import { stagedAttachmentsFolder } from "../base/host-environment.js"
import { realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { answersId, prefetchProcess, type PrefetchLaunch } from "./start-prefetch.js"
import type { ProviderLiveDriver } from "./live-driver.js"
import { NO_NATIVE_EXCLUSION } from "../contracts/execution-context.js"
import type { AcpEngine } from "./acp.js"
import { approvalRoot, type HarnessContext, type ProviderHost } from "./host.js"


/**
 * What an ACP harness's model saw, where its source says nothing of its own: ACP carries the prompt, the replies and a
 * usage reading, never the request the agent built.
 */
const ACP_MODEL_TRACE = {
  kind: "unavailable",
  reason: "ACP carries the prompt Mako sent, the agent's replies and a usage reading; it never shows the request the agent built for its model.",
  unknowable: [
    "The system prompt the agent sent its model, and where Mako's instructions sit in it.",
    "The tools and parameters of each request.",
    "A compaction's summary and how much it kept word for word.",
    "Each response's model id and stop reason, beyond ACP's usage updates.",
  ],
} as const satisfies ProviderLiveDriver["modelTrace"]

export const ACP_NATIVE_IDENTITY = {
  kind: "unavailable",
  reason: "ACP initialize/authentication reports methods, not the effective account identity. A verified native extension is required.",
} as const

/**
 * Shared ACP transport; each provider contributes its own launch capability.
 * The engine loads with the first session, so a host that never opens one
 * never loads the protocol.
 */
export function createAcpLiveDriver(
  source: ProviderAcpSource,
  host: Pick<ProviderHost, "discovery" | "mcpSources"> & Partial<Pick<ProviderHost, "liveDrivers">>,
  context: Pick<HarnessContext, "dataRoot" | "userRoot" | "appRoot" | "streams" | "writeHolds" | "commandGroups" | "projectTrust">,
  serversVia: "session" | "launch" = "session"
): ProviderLiveDriver {
  let loading: Promise<AcpEngine> | undefined
  /** The conversations whose session took Mako's blocks into the agent's system prompt (`ProviderAcpSource.systemPrompt`). */
  const held = new Set<string>()
  /** The conversations whose folder was trusted after their session opened without its files (`AcpFolderTrust`). */
  const trustedLate = new Set<string>()
  /** When each conversation's process is to be let go between turns, where its launch said (`AcpLaunch.lifetime`). */
  const renewals = new Map<string, number>()
  const engine = () => (loading ??= import("./acp.js").then(({ createAcpEngine }) => createAcpEngine(source, {
    processes: host.discovery,
    toolDelivery: host.liveDrivers?.toolDelivery,
    serversVia,
    servesMcp: () => host.mcpSources.get(source.provider) !== undefined,
    appRoot: context.appRoot,
    approvalRoot: approvalRoot(context),
    dataRoot: context.dataRoot,
    attachments: stagedAttachmentsFolder(context.userRoot),
    streams: context.streams,
    ...context.writeHolds && { writeHolds: context.writeHolds },
    ...source.commandGroups && context.commandGroups && { commandGroups: context.commandGroups },
    ...source.systemPrompt && { instructionsHeld: (conversationId: string, holds: boolean) => void (holds ? held.add(conversationId) : held.delete(conversationId)) },
    ...source.folderTrust && { trustedLate: (conversationId: string) => void trustedLate.add(conversationId) },
    ...source.folderTrust && context.projectTrust && { projectTrust: context.projectTrust },
    renewBy: (conversationId: string, at: number | undefined) => void (at === undefined ? renewals.delete(conversationId) : renewals.set(conversationId, at)),
  })))
  // Observers are pure until a session feeds them, so one made here only reads what it can do.
  const stopsOneBackground = source.observeBackground?.().stopOne !== undefined
  if (source.backgroundStop.kind === "ends-on-stop" && !source.observeBackground)
    throw new Error(`${source.provider}: Stop can end background work only through the provider's background observer`)
  if (source.fork.kind === "native" && (source.fork.point !== "checkpoint" || source.resume.kind !== "native"))
    throw new Error(`${source.provider}: a native ACP fork starts at a turn's checkpoint and opens with session/load`)
  const resume = source.resume
  const fork = source.fork
  const folderTrust = source.folderTrust
  const modes = acpSessionModes(source.access, source.nativeModes ? { availableModes: [...source.nativeModes] } : null)
  /** The agent as a start spawns it, and the `initialize` it's sent first. */
  const acpPrefetchLaunch = async (base: NodeJS.ProcessEnv, cwd: string): Promise<PrefetchLaunch | undefined> => {
    const env = { ...base }
    const spec = await source.launch({ cwd, appPath: context.appRoot, execPath: process.execPath, env, warmup: true })
    if (!spec) return undefined
    delete env.CLAUDECODE
    delete env.CLAUDE_CODE_ENTRYPOINT
    spec.configureEnvironment(env)
    const command = await host.discovery.executables.find(spec.command, env)
    if (!command) return undefined
    const { PROTOCOL_VERSION } = await heavy.acpSdk.load("read a start ahead")
    const params = { protocolVersion: PROTOCOL_VERSION, clientCapabilities: acpClientCapabilities(source) }
    return { command, args: spec.args, env, exchange: [{ send: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params }), answer: answersId(0) }] }
  }
  return {
    provider: source.provider,
    ...context.writeHolds && source.callHooks?.writes && { firstWrite: { via: source.callHooks.writes.via } },
    ...context.writeHolds && !source.callHooks?.writes && source.hookWrites && { firstWrite: source.hookWrites },
    launchEnvironment: { kind: "prepared", via: "Shared ACP launch applies the admitted account environment before native process creation." },
    ...source.systemPrompt && { makoInstructions: { via: source.systemPrompt.via, holds: (conversationId: string) => held.has(conversationId) } },
    ...source.folderTrust && { projectFilesUnread: (conversationId: string) => trustedLate.has(conversationId) },
    ...folderTrust && { projectTrusted: (folder: string) => folderTrust.trusts(folder, process.env) },
    nativeIdentity: ACP_NATIVE_IDENTITY,
    nativeExclusion: NO_NATIVE_EXCLUSION,
    renewBy: (id) => renewals.get(id),
    nativePromptIdentity: source.nativePromptIdentity,
    approvalEvidence: source.approvalEvidence,
    planning: source.planning,
    backgroundStop: source.backgroundStop,
    approvalAnswerDigest: source.approvalAnswerDigest,
    nativeAgents: source.agents.kind === "observed" ? { kind: "observed", via: source.agents.via } : source.agents,
    nativeRouting: source.nativeRouting,
    layer: source.layer,
    modelRoutes: source.modelRoutes,
    accountContinuation: source.accountContinuation,
    attachments: source.attachments,
    questions: source.questions,
    fork: fork.kind === "native" ? { kind: fork.kind, point: fork.point, via: fork.via } : fork,
    contextBreakdown: { kind: "unavailable", reason: "ACP's `usage_update` carries the context used and its size, nothing itemized." },
    modelTrace: source.modelTrace ?? ACP_MODEL_TRACE,
    resume: resume.kind === "native"
      ? { ...resume, locate: async (binding, cwd, env) => binding.nativeId ? resume.locate({ nativeId: binding.nativeId, cwd, env }) : undefined }
      : resume,
    hostWarmup: {
      via: "The ACP client package, which a host's first ACP launch loads before it spawns (`sdk-load`): about 20 ms of a first Grok or Devin launch (2026-11-18).",
      pieces: [{ name: "the ACP client package", load: async () => void await heavy.acpSdk.load("a first launch, ahead") }],
    },
    startPrefetch: {
      via: "The ACP agent, launched as a start launches it, through `initialize`, with its binary read alongside.",
      files: async (env) => {
        const launch = await acpPrefetchLaunch(env, homedir())
        return launch ? [await realpath(launch.command).catch(() => launch.command)] : []
      },
      run: async (env, cwd, owner, stop) => prefetchProcess(await acpPrefetchLaunch(env, cwd), cwd, owner, stop),
    },
    turnRecovery: resume.kind === "native"
      ? {
          kind: "continues",
          accepted: "The agent's first output of the turn, or the session/prompt response when nothing streams first.",
          exit: "The connection's close aborts the turn, whose failed result then waits for the process exit, which settles the session failed and disconnected in one update, with the session's source located by its ID.",
          tests: ["scripts/test-acp-provider-turn.mjs", "scripts/test-turn-recovery-live.mjs"],
        }
      : { kind: "manual", reason: `${source.provider} cannot reopen its sessions, so a turn its process dropped is left to the user.` },
    compaction: source.compaction.kind === "supported"
      ? { kind: "supported", start: async (id, actionId) => (await engine()).compact(id, actionId) }
      : source.compaction,
    goals: source.goals,
    review: source.review,
    promptSuggestions: source.promptSuggestions,
    sessionTitle: { kind: "unavailable", reason: "ACP has no call that names a session, and its agent keeps its own title." },
    sideQuestions: source.sideQuestions.kind === "native"
      ? {
          kind: "native",
          via: source.sideQuestions.via,
          ask: async (id, question) => (await engine()).sideQuestion(id, question),
          close: async () => {},
        }
      : source.sideQuestions,
    nativeSource: source.nativeSource,
    available: (appPath) => source.available(appPath),
    start: async (cwd, options) => (await engine()).start(cwd, options),
    prompt: async (...args) => (await engine()).prompt(...args),
    steering: source.steering.kind === "supported"
      ? {
          kind: "supported",
          lands: source.steering.wire === "interrupting-prompt" ? "interrupt" : "step",
          hears: source.steering.hears,
          ...source.steering.landing && { landing: source.steering.landing },
          via: source.steering.via,
          steer: async (...args) => (await engine()).steer(...args),
        }
      : source.steering,
    modes,
    modeSwitching: modes.length > 1
      ? { kind: "native", via: "ACP `session/set_mode`." }
      : { kind: "single", reason: "The agent advertises one session mode." },
    defaultMode: acpDefaultMode(source.access),
    permission: async (id, requestId, response, dispatch) => {
      const acp = await engine()
      dispatch.assertCurrent()
      dispatch.report(acp.respondPermission(id, requestId, response))
    },
    cancel: async (id) => (await engine()).cancel(id),
    // Grok's observer has no `stopOne`: its `_x.ai/task/kill` queues a turn that re-runs the stopped command.
    ...(stopsOneBackground && { stopNativeAgent: async (id: string, nativeId: string) => (await engine()).stopBackground(id, nativeId) }),
    close: async (id) => {
      held.delete(id)
      trustedLate.delete(id)
      return (await engine()).close(id)
    },
    setMode: async (...args) => {
      await (await engine()).setMode(...args)
    },
    stop: () => {
      void loading?.then((acp) => acp.stop())
    },
  }
}
