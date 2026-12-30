import { OpenCodeShellOutput } from "./shell-output.js"
import type { ProviderFailureEvidence } from "../../contracts/provider-failure-evidence.js"
import { providerCall, failureEvidenceOf, providerExitEvidence } from "../../contracts/provider-failure.js"
import { MEMORY_KILL } from "../provider-process.js"
import { configureOpenCodeCalls, openCodeRequestsFolder } from "./call-plugin.js"
import { openCodePersonCodeRuns } from "./person-code.js"
import { OpenCodeCallBounds } from "./call-bounds.js"
import { randomBytes, randomUUID } from "node:crypto"
import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import type { OpenCodeEvent } from "@opencode/client"
import type { SessionSettings } from "@mako/sessions/settings"
import { UNNAMED_TURN, type ProviderTurnCause } from "@mako/sessions"
import { compactionFailedEvent, type NativeEventSource, type TranscriptEvent } from "@mako/sessions/events"
import { launchContext, reportedRuntime } from "../../base/execution-context.js"
import { hostLog, hostWarn } from "../../base/host-log.js"
import { accessModeId, type AccessTier } from "../../contracts/access.js"
import type { LiveActionResult } from "../../contracts/live-actions.js"
import type { LiveSessionState, PromptAttachment } from "../../contracts/providers-acp.js"
import type { McpRegistrySnapshot } from "../../contracts/mcp-skills-integrations.js"
import { createLiveEngine, type LiveEngineApi } from "../live-engine.js"
import { deliverDecoded, type Decoded, type DecodedSink } from "../../contracts/native-decoding.js"
import { nativeStream, streamRuntime, withFrame, type NativeStream } from "../native-stream.js"
import { errorMessage } from "../../base/error-message.js"
import { handOff, preparePrompt, preparePromptAsync, TurnInProgressError, type PromptDispatch } from "../prompt-dispatch.js"
import { SHUTDOWN_GRACE_MS, type ProviderLiveDriver, type ProviderStartOptions } from "../live-driver.js"
import { configureOpenCodePrimer } from "./primer-file.js"
import { isTextFile } from "../../contracts/file-preview.js"
import { fitsPrompt } from "../../contracts/prompt-attachments.js"
import { appendPromptAttachments } from "@mako/sessions/prompt-attachments"
import { instructionText } from "../../contracts/mako-layer.js"
import { startOpenCodeApi } from "./native-api.js"
import { dedicatedLease, type OpenCodeLease } from "./server-lease.js"
import { openCodeShellEnvironment } from "./pool.js"
import { openCodeSharesServers } from "./version.js"
import { resolveOpenCodeInstallation, locateOpenCodeSession, verifyOpenCodeSession, OpenCodeVersions } from "./installation.js"
import { configureOpenCodeAttachments, configureOpenCodePermissions, excludeOpenCodeSpawns } from "./permissions.js"
import { applyLayerEnvironment, layerOf, spawnsRemoved } from "../mako-layer.js"
import { OPENCODE_DEFAULT_MODE, openCodeAgentForMode, openCodeLaunchAccess, openCodeModeForAgent, openCodeModes, openCodeSessionModes } from "./access.js"
import { opencodeLayer } from "./layer.js"
import { awaitOpenCodePlugins, loadOpenCodeCatalog, openCodeLaunchId, openCodeReportedSettings, openCodeRequestedModel, sameOpenCodeModel, type OpenCodeCatalog, type OpenCodeModelRef } from "./catalog.js"
import { OpenCodeDecoder, openCodeCatalogChange, openCodePluginsActivated, type OpenCodeEffect, type OpenCodeNotice, type OpenCodeTurnFact } from "./decoder.js"
import { OpenCodeInteractions, openCodeApprovalDigest } from "./interactions.js"
import { OpenCodeAgents } from "./agents.js"
import { OpenCodeMcpHealth, openCodeStopped } from "./notices.js"
import { acpMcpServers, throughMakoEndpoint } from "../../tools/index.js"
import { SIDE_QUESTION_ASIDE, untilStopped, withEarlierExchanges } from "../../contracts/live-side-questions.js"
import { OPENCODE_NATIVE_IDENTITY, OPENCODE_SIDE_QUESTIONS, OPENCODE_STEERING, openCodeLiveDeclared, type OpenCodeDriverDependencies } from "./live-declared.js"

export type { OpenCodeDriverDependencies }


type Api = OpenCodeLease


/**
 * One native send and the execution it starts. The inbox ID binds both. A
 * `provider` turn is an execution OpenCode started itself, on a notice.
 */
interface Turn {
  kind: "prompt" | "command" | "compaction" | "provider"
  /** Client-chosen for prompts and compaction; a command's is learned from its enqueue echo. */
  inboxId?: string
  enqueued: boolean
  delivered: boolean
  dispatch?: PromptDispatch
  actionId?: string
  /** Mako asked OpenCode to stop it; any other interrupt came from outside. */
  stopRequested?: true
}

interface Live {
  state: LiveSessionState
  emit: ProviderStartOptions["emit"]
  api: Api
  cwd: string
  /** The launch environment, which says where OpenCode keeps its state. */
  env: NodeJS.ProcessEnv
  root?: string
  /** What the stream says, from the moment the root session exists. */
  decoder?: OpenCodeDecoder
  /** A running command's output, read from its shell's file while its call runs. */
  shellOutput?: OpenCodeShellOutput
  sink?: DecodedSink<OpenCodeEffect>
  nativeStream: NativeStream<OpenCodeEvent> | null
  /** Each call's bounds by OpenCode's own clock, for attribution (`OpenCodeCallBounds`). */
  bounds: OpenCodeCallBounds
  catalog?: OpenCodeCatalog
  /** Bumped by each native catalog change; a load answers for the generation it started at. */
  catalogGeneration: number
  catalogRefresh?: Promise<void>
  /** Ends the startup wait for this folder's plugins. */
  pluginsActivated?: () => void
  model?: OpenCodeModelRef
  /** The model is OpenCode's default as Mako read it, not one the person or the saved session named. */
  modelFromDefault?: boolean
  launchAccess: AccessTier
  interactions?: OpenCodeInteractions
  agents?: OpenCodeAgents
  turn: Turn | null
  /** Waiting for the running turn to settle, or for the session to end. */
  settling: Array<() => void>
  /** Waiting for a subagent session's execution to settle, by its session. */
  childSettling: Map<string, Array<() => void>>
  /** The latest notice OpenCode enqueued while no turn ran: the cause of the turn it starts on it. */
  providerTurnCause?: ProviderTurnCause & { source?: NativeEventSource }
  /** Each notice OpenCode queued while a turn ran, by its inbox item: it opens its own turn once delivered between steps. */
  queuedNotices: Map<string, ProviderTurnCause & { source?: NativeEventSource }>
  /** Shells and subagent sessions Stop ended. OpenCode notifies the root of each end. */
  stopped: Set<string>
  /** Those notices, by inbox item. A turn OpenCode starts on one is stopped too. */
  stopNotices: Set<string>
  mcp: OpenCodeMcpHealth
  /** MCP status reads, in order, so an older read never reports over a newer one. */
  mcpReads: Promise<void>
  /** Native events are applied in order; interaction bookkeeping awaits its store. */
  queue: Promise<void>
  /** Pending while a missed call's native name is read; content waits behind it. */
  projection?: Promise<void>
  stream: AbortController
  closed: boolean
}

type Engine = LiveEngineApi<Live>
type ConnectedLive = Live & { root: string; catalog: OpenCodeCatalog; model: OpenCodeModelRef; interactions: OpenCodeInteractions }



const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

/** What opens a turn ahead of its user message: mode and model switches and the reminders OpenCode adds. */
const TURN_PREAMBLE = new Set(["agent-switched", "model-switched", "location-switched", "synthetic", "system"])

/**
 * The message a fork after the turn `runId` opened ends before: whatever
 * opened the next turn, or none, keeping the whole session, when that turn
 * was the last.
 * `runId` is the turn's user message, whose ID Mako gives OpenCode. OpenCode
 * stores a steer as a user message too, with nothing that tells it from a
 * prompt, so the turn's `steers` user messages are passed over.
 */
export function openCodeForkBoundary(messages: ReadonlyArray<{ id: string; type: string }>, runId: string, steers = 0): string | undefined {
  const turn = messages.findIndex(message => message.type === "user" && message.id === runId)
  if (turn < 0) throw new Error("The answer to fork from is not in OpenCode's session")
  let passed = 0
  const next = messages.findIndex((message, index) => index > turn && message.type === "user" && passed++ >= steers)
  if (next < 0) return undefined
  let start = next
  while (start - 1 > turn && TURN_PREAMBLE.has(messages[start - 1]!.type)) start--
  return messages[start]!.id
}

/** A page of `message.list`, as far as reading a whole session uses it. */
type MessagePage = (input: { sessionID: string; order?: "asc"; limit: number; cursor?: string }) =>
  Promise<{ data: ReadonlyArray<{ id: string; type: string }>; cursor: { next?: string | null } }>

export async function openCodeSessionMessages(list: MessagePage, sessionID: string): Promise<Array<{ id: string; type: string }>> {
  const limit = 200
  const messages: Array<{ id: string; type: string }> = []
  // OpenCode names a next page even after the last one, and refuses a cursor sent with `order`.
  let page = await list({ sessionID, order: "asc", limit })
  for (;;) {
    for (const message of page.data) messages.push({ id: message.id, type: message.type })
    const cursor = page.cursor.next
    if (page.data.length < limit || !cursor) return messages
    page = await list({ sessionID, limit, cursor })
  }
}

/**
 * The pages and the fork are separate startup steps. The page read used to
 * finish before its step began, so a silence there had no watch and no name:
 * one fork of a long session sat in that gap (2026-11-04).
 */
export async function openCodeForkUnderWatch<Session>(
  step: <Value>(name: string, work: Promise<Value>) => Promise<Value>,
  list: MessagePage,
  fork: (before: string | undefined) => Promise<Session>,
  source: { nativeId: string; runId: string; steers?: number },
): Promise<Session> {
  const messages = await step("fork history", openCodeSessionMessages(list, source.nativeId))
  return step("session", fork(openCodeForkBoundary(messages, source.runId, source.steers ?? 0)))
}

/** OpenCode's ascending identifiers: a 48-bit time and counter, then 14 random base62 characters. */
export class OpenCodeMessageIds {
  private time = 0
  private counter = 0

  next(now = Date.now()): string {
    if (now !== this.time) { this.time = now; this.counter = 0 }
    const value = (BigInt(now) * 0x1000n + BigInt(++this.counter)) & 0xffffffffffffn
    const random = [...randomBytes(14)].map(byte => ALPHABET[byte % 62]).join("")
    return `msg_${value.toString(16).padStart(12, "0")}${random}`
  }
}

export interface OpenCodeWords { text: string; files: Array<{ uri: string; name?: string }> }

/**
 * A prompt's words and files as OpenCode takes them. It reads a linked file whole into the prompt, and keeps the bytes
 * with the message, so only an image, a text or a PDF that fits one is linked. Any other file (a video, an archive, a
 * long log) is named with its path in the words, which the agent opens with its own tools and the history reads back.
 */
export function openCodePrompt(text: string, attachments: readonly PromptAttachment[]): OpenCodeWords {
  const files: OpenCodeWords["files"] = []
  const named: Array<{ name: string; mimeType: string; path: string }> = []
  for (const { name, mimeType, size, path, data } of attachments) {
    const image = mimeType.startsWith("image/")
    if (data && image) files.push({ uri: `data:${mimeType};base64,${data}`, name })
    else if (path && (image || (mimeType === "application/pdf" || isTextFile(name, mimeType)) && fitsPrompt({ mimeType, size })))
      files.push({ uri: pathToFileURL(path).href, name })
    else if (path) named.push({ name, mimeType, path })
  }
  return { text: appendPromptAttachments(text, named), files }
}

function sameFolder(a: string, b: string): boolean {
  const real = (path: string) => { try { return realpathSync(path) } catch { return path } }
  return a === b || real(a) === real(b)
}

/** `/name rest` for a native command or slash skill; anything else is prose. */
function slashInvocation(text: string, catalog: OpenCodeCatalog): { kind: "command" | "skill"; name: string; rest: string } | null {
  const match = /^\/([\w.:-]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return null
  const [, name, rest = ""] = match
  if (catalog.skills.has(name)) return { kind: "skill", name, rest }
  if (catalog.commands.some(command => command.name === name) && name !== "compact") return { kind: "command", name, rest }
  return null
}

/** `env`: the launch's, which a stdio server on Mako's endpoint starts in, as the harness would have started it. */
async function mcpServers(options: ProviderStartOptions, env: NodeJS.ProcessEnv): Promise<Array<{ name: string; config: Parameters<Api["client"]["mcp"]["add"]>[0]["config"] }>> {
  const servers: Array<{ name: string; config: Parameters<Api["client"]["mcp"]["add"]>[0]["config"] }> = []
  if (options.mcpSnapshot) {
    const snapshot: McpRegistrySnapshot = await options.mcpSnapshot()
    // Each stdio one on Mako's endpoint, started on the agent's first call, where the grant takes it.
    for (const server of await throughMakoEndpoint(acpMcpServers(snapshot, "opencode", ["stdio", "http", "sse"]), options.conversationTools, env)) {
      if ("command" in server)
        servers.push({ name: server.name, config: { type: "local", command: [server.command, ...server.args],
          environment: Object.fromEntries(server.env.map(({ name, value }) => [name, value])) } })
      else if (server.type === "http" || server.type === "sse")
        servers.push({ name: server.name, config: { type: "remote", url: server.url, oauth: false,
          headers: Object.fromEntries(server.headers.map(({ name, value }) => [name, value])) } })
    }
  }
  servers.push(...opencodeLayer.apply(layerOf({ conversationTools: options.conversationTools }), options.conversationId).servers)
  return servers
}

const errorText = errorMessage

/**
 * OpenCode v2 through its native API: `opencode serve --stdio`, shared by
 * conversations in different folders where the build can keep them apart
 * (`OpenCodePool`), otherwise one per conversation; stdin is its ownership
 * lease. OpenCode owns execution, permissions, questions and its store. The
 * driver keeps the turn bound to the inbox item it sent, and projects the
 * event stream into the live contract.
 */
export function createOpenCodeDriver(dependencies: OpenCodeDriverDependencies): ProviderLiveDriver {
  const { stores } = dependencies
  const versions = dependencies.versions ?? new OpenCodeVersions()
  const engine: Engine = createLiveEngine<Live>()
  const sessions = engine.sessions
  const messageIds = new OpenCodeMessageIds()
  // A start not yet a session: Close cancels it here, including the API launch.
  const starting = new Map<string, AbortController>()
  /** Servers of failed starts that outlived being ended; their binding's close fails until one proves them gone. */
  const unclosed = new Map<string, () => Promise<void>>()
  function cancellable<T>(id: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const startup = new AbortController()
    starting.set(id, startup)
    return run(startup.signal).finally(() => { if (starting.get(id) === startup) starting.delete(id) })
  }

  function connected(live: Live | undefined): live is ConnectedLive {
    return !!live && !live.closed && !!live.root && !!live.catalog && !!live.model && !!live.interactions
  }

  function requireLive(id: string): ConnectedLive {
    const live = sessions.get(id)
    if (!connected(live)) throw new Error("This OpenCode session is disconnected")
    return live
  }

  function deliver(live: Live, decoded: readonly Decoded<OpenCodeEffect>[]): void {
    if (!decoded.length) return
    live.sink ??= engine.sink(live, { effect: effect => act(live, effect) })
    deliverDecoded(decoded, live.sink)
  }

  function usage(live: Live) {
    if (live.decoder) deliver(live, live.decoder.usage())
  }

  /** Load until no native catalog change arrived during the load. */
  async function loadCatalog(live: Live): Promise<OpenCodeCatalog> {
    for (;;) {
      const generation = live.catalogGeneration
      const catalog = await loadOpenCodeCatalog(live.api.client, live.cwd, live.api.signal, live.env)
      if (generation === live.catalogGeneration || live.closed) return live.catalog = catalog
    }
  }

  /** OpenCode refreshes models, agents, commands and skills after startup and on configuration changes. */
  function refreshCatalog(live: Live): void {
    const root = live.root
    if (live.catalogRefresh || !root || live.closed) return
    live.catalogRefresh = loadCatalog(live).then(async catalog => {
      if (live.closed) return
      // The picker's list was read by a discovery that may have ended before OpenCode loaded every provider.
      dependencies.servers.listed(live.cwd, catalog.models)
      if (!live.model) return
      // A default read from a catalog OpenCode has since refreshed may be a
      // model it no longer routes; the refreshed catalog's default replaces it.
      const offered = catalog.limits.has(openCodeLaunchId(live.model))
      if (live.modelFromDefault && !offered && catalog.defaultModel && !live.turn) {
        await providerCall(live.api.client.session.switchModel({ sessionID: root, model: catalog.defaultModel }))
        live.model = catalog.defaultModel
      }
      const modes = openCodeSessionModes(catalog.agents)
      engine.patch(live, { commands: catalog.commands, modes, ...openCodeReportedSettings(catalog, live.model) })
      usage(live)
    }).catch(error => {
      if (!live.closed) hostWarn("opencode", "the refreshed catalog could not be read", { conversation: live.state.id, error: errorText({ error }) })
    }).finally(() => { live.catalogRefresh = undefined })
  }

  function selectModel(live: Live, ref: OpenCodeModelRef) {
    live.model = ref
    if (!live.catalog) return
    engine.patch(live, openCodeReportedSettings(live.catalog, ref))
    usage(live)
  }

  function finish(live: Live, outcome: { kind: "succeeded" } | { kind: "failed"; message: string; failureEvidence: ProviderFailureEvidence; type?: string; exited?: true } | { kind: "interrupted"; reason: string }) {
    const turn = live.turn
    if (!turn) return
    live.turn = null
    if (live.decoder && outcome.kind !== "succeeded") {
      const settled = live.decoder.content.settle(live.decoder.root, outcome.kind === "failed" ? "failed" : "cancelled",
        outcome.kind === "failed" ? `OpenCode ended the turn before this call finished: ${outcome.message}` : "Stopped before this call finished.")
      // The process exiting under the turn is the host's own observation, which
      // no frame says: the stream keeps what it draws of it (`drawn`), so a replay
      // ends the calls as the view did.
      if (outcome.kind === "failed" && outcome.exited)
        for (const update of settled) live.nativeStream?.drawn(update)
      engine.emitUpdates(live, settled)
    }
    if (turn.kind === "compaction" && turn.actionId) {
      const result: LiveActionResult = outcome.kind === "succeeded" ? { kind: "completed" }
        : { kind: "failed", reason: outcome.kind === "failed" ? outcome.message : `Compaction was interrupted (${outcome.reason})`,
          ...(outcome.kind === "failed" ? { failureEvidence: outcome.failureEvidence } : { cancelled: true as const }) }
      live.emit({ type: "live-action-result", id: live.state.id, actionId: turn.actionId, result })
    }
    if (outcome.kind === "succeeded") engine.patch(live, { status: "ready", lastStop: turn.kind === "compaction" ? "completed" : "end_turn", error: undefined })
    else if (outcome.kind === "interrupted") engine.patch(live, { status: "ready", lastStop: "cancelled", error: undefined })
    else {
      hostWarn("opencode", "turn failed", { conversation: live.state.id, type: outcome.type ?? "", error: outcome.message })
      const failure: Partial<LiveSessionState> = { status: "failed", lastStop: outcome.type === "aborted" ? "cancelled" : "failed", error: outcome.message.slice(0, 2000), failureEvidence: outcome.failureEvidence }
      // The host tells a process that died under the turn from a turn that
      // failed by both arriving in one update.
      if (outcome.exited) failure.connection = "disconnected"
      engine.patch(live, failure)
    }
    for (const settle of live.settling.splice(0)) settle()
  }

  /** End every shell the conversation's sessions left running. */
  async function endShells(live: Live): Promise<void> {
    const location = { directory: live.cwd }
    const listed = await providerCall(live.api.client.shell.list({ location }))
    await Promise.all((live.decoder?.shells.ending(listed.data) ?? []).map(shell => {
      live.stopped.add(shell.id)
      return providerCall(live.api.client.shell.remove({ id: shell.id, location }))
    }))
  }

  /** Interrupt every subagent session still executing, and wait for each to settle. */
  async function interruptChildren(live: Live): Promise<void> {
    await Promise.all([...live.decoder?.children ?? []].map(async sessionID => {
      let settle = () => {}
      const settled = new Promise<void>(resolve => { settle = resolve })
      live.childSettling.set(sessionID, [...(live.childSettling.get(sessionID) ?? []), settle])
      live.stopped.add(sessionID)
      try {
        if ((await providerCall(live.api.client.session.interrupt({ sessionID }))).interrupted) await settled
      } finally {
        const rest = live.childSettling.get(sessionID)?.filter(waiter => waiter !== settle) ?? []
        if (rest.length) live.childSettling.set(sessionID, rest)
        else live.childSettling.delete(sessionID)
      }
    }))
  }

  /**
   * Subagents first. Checked on opencode 2.0.1: a background subagent keeps
   * executing after its parent's turn and its interrupt, and one whose shell
   * is removed runs the command again in a new shell.
   */
  async function endBackground(live: Live): Promise<void> {
    try {
      await interruptChildren(live)
    } finally {
      await endShells(live)
    }
  }

  /** Shells outlive the server, so they end before it closes, while it can still reach them. */
  async function endBackgroundWithinGrace(live: Live): Promise<void> {
    await Promise.race([endBackground(live).catch(() => {}), delay(SHUTDOWN_GRACE_MS, undefined, { ref: false })])
  }

  function observeNotice(live: Live, inbox: string, notice: OpenCodeNotice): void {
    if (notice.ended && live.stopped.delete(notice.ended)) live.stopNotices.add(inbox)
    // The notice is the inbox item OpenCode saves as the line that opens the turn: the turn cites it, as saved history does.
    if (!notice.cause) return
    const cause = { ...notice.cause, source: { harness: "opencode", record: inbox } }
    if (!live.turn) live.providerTurnCause = cause
    else live.queuedNotices.set(inbox, cause)
  }

  function mark(live: Live, markers: readonly TranscriptEvent[]): void {
    for (const marker of markers) engine.event(live, marker)
  }

  /** OpenCode's status event names a server; its state is read back once the session is up. */
  function readMcp(live: Live): void {
    live.mcpReads = live.mcpReads.then(async () => {
      if (live.closed || live.state.connection !== "connected") return
      const listed = await providerCall(live.api.client.mcp.list({ location: { directory: live.cwd } }))
      if (!live.closed) mark(live, live.mcp.observe(listed.data))
    }).catch(error => {
      if (!live.closed) hostWarn("opencode", "MCP server status could not be read", { conversation: live.state.id, error: errorText({ error }) })
    })
  }

  /** Mako sends every other turn, so an execution starting while none is bound is one OpenCode started on a notice. */
  function openProviderTurn(live: Live): void {
    live.turn = { kind: "provider", enqueued: true, delivered: true }
    engine.patch(live, { status: "running", nativeRunId: undefined, lastStop: undefined, error: undefined })
    const cause = live.providerTurnCause ?? UNNAMED_TURN
    // Bound by what the driver read before (the notice, and that no turn Mako sent runs), which a replay of this message alone can't.
    const frame = live.nativeStream?.prompted({ turn: cause })
    withFrame(frame, () => engine.emitUpdate(live, { kind: "provider-turn", ...cause }))
    live.providerTurnCause = undefined
  }

  /** What the driver does with what its decoder read. */
  function act(live: Live, effect: OpenCodeEffect): void {
    switch (effect.type) {
      case "turn":
        bindTurn(live, effect.turn)
        return
      case "child-settled":
        for (const settle of live.childSettling.get(effect.sessionID) ?? []) settle()
        return
      case "request": {
        const { request } = effect
        live.queue = live.queue.then(() => live.interactions?.observe(request)).catch(error =>
          hostWarn("opencode", "a native request could not be shown", { conversation: live.state.id, error: errorText({ error }) }))
        return
      }
      case "catalog":
        live.catalogGeneration++
        refreshCatalog(live)
        return
      case "mcp":
        readMcp(live)
        return
      case "model":
        selectModel(live, effect.model)
        return
      case "agent-call":
        live.agents?.observe(effect.call)
        return
      case "background-work":
        for (const item of effect.items) engine.emitAgent(live, item)
        return
    }
  }

  /** The root session's inbox receipts and execution ends, bound to the turn Mako sent or one OpenCode started. */
  function bindTurn(live: Live, fact: OpenCodeTurnFact): void {
    const root = live.root
    if (!root) return
    switch (fact.type) {
      case "enqueued": {
        if (fact.notice) observeNotice(live, fact.inbox, fact.notice)
        const turn = live.turn
        if (!turn) return
        if (turn.kind === "command" && !turn.inboxId && fact.item === "user") turn.inboxId = fact.inbox
        if (turn.inboxId !== fact.inbox || turn.enqueued) return
        turn.enqueued = true
        turn.dispatch?.report({ kind: "accepted", source: "native-echo", referenceId: fact.inbox })
        if (turn.kind !== "compaction") engine.patch(live, { nativeRunId: fact.inbox })
        return
      }
      case "delivered": {
        // OpenCode 2.2.7 runs a notice queued during a turn in that same execution, once its last step ended: the turn
        // ends there, and the notice opens its own, as it does when it comes after the turn (`started`).
        const queued = live.queuedNotices.get(fact.inbox)
        live.queuedNotices.delete(fact.inbox)
        if (queued && fact.between && live.turn?.delivered && live.turn.inboxId !== fact.inbox) {
          finish(live, { kind: "succeeded" })
          live.providerTurnCause = queued
          openProviderTurn(live)
        }
        if (live.turn?.inboxId === fact.inbox) live.turn.delivered = true
        if (live.stopNotices.delete(fact.inbox) && live.turn?.kind === "provider") {
          live.turn.stopRequested = true
          providerCall(live.api.client.session.interrupt({ sessionID: root }).catch(error =>
            hostWarn("opencode", "The turn started on a stopped task's notice was not interrupted", { conversation: live.state.id, error: errorText({ error }) })))
        }
        return
      }
      case "started":
        if (!live.turn && (live.state.status === "ready" || live.state.status === "failed")) openProviderTurn(live)
        return
      case "cancelled":
        if (live.turn?.inboxId === fact.inbox && !live.turn.delivered) finish(live, { kind: "interrupted", reason: "cancelled before delivery" })
        return
      case "succeeded":
        if (live.turn?.delivered) finish(live, { kind: "succeeded" })
        return
      case "failed":
        if (live.turn?.delivered) finish(live, { kind: "failed", message: fact.error.message, failureEvidence: fact.error.failureEvidence, type: fact.error.type })
        return
      case "interrupted": {
        const stopped = openCodeStopped(fact.reason, live.turn?.stopRequested === true)
        if (stopped) {
          engine.event(live, stopped, fact.source)
          hostWarn("opencode", "turn interrupted", { conversation: live.state.id, reason: fact.reason, detail: stopped.detail ?? "" })
        }
        if (live.turn?.delivered) finish(live, { kind: "interrupted", reason: fact.reason })
        return
      }
      case "compaction-failed":
        // Compaction Mako asked for fails its action and turn; any other would leave no trace.
        if (live.turn?.kind === "compaction" && (!fact.inbox || fact.inbox === live.turn.inboxId))
          finish(live, { kind: "failed", message: fact.error.message, failureEvidence: fact.error.failureEvidence, type: fact.error.type })
        else engine.event(live, compactionFailedEvent(fact.error.message), fact.source)
        return
    }
  }

  function receive(live: Live, event: OpenCodeEvent): void {
    if (live.closed) return
    const decoder = live.decoder
    if (!decoder) {
      // Before the session exists, events only serve startup: plugins finish activating, or a catalog load starts over.
      if (openCodePluginsActivated(event, live.cwd)) live.pluginsActivated?.()
      if (openCodeCatalogChange(event, live.cwd)) live.catalogGeneration++
      return
    }
    const frame = live.nativeStream?.record(event)
    live.bounds.observe(event)
    live.shellOutput?.observe(event)
    if (event.type === "session.retry.scheduled" && event.data.sessionID === decoder.root)
      hostLog("opencode", "provider retry scheduled", { conversation: live.state.id, attempt: event.data.attempt, error: event.data.error.message })
    if (!decoder.transcript(event) || (!live.projection && !unnamedCall(live, event))) {
      withFrame(frame, () => deliver(live, decoder.decode(event)))
      return
    }
    // Later content waits behind a native name lookup so rows keep their order.
    const projection: Promise<void> = (live.projection ?? Promise.resolve()).then(async () => {
      if (live.closed) return
      if (unnamedCall(live, event)) {
        const name = await nativeToolName(live, event)
        if (name && !live.closed) withFrame(frame, () => engine.emitUpdates(live, decoder.content.open(event.data.sessionID, event.data.id, name)))
      }
      if (!live.closed) withFrame(frame, () => deliver(live, decoder.decode(event)))
    }).catch(error => hostWarn("opencode", "a native event could not be applied", { conversation: live.state.id, type: event.type, error: errorText({ error }) }))
      .finally(() => { if (live.projection === projection) live.projection = undefined })
    live.projection = projection
  }

  type ToolCallEvent = Extract<OpenCodeEvent, { type: "session.tool.called" | "session.tool.success" | "session.tool.failed" }>

  /**
   * A call seen first after its start: a resubscribed stream missed the event
   * that names it. One of a reply this stream never carried is an earlier
   * launch's, already drawn there, and is not opened again (`carries`).
   */
  function unnamedCall(live: Live, event: OpenCodeEvent): event is ToolCallEvent {
    return (event.type === "session.tool.called" || event.type === "session.tool.success" || event.type === "session.tool.failed")
      && live.decoder?.content.name(event.data.sessionID, event.data.id) === undefined
      && live.decoder?.content.carries(event.data.sessionID, event.data.assistantMessageID) === true
  }

  async function nativeToolName(live: Live, event: ToolCallEvent): Promise<string | undefined> {
    try {
      const message = await providerCall(live.api.client.session.message.get({ sessionID: event.data.sessionID, messageID: event.data.assistantMessageID }))
      if (message.type !== "assistant") return undefined
      for (const part of message.content) if (part.type === "tool" && part.id === event.data.id) return part.name
      return undefined
    } catch (error) {
      hostWarn("opencode", "a resumed tool call's name could not be read", { conversation: live.state.id, error: errorText({ error }) })
      return undefined
    }
  }

  /** After a gap, native state says what the missed events would have: open requests and whether the turn ended. */
  async function reconcile(live: Live): Promise<void> {
    const root = live.root
    const decoder = live.decoder
    if (!root || !decoder || !live.interactions) return
    for (const sessionID of [root, ...decoder.children]) await live.interactions.reconcile(sessionID)
    const background = decoder.shells.reconcile((await providerCall(live.api.client.shell.list({ location: { directory: live.cwd } }))).data)
    if (background !== undefined) engine.patch(live, { backgroundTasks: background })
    for (const item of decoder.shells.drain()) engine.emitAgent(live, item)
    const turn = live.turn
    const active = await providerCall(live.api.client.session.active())
    // Busy with nothing bound: the start was among the missed events.
    if (!turn) {
      if (active[root] && !live.turn && !live.closed) openProviderTurn(live)
      return
    }
    if (active[root] || live.turn !== turn) return
    const session = await providerCall(live.api.client.session.get({ sessionID: root }))
    if (live.turn !== turn) return
    if (!turn.enqueued) {
      const inbox = await providerCall(live.api.client.session.inbox.list({ sessionID: root }))
      if (inbox.some(item => item.id === turn.inboxId)) return
    }
    turn.delivered = true
    if (session.outcome === "failed") finish(live, { kind: "failed", message: "OpenCode reported the turn failed while Mako was reconnecting", failureEvidence: { kind: "unknown", source: "host" } })
    else if (session.outcome === "interrupted") finish(live, { kind: "interrupted", reason: "reconnect" })
    else finish(live, { kind: "succeeded" })
  }

  /** Whether a send whose response was lost reached the session: its inbox item, or an execution only this owner could start. */
  async function admitted(live: Live, turn: Turn): Promise<boolean> {
    if (!live.root || live.closed) return false
    try {
      const [inbox, active] = await Promise.all([
        providerCall(live.api.client.session.inbox.list({ sessionID: live.root })),
        providerCall(live.api.client.session.active()),
      ])
      if (live.turn !== turn) return true
      if (turn.enqueued || (turn.inboxId && inbox.some(item => item.id === turn.inboxId)) || active[live.root]) {
        turn.enqueued = true
        turn.delivered ||= Boolean(active[live.root])
        return true
      }
      return false
    } catch {
      return false
    }
  }

  /** The event stream is subscribed before the session exists; OpenCode does not replay it. */
  function follow(live: Live, connected: () => void): void {
    const run = async () => {
      let attempts = 0
      let first = true
      while (!live.closed && !live.api.signal.aborted) {
        const stream = new AbortController()
        live.stream = stream
        try {
          const iterator = live.api.events(AbortSignal.any([stream.signal, live.api.signal]))[Symbol.asyncIterator]()
          const hello = await iterator.next()
          if (hello.done || hello.value.type !== "server.connected") throw new Error("OpenCode's event stream did not open")
          attempts = 0
          if (first) { first = false; connected() }
          else live.queue = live.queue.then(() => reconcile(live)).catch(error =>
            hostWarn("opencode", "reconnect reconciliation failed", { conversation: live.state.id, error: errorText({ error }) }))
          for (;;) {
            const next = await iterator.next()
            if (next.done) break
            try { receive(live, next.value) } catch (error) {
              hostWarn("opencode", "a native event could not be applied", { conversation: live.state.id, type: next.value.type, error: errorText({ error }) })
            }
          }
        } catch (error) {
          if (live.closed || live.api.signal.aborted) return
          hostWarn("opencode", "event stream ended", { conversation: live.state.id, error: errorText({ error }) })
        }
        if (live.closed || live.api.signal.aborted) return
        if (++attempts > 5) {
          hostWarn("opencode", "event stream could not be restored", { conversation: live.state.id })
          await live.api.kill("OpenCode's event stream could not be restored").catch(() => {})
          return
        }
        await new Promise(resolve => setTimeout(resolve, 100 * 2 ** attempts))
      }
    }
    void run()
  }

  function stop(live: Live): void {
    live.nativeStream?.closed()
    live.closed = true
    live.stream.abort()
    live.shellOutput?.close()
    live.agents?.dispose()
    void live.interactions?.close().catch(() => {})
    live.settling.length = 0
    for (const waiters of live.childSettling.values()) for (const settle of waiters) settle()
    live.childSettling.clear()
  }

  async function startCompaction(live: ReturnType<typeof requireLive>, actionId: string, dispatch?: PromptDispatch): Promise<void> {
    if (live.state.status === "running" || live.turn) throw new Error("Wait for the current operation to finish")
    const inboxId = messageIds.next()
    const turn: Turn = { kind: "compaction", inboxId, enqueued: false, delivered: false, actionId, dispatch }
    live.turn = turn
    engine.patch(live, { status: "running", nativeRunId: actionId, lastStop: undefined, error: undefined })
    try {
      await providerCall(live.api.client.session.compact({ sessionID: live.root, id: inboxId }))
      dispatch?.report({ kind: "accepted", source: "native-response", referenceId: inboxId })
    } catch (error) {
      // As with a prompt, a lost response is not a lost request: native state decides.
      if (live.turn === turn && !turn.enqueued && !(await admitted(live, turn))) {
        live.turn = null
        live.emit({ type: "live-action-result", id: live.state.id, actionId, result: { kind: "uncertain", reason: errorText({ error }) } })
        engine.patch(live, { status: "failed", lastStop: "failed", error: errorText({ error }), failureEvidence: failureEvidenceOf({ error }) })
      }
      throw error
    }
  }

  return {
    ...openCodeLiveDeclared({ ...dependencies, versions }),
    approvalAnswerDigest: openCodeApprovalDigest,
    async stopNativeAgent(id, nativeId) {
      const live = requireLive(id)
      if (!live.decoder?.shells.background(nativeId)) throw new Error("That shell is no longer running")
      live.stopped.add(nativeId)
      await providerCall(live.api.client.shell.remove({ id: nativeId, location: { directory: live.cwd } }))
    },
    compaction: {
      kind: "supported",
      async start(id, actionId) {
        await startCompaction(requireLive(id), actionId)
      },
    },
    sideQuestions: {
      ...OPENCODE_SIDE_QUESTIONS,
      async ask(id, { question, earlier, signal }) {
        const live = requireLive(id)
        const prompt = `${SIDE_QUESTION_ASIDE}\n\n${withEarlierExchanges(question, earlier)}`
        const generated = await untilStopped(providerCall(live.api.client.session.generate({ sessionID: live.root, prompt })), signal)
        return generated.text
      },
      close: async () => {},
    },
    start: (requestedCwd, options) => cancellable(options.conversationId, async signal => {
      const { trace } = options
      const delivery = dependencies.toolDelivery?.get(options.conversationId)
      if (sessions.get(options.conversationId)?.closed === false) throw new Error("This OpenCode binding is already connected")
      const env = { ...options.accountLaunch.env }
      delete env.CLAUDECODE
      delete env.CLAUDE_CODE_ENTRYPOINT
      const launchAccess = openCodeLaunchAccess(options.modeId, options.launchModeId)
      configureOpenCodePermissions(env, launchAccess)
      configureOpenCodeAttachments(env, dependencies.attachments)
      const layer = layerOf(options)
      // The pool keys servers by environment, so a launch without delegation never inherits this exclusion.
      if (spawnsRemoved(layer, "opencode", "Build and Plan permissions", options.conversationId)) excludeOpenCodeSpawns(env)
      // What a shared server runs with: the account and the access tier's rules, and nothing of this conversation's.
      const shared = { ...env }
      applyLayerEnvironment(shared, {})
      // OpenCode needs the file before its process starts. The binding's note carries later registration failures.
      const primer = instructionText(layer)
      const conditional = primer && options.conversationTools?.makoUrl
        ? "Use only tools offered on this launch. Mako's current note identifies unavailable or unconfirmed servers.\n" + primer
        : primer
      const tools = options.conversationTools
      const gated = Boolean(options.nativeCalls && tools?.makoUrl)
      const gate = gated && tools?.makoUrl ? { url: tools.makoUrl.replace(/\/mako$/, "/calls"), token: tools.token } : undefined
      applyLayerEnvironment(env, options)
      const installation = await trace.step("runtime-discovery", () => resolveOpenCodeInstallation(env, versions))
      const nativePath = options.resume ? await trace.step("session-resume", () => verifyOpenCodeSession(stores, options.resume!, options.threadPath, env)) : undefined
      const cwd = requestedCwd || homedir()
      // Mako's MCP servers are prepared while the server starts, which takes them only once its plugins are active.
      const preparing = trace.step("mcp-preparation", () => mcpServers(options, env))
      const rooting = dependencies.approvalRoot()
      void Promise.allSettled([preparing, rooting])
      // A place on a shared server where this OpenCode can keep conversations apart there; otherwise one of its own.
      const pooled = dependencies.pool && openCodeSharesServers(await versions.of(installation.command, env))
        ? await dependencies.pool.lease({
            command: installation.command, folder: cwd, env: shared, requests: openCodeRequestsFolder(),
            conversation: { env: openCodeShellEnvironment(installation.command, env), primer: conditional, files: layer.projectFiles.paths, gate },
            conversationId: options.conversationId, trace, signal, fetch: dependencies.fetch,
          })
        : undefined
      const api = pooled ?? await (async () => {
        await configureOpenCodePrimer(env, conditional, layer.projectFiles.paths)
        const pluginFolder = await configureOpenCodeCalls(env, options.conversationId, gate, openCodeRequestsFolder())
        return dedicatedLease(await startOpenCodeApi({ command: installation.command, cwd, env, conversationId: options.conversationId, trace, servers: dependencies.servers, signal, fetch: dependencies.fetch, unclosed: close => unclosed.set(options.conversationId, close) }), pluginFolder)
      })()
      const context = launchContext("opencode-native-api", OPENCODE_NATIVE_IDENTITY, options.accountLaunch.account, installation.command)
      context.runtime = reportedRuntime(api.info.version, "launched native API info.version")
      const live: Live = {
        api, cwd, env, emit: options.emit, launchAccess, nativeStream: null, bounds: new OpenCodeCallBounds(options.conversationId), catalogGeneration: 0, turn: null, queue: Promise.resolve(),
        mcp: new OpenCodeMcpHealth(delivery), mcpReads: Promise.resolve(),
        settling: [], childSettling: new Map(), stopped: new Set(), stopNotices: new Set(), queuedNotices: new Map(), stream: new AbortController(), closed: false,
        state: {
          executionContext: context,
          id: options.conversationId, harness: "opencode", cwd, title: options.title, nativeId: options.resume, nativePath,
          status: "starting", connection: "starting", modes: [...openCodeModes], currentMode: null, configOptions: [], settings: options.tuning,
        },
      }
      sessions.set(live.state.id, live)
      // Held only once OpenCode itself says none of the person's code runs beside Mako's plugin (below).
      dependencies.writeHolds?.attend(options.conversationId, false)
      // Its reader loads while the server starts; it reads once the session exists (`bind`).
      const agents = live.agents = new OpenCodeAgents({ env, stores, observedAgents: options.observedAgents,
        publish: observation => { if (!live.closed) engine.emitAgent(live, observation) } })
      void api.exited.then(({ code, signal, memory, reason }) => {
        if (live.closed) return
        const running = live.state.status === "running"
        const detail = memory ? MEMORY_KILL.message : reason ?? (api.stderr().trim().split("\n").slice(-3).join("\n") || `OpenCode exited${signal ? ` on ${signal}` : code === null ? "" : ` with code ${code}`}`)
        const failureEvidence: ProviderFailureEvidence = memory ? MEMORY_KILL.evidence : reason ? { kind: "unknown", source: "host" } : providerExitEvidence(api.stderr().trim())
        if (reason) hostWarn("opencode", "the session was ended on its server", { conversation: live.state.id, reason })
        else hostWarn("opencode", "native API process exited during a session", { conversation: live.state.id, code: code ?? "", signal: signal ?? "" })
        if (running) finish(live, { kind: "failed", message: detail, failureEvidence, exited: true })
        stop(live)
        engine.patch(live, { status: "failed", connection: "disconnected", error: detail, failureEvidence })
      })
      // The server is gone, whether Mako closed it or it exited: the launch's stream is finished.
      void api.exited.then(() => live.nativeStream?.ended(), () => live.nativeStream?.ended())
      try {
        await trace.step("observation", () => api.watch.step("event stream", new Promise<void>(resolve => follow(live, resolve))))
        const location = { directory: cwd }
        const activated = new Promise<void>(resolve => { live.pluginsActivated = resolve })
        await trace.step("sdk-initialization", () => api.watch.step("plugin activation", awaitOpenCodePlugins(api.client, cwd, activated, api.signal)))
        const servers = await preparing
        // A shared server removes them when the conversation leaves, whether or not they were added.
        api.added(servers.map(server => server.name))
        const refused: Array<{ name: string; error: string }> = []
        // Added while the catalog is read: an MCP server's commands come with the catalog change it causes, which
        // the generation the catalog was read at tells apart.
        let loadedAt = live.catalogGeneration
        // One step for both: the watch runs one at a time, and an add that never answers holds the launch as a catalog read would.
        const [catalog] = await api.watch.step("catalog and MCP servers", Promise.all([
          trace.step("model-discovery", () => loadCatalog(live).then((read) => {
            loadedAt = live.catalogGeneration
            return read
          })),
          trace.step("mcp-preparation", () => Promise.all(servers.map(server =>
            api.client.mcp.add({ server: server.name, location, config: server.config }).catch(error => {
              const reason = delivery?.owns(server.name) ? "registration unconfirmed" : errorText({ error })
              hostWarn("opencode", "an MCP server could not be added", { conversation: live.state.id, server: server.name, error: reason })
              live.mcp.addFailed(server.name)
              refused.push({ name: server.name, error: reason })
            })))),
        ]))
        // Read the initial status before the first prompt. A missing status alone doesn't prove failure.
        const listed = tools ? await api.watch.step("MCP status", api.client.mcp.list({ location }).catch(() => undefined)) : undefined
        // This launch's writes are held only where Mako's plugin gates them and OpenCode says, its plugins active and
        // the launch's MCP servers added, that none of the person's code runs beside it.
        // A refused addition could leave a different server of the same name. Wait for the checkpoint before submission.
        const pluginFolder = api.pluginFolder
        if (listed && !refused.length && dependencies.writeHolds && gated && pluginFolder) dependencies.writeHolds.attend(options.conversationId, !await trace.step("settings", () => openCodePersonCodeRuns({
          plugins: () => api.client.plugin.list({ location }),
          servers: async () => listed,
          config: () => api.client.config.get({ location }),
        }, { pluginFolder, servers: servers.map((server) => ({ name: server.name, process: server.config.type === "local" })) })))
        const modes = openCodeSessionModes(catalog.agents)
        const requested = options.modeId && modes.some(mode => mode.id === options.modeId) ? options.modeId : OPENCODE_DEFAULT_MODE
        const agent = openCodeAgentForMode(requested, launchAccess)
        let session
        const fork = options.fork
        if (options.resume || fork) {
          session = fork
            ? await trace.step("session-fork", () => openCodeForkUnderWatch(
                (name, work) => api.watch.step(name, work),
                (input) => api.client.message.list(input),
                (before) => api.client.session.fork({ sessionID: fork.nativeId, before }),
                fork,
              ))
            : await trace.step("session-resume", () => api.watch.step("session", api.client.session.get({ sessionID: options.resume! })))
          // A session resumed in another folder, as a Thread's move into its worktree does, goes on there, and so does a
          // fork made into another folder: OpenCode keeps its folder on the session, and its fork keeps the source's.
          if (!sameFolder(session.location.directory, cwd)) {
            await trace.step(fork ? "session-fork" : "session-resume", () => api.watch.step("session move", api.client.session.move({ sessionID: session!.id, directory: cwd })))
            session = { ...session, location: { ...session.location, directory: cwd } }
          }
          const current = session.model ? { id: session.model.id, providerID: session.model.providerID, variant: session.model.variant } : undefined
          const ref = openCodeRequestedModel(catalog, options.tuning, current ?? catalog.defaultModel)
          if (session.agent !== agent) await trace.step("settings", () => api.watch.step("agent switch", api.client.session.switchAgent({ sessionID: session!.id, agent })))
          if (!sameOpenCodeModel(current, ref)) await trace.step("settings", () => api.watch.step("model switch", api.client.session.switchModel({ sessionID: session!.id, model: ref })))
          live.model = ref
          live.modelFromDefault = !options.tuning?.model && !current
        } else {
          const ref = openCodeRequestedModel(catalog, options.tuning, catalog.defaultModel)
          session = await trace.step("session-open", () => api.watch.step("session", api.client.session.create({ location, agent, model: ref, title: options.title })))
          live.model = ref
          live.modelFromDefault = !options.tuning?.model
        }
        live.root = session.id
        api.adopt(session.id)
        const contextSize = () => live.model ? live.catalog?.limits.get(openCodeLaunchId(live.model)) : undefined
        const decoder = live.decoder = new OpenCodeDecoder(session.id, cwd, { launchAccess, contextSize })
        live.shellOutput = new OpenCodeShellOutput(() => live.root, updates => { if (!live.closed) engine.emitUpdates(live, updates) })
        live.nativeStream = nativeStream("opencode", options.conversationId, () => ({ root: decoder.root, cwd, launchAccess, contextSize: contextSize() ?? null }), dependencies.streams, () => live.state.nativeId)
        streamRuntime(live.nativeStream, context.runtime)
        live.interactions = new OpenCodeInteractions({
          client: api.client, root: await rooting, conversationId: live.state.id,
          emit: event => { if (!live.closed) live.emit(event) },
          describe: (sessionID, toolID) => ({
            title: toolID ? decoder.content.title(sessionID, toolID) : undefined,
            prefix: decoder.content.prefix(sessionID),
          }),
        })
        await trace.step("observation", () => live.interactions!.restore(options.observedApprovals ?? []))
        agents.bind(session.id)
        await trace.step("observation", () => agents.ready)
        if (options.resume) await trace.step("observation", () => live.interactions!.reconcile(session!.id))
        if (live.closed) throw new Error("OpenCode disconnected during startup")
        const reported = openCodeReportedSettings(catalog, live.model)
        engine.patch(live, {
          status: "ready",
          connection: "connected",
          nativeId: session.id,
          nativePath: nativePath ?? await locateOpenCodeSession(stores, session.id, env).catch((error) => {
            hostWarn("opencode", "the new session's store record was not found", { conversation: live.state.id, error: errorText({ error }) })
            return undefined
          }),
          title: session.title ?? options.title,
          modes,
          currentMode: openCodeModeForAgent(agent, launchAccess),
          launchMode: accessModeId(launchAccess),
          commands: catalog.commands,
          ...reported,
        })
        api.watch.dispose()
        for (const server of refused) if (!delivery?.owns(server.name)) mark(live, live.mcp.failed(server.name, server.error))
        if (listed) mark(live, live.mcp.observe(listed.data))
        else readMcp(live)
        if (live.catalogGeneration !== loadedAt) refreshCatalog(live)
        hostLog("opencode", options.resume ? "resumed session" : fork ? "forked session" : "created session", {
          conversation: live.state.id, session: session.id, pid: api.info.pid, version: api.info.version,
          model: openCodeLaunchId(live.model), access: launchAccess, mcpServers: servers.length,
        })
        return live.state
      } catch (error) {
        stop(live)
        // One that outlives this stays for the next close; what the start reports is why it failed.
        await api.close().then(() => sessions.delete(live.state.id), () => undefined)
        throw error
      }
    }),
    async prompt(id, text, attachments, settings, dispatch) {
      const live = preparePrompt(dispatch, () => {
        const live = requireLive(id)
        if (live.state.status === "running" || live.turn) throw new TurnInProgressError("OpenCode")
        return live
      })
      if (text.trim() === "/compact" && attachments.length === 0) {
        handOff(dispatch, { kind: "submitted", source: "transport-call" })
        await startCompaction(live, randomUUID(), dispatch)
        return
      }
      // A catalog refresh in flight may replace the default model; the prompt goes on what it settles.
      if (live.catalogRefresh) await live.catalogRefresh
      const merged: SessionSettings = { ...live.state.settings, ...settings, options: { ...live.state.settings?.options, ...settings?.options } }
      const ref = preparePrompt(dispatch, () => openCodeRequestedModel(live.catalog, merged, live.model))
      if (!sameOpenCodeModel(live.model, ref)) {
        await preparePromptAsync(dispatch, () => providerCall(live.api.client.session.switchModel({ sessionID: live.root, model: ref })))
        selectModel(live, ref)
        live.modelFromDefault = false
      }
      const slash = preparePrompt(dispatch, () => {
        if (live.closed || live.turn) throw new Error("The session changed while preparing the prompt")
        return slashInvocation(text, live.catalog)
      })
      const said = preparePrompt(dispatch, () => openCodePrompt(slash ? slash.rest : text, attachments))
      const inboxId = slash?.kind === "command" ? undefined : messageIds.next()
      const turn: Turn = { kind: slash?.kind === "command" ? "command" : "prompt", inboxId, enqueued: false, delivered: false, dispatch }
      handOff(dispatch, { kind: "submitted", source: "transport-call", correlationId: inboxId })
      live.turn = turn
      live.providerTurnCause = undefined
      live.stopped.clear()
      live.stopNotices.clear()
      live.queuedNotices.clear()
      engine.patch(live, { status: "running", nativeRunId: inboxId, lastStop: undefined, error: undefined })
      engine.emitUpdate(live, { kind: "user", text })
      live.nativeStream?.prompted({ text, shown: dispatch.shown, shownAt: dispatch.shownAt, run: inboxId, attachments })
      try {
        if (slash?.kind === "command") {
          await providerCall(live.api.client.session.command({ sessionID: live.root, name: slash.name, ...said }))
          dispatch.report({ kind: "accepted", source: "native-response" })
        } else {
          const skill = slash?.kind === "skill" ? live.catalog.skills.get(slash.name) : undefined
          const inbox = await providerCall(live.api.client.session.prompt({ sessionID: live.root, id: inboxId, ...said,
            skills: skill ? [{ id: skill.id }] : undefined }))
          dispatch.report({ kind: "accepted", source: "native-response", referenceId: inbox.id })
        }
      } catch (error) {
        // A lost response is not a lost send. Native state decides; the host never resends.
        if (live.turn === turn && !turn.enqueued && !(await admitted(live, turn))) {
          live.turn = null
          engine.patch(live, { status: "failed", lastStop: "failed", error: errorText({ error }), failureEvidence: failureEvidenceOf({ error }) })
        }
        throw error
      }
    },
    async permission(id, requestId, response, dispatch) {
      const live = sessions.get(id)
      if (!live?.interactions || live.closed) {
        dispatch.report({ kind: "not-submitted", pending: false, reason: "request-ended" })
        return
      }
      await live.interactions.respond(requestId, response, dispatch)
    },
    steering: { ...OPENCODE_STEERING, async steer(id, input) {
      const live = sessions.get(id)
      const turn = live?.turn
      if (!live?.root || live.closed || live.state.status !== "running" || !turn || turn.kind === "compaction" || live.state.nativeRunId !== input.expectedRunId)
        return { kind: "not-accepted", reason: "The OpenCode turn has already changed" }
      await providerCall(live.api.client.session.prompt({ sessionID: live.root, id: messageIds.next(), ...openCodePrompt(input.text, input.attachments), delivery: "steer" }))
      live.nativeStream?.steered(input.text, input.shown)
      return { kind: "accepted" }
    } },
    async setMode(id, modeId) {
      const live = requireLive(id)
      if (!live.state.modes.some(mode => mode.id === modeId)) throw new Error(`OpenCode does not offer the mode "${modeId}" here`)
      const agent = openCodeAgentForMode(modeId, live.launchAccess)
      await providerCall(live.api.client.session.switchAgent({ sessionID: live.root, agent }))
      engine.patch(live, { currentMode: openCodeModeForAgent(agent, live.launchAccess) })
    },
    /** Stop ends the turn, its subagents, and every shell the conversation left running. */
    async cancel(id) {
      const live = requireLive(id)
      const turn = live.turn
      const end = () => {
        if (live.closed) return
        endBackground(live).catch(error =>
          hostWarn("opencode", "Background work was not ended", { conversation: live.state.id, error: errorText({ error }) }))
      }
      if (live.state.status !== "running" || !turn) {
        end()
        return
      }
      live.settling.push(end)
      turn.stopRequested = true
      let interrupted: boolean
      try {
        interrupted = (await providerCall(live.api.client.session.interrupt({ sessionID: live.root }))).interrupted
      } catch (error) {
        // An unacknowledged interrupt is not a stopped turn. End the server so
        // its exit marks the session disconnected before anything continues it.
        live.settling = live.settling.filter(settle => settle !== end)
        await endBackgroundWithinGrace(live)
        await live.api.kill("OpenCode did not confirm it stopped the turn")
        throw error
      }
      // No running execution: the item was still queued or already finished.
      if (!interrupted && live.turn === turn) {
        if (turn.inboxId && !turn.delivered)
          await providerCall(live.api.client.session.inbox.cancel({ sessionID: live.root, inboxID: turn.inboxId }).catch(() => {}))
        finish(live, { kind: "interrupted", reason: "user" })
      }
    },
    async close(id) {
      dependencies.writeHolds?.forget(id)
      starting.get(id)?.abort(new Error("OpenCode was closed during startup"))
      const server = unclosed.get(id)
      if (server) { await server(); unclosed.delete(id) }
      const live = sessions.get(id)
      if (!live) return
      if (!live.closed) {
        await endBackgroundWithinGrace(live)
        stop(live)
      }
      // Kept until its server is gone: a close that can't say so rejects, and the next one tries again.
      await live.api.close()
      if (sessions.get(id) === live) sessions.delete(id)
    },
    // A shared server left lingering for the next conversation ends with the host rather than outliving it.
    stop() {
      void dependencies.pool?.close().catch((error) => {
        hostWarn("opencode", "the shared servers did not all close", { error: errorText({ error }) })
      })
    },
  }
}
