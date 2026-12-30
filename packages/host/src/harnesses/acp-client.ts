import { ReadModeFieldsSchema } from "../contracts/merged-tools.js"
import type { Client, CreateElicitationRequest, CreateElicitationResponse, RequestPermissionRequest, SessionNotification } from "@agentclientprotocol/sdk"
import { manualCompaction } from "@mako/sessions/events"
import { z } from "zod"
import { heavy } from "../base/heavy-packages.js"
import { hostLog } from "../base/host-log.js"
import { objectValue } from "../base/json-values.js"
import { accessTierOfModeId, type AccessTier } from "../contracts/access.js"
import { BUILD_WAIT_MOST_MS } from "../contracts/build-gate.js"
import type { NativeApprovalIdentity } from "../contracts/approval-response.js"
import type { JsonObject } from "../contracts/json.js"
import type { NativeNotice } from "../contracts/native-activity.js"
import { deliverDecoded } from "../contracts/native-decoding.js"
import { providerTextEvidence } from "../contracts/provider-failure.js"
import type { LiveInputQuestion, LivePermissionRequest, LivePermissionResponse, LiveSessionState } from "../contracts/providers-acp.js"
import { acpAnsweredRequest, acpNativeModes, readOnlyMakoOption } from "./acp-access.js"
import { compactionOutcome } from "./acp-compaction.js"
import { acpAnswer, type AcpDecoder, type AcpRecord } from "./acp-decoder.js"
import type { AcpEngineDependencies, AcpLive } from "./acp-live.js"
import { stagedReadOption } from "./acp-prompt.js"
import { midTurnMarker, TURN_CONTENT, type AcpApprovalObserver, type AcpBackgroundReport, type AcpNotificationDecoding, type AcpProviderTurnCause, type AcpStoredTurnEnd, type ProviderAcpSource } from "./acp-source.js"
import type { LossySessionUpdate, RefusedSessionUpdate } from "./acp-stream.js"
import { acpNotificationUsage, acpUsageReading } from "./acp-usage.js"
import { CALL_GATE_HOLD_MS } from "./call-gate.js"
import { adapters } from "./heavy.js"
import type { AdmittedStartOptions } from "./live-driver.js"
import type { LiveEngineApi } from "./live-engine.js"
import { lineOf, withFrame, type RecordedLine } from "./native-stream.js"
import { historyOnly, type UsageObservation } from "./session-usage.js"

/**
 * The client side of one ACP launch: what Mako answers the agent's requests with (permissions, its own methods,
 * elicitations) and how it takes the agent's notifications (session updates, extensions) into the conversation.
 * `startAcp` makes one per launch, before the connection, and hands its `client` to the connection.
 */

type AcpLiveEngine = LiveEngineApi<AcpLive>

/** What a launch's client reads and calls: the launch's own state and wire, and the engine's. */
export interface AcpClientContext {
  live: AcpLive
  source: ProviderAcpSource
  options: Pick<AdmittedStartOptions, "nativeCalls" | "nativeRouting" | "conversationTools" | "keptNotes">
  dependencies: Pick<AcpEngineDependencies, "writeHolds" | "builds" | "attachments" | "trustedLate" | "projectTrust">
  engine: AcpLiveEngine
  decoder: AcpDecoder
  /** Records a message on the launch's stream (`NativeStream.record`). */
  record(message: AcpRecord): RecordedLine | undefined
  approvals: AcpApprovalObserver | undefined
  /** Resolves with the session's id once it opens, or null when the launch ends first. */
  opened: Promise<string | null>
  /** Where the session is stored now. */
  located(): string | undefined
  /** Patches the session's state, settling what waits on the turn's end (the engine's `update`). */
  update(live: AcpLive, patch: Partial<LiveSessionState>): void
  observeNativeMode(id: string, nativeMode: string): void
  /** The SDK's refusal of a method the agent called that Mako doesn't answer. */
  methodNotFound(method: string): Error
}

export function acpClient(context: AcpClientContext) {
  const { live, source, options, dependencies, engine, decoder, record, approvals, opened, located, update, observeNativeMode, methodNotFound } = context
  const id = live.id
  const harness = live.harness
  // A state patch goes through `update`, which settles waiters once the turn ends.
  const sink = { ...engine.sink<never>(live, { effect: () => undefined }), patch: (patch: Partial<LiveSessionState>) => update(live, patch) }
  /**
   * An allowed command the agent asked about waits for a build slot before the answer lets it run: the ACP path for
   * an agent whose hooks don't reach Mako. One whose hooks did took the slot there, and passes here at once.
   */
  const allowed = async (params: RequestPermissionRequest, optionId: string) => {
    const line = acpShellLine(params.toolCall)
    if (line && params.options.find((option) => option.optionId === optionId)?.kind.startsWith("allow")) {
      const pass = await dependencies.builds?.enter(id, line, BUILD_WAIT_MOST_MS)
      if (pass?.kind === "refused") {
        // An answer to a permission carries no words: the agent hears only that this call was turned down.
        const rejected = params.options.find((option) => option.kind === "reject_once")
        return { outcome: rejected ? { outcome: "selected" as const, optionId: rejected.optionId } : { outcome: "cancelled" as const } }
      }
    }
    return { outcome: { outcome: "selected" as const, optionId } }
  }
  const client: Client = {
    async requestPermission(params: RequestPermissionRequest) {
      record({ request: "session/request_permission", params })
      const request: LivePermissionRequest = {
        id: `${id}-perm-${live.pendingPermissions.size}-${Date.now()}`,
        native: await approvals?.identify(params).catch(() => undefined),
        sessionId: id,
        ...decoder.permission(params, planReturnTier(live)).request,
      }
      // A read of a file Mako staged for the prompt, where the agent's own rules can't allow its folder (`stagedReads`).
      const staged = source.stagedReads ? stagedReadOption(dependencies.attachments, params.toolCall, params.options) : undefined
      if (staged !== undefined) {
        hostLog("acp", "allowed a read of a staged attachment", { harness, conversation: id })
        return { outcome: { outcome: "selected" as const, optionId: staged } }
      }
      // One of Mako's own tools that only reads, where the agent asks whatever its server lists (`asksReadOnlyTools`).
      const own = source.asksReadOnlyTools?.tool(params.toolCall, live.mcpServers.map((server) => server.name))
      const looked = readOnlyMakoOption(own, options.conversationTools?.readOnlyTool, params.options, ReadModeFieldsSchema.safeParse(params.toolCall.rawInput).data)
      if (looked !== undefined) {
        hostLog("acp", "allowed one of Mako's own read-only tools", { harness, conversation: id, tool: own ?? null })
        return { outcome: { outcome: "selected" as const, optionId: looked } }
      }
      // A tier Mako makes true by answering (`AcpAccessPolicy.answered`) approves the call it covers without a card.
      const approved = acpAnsweredRequest(source.access, live.state.currentMode, request, params.toolCall.toolCallId)
      if (approved !== undefined) {
        hostLog("acp", "approved a call the access level covers", { harness, conversation: id, mode: live.state.currentMode, tool: params.toolCall.kind ?? params.toolCall.title ?? null })
        return allowed(params, approved)
      }
      const response = await engine.ask(live, request)
      const chosen = response.kind === "choice" ? response.optionId : null
      if (chosen === null) return { outcome: { outcome: "cancelled" as const } }
      return allowed(params, chosen)
    },
    async extMethod(method: string, params: JsonObject) {
      // A call hook records nothing: it's Mako's, not the transcript's. It answers at once, but for a call that may
      // write, which waits for its turn's checkpoint where the turn holds writes.
      if (source.callHooks?.method === method && options.nativeCalls) {
        let answer = source.callHooks.answer(params, options.nativeCalls(), Boolean(options.nativeRouting))
        // A build waits for its slot before the checkpoint, so the checkpoint holds the workspace as it runs.
        const shell = source.callHooks.shell?.(params)
        if (shell && !shell.before) dependencies.builds?.ended(id, shell.command)
        else if (shell && answer.decision !== "deny") {
          const pass = await dependencies.builds?.enter(id, shell.command, BUILD_WAIT_MOST_MS)
          if (pass?.kind === "refused") answer = { decision: "deny", reason: pass.reason }
        }
        if (source.callHooks.writes?.holds(params, answer)) await dependencies.writeHolds?.beforeWrite(id, undefined, CALL_GATE_HOLD_MS)
        const kept = shell && !shell.before ? options.keptNotes?.() : undefined
        return kept ? source.callHooks.withWords?.(answer, kept) ?? answer : answer
      }
      const frame = record({ request: method, params })
      const vendor = decoder.request(method, params)
      // Grok asks about folder trust from a task it starts with the session, so the request can land before session/new's reply.
      const sessionId = live.sessionId ?? (vendor ? await opened : null)
      if (!vendor || vendor.sessionId !== sessionId) {
        engine.unknown(live, method, vendor ? "unreadable" : "unknown", params)
        throw methodNotFound(method)
      }
      withFrame(frame, () => engine.emitUpdates(live, vendor.updates))
      // Asked before the session opened: the person's answer stands for this process.
      if (vendor.trust && live.trustAnswer) return live.trustAnswer
      const response = await engine.ask(live, {
        id: `${id}-request-${live.pendingPermissions.size}-${Date.now()}`,
        sessionId: id,
        ...vendor.ask.request,
      })
      const answer = acpAnswer(vendor.ask, response)
      // Trusted on the agent's own card, its session goes on without the files it read only as it opened.
      if (vendor.trust && source.folderTrust?.granted(answer)) {
        dependencies.trustedLate?.(id)
        dependencies.projectTrust?.keep(live.cwd, harness)
      }
      return answer
    },
    async unstable_createElicitation(params: CreateElicitationRequest) {
      return requestElicitation(engine, live, params, approvals?.identifyElicitation?.(params))
    },
    async sessionUpdate(params: SessionNotification) {
      if (live.sessionId && params.sessionId !== live.sessionId) return
      // Before everything else: a side answer is neither transcript nor a turn the agent started.
      if (side?.chain?.(params)) {
        live.sideListener?.(params)
        record({ method: "session/update", params })
        return
      }
      return inOrder(() => {
        if (!awaitsStoredCause(params.update.sessionUpdate)) return takeUpdate(params)
        return (async () => {
          const cause = await stored!.unannounced().catch(() => undefined)
          if (cause && awaitsStoredCause(params.update.sessionUpdate)) {
            live.providerTurnCause = cause
            live.storedCause = true
          }
          takeUpdate(params)
        })()
      })
    },
    async extNotification(method: string, params: JsonObject) {
      live.stall?.progress()
      const frame = record({ method, params })
      const report = background?.extension?.(method, params)
      reportBackground(report)
      const observed = observeProviderTurn(method, params)
      const startup = mcpStartup?.decode(method, params)
      const native = startup ?? source.decodeNotification?.(method, params)
      const decoded = native && (startup || native.connectionWide) ? { ...native, sessionId: native.sessionId ?? live.sessionId ?? undefined } : native
      if (decoded) withFrame(frame, () => applyNotification(decoded, { method, params }))
      else if (!observed && !report) engine.unknown(live, method, "unknown", { method, params })
    },
  }
  /** Updates are taken in wire order: one waiting on the store holds those after it. */
  function inOrder(take: () => Promise<void> | void): Promise<void> | void {
    const next = live.ordering ? live.ordering.catch(() => undefined).then(take) : take()
    if (!next) return
    live.ordering = next
    void next.finally(() => { if (live.ordering === next) live.ordering = undefined }).catch(() => undefined)
    return next
  }
  /**
   * Output while no turn runs and none was announced, from an agent whose store says which run it came from
   * (`AcpStoredTurns`): it waits for the store to name the run's cause, so a run the agent started itself opens a turn.
   */
  function awaitsStoredCause(kind: string): boolean {
    return Boolean(stored && live.sessionId && TURN_CONTENT.has(kind) && live.providerTurnCause === undefined && live.heldCause === undefined &&
      !live.providerTurn && !live.compaction && (live.state.status === "ready" || live.state.status === "failed"))
  }
  /** The store says the turn the agent started itself ended: it settles, with what it spent. */
  function endStoredTurn(end: AcpStoredTurnEnd): void {
    live.storedEnd = undefined
    for (const tokens of end.spent) record({ observed: "spent", tokens })
    observeUsage(end.spent.map((tokens) => ({ kind: "spent" as const, tokens })))
    if (!live.providerTurn) return
    live.providerTurn = false
    if (live.state.status !== "running") return
    const nativePath = located()
    update(live, end.failure
      ? { status: "failed", lastStop: "failed", error: end.failure, failureEvidence: providerTextEvidence(end.failure), nativePath }
      : { status: "ready", nativePath, lastStop: end.interrupted ? "interrupted" : "completed" })
  }
  function takeUpdate(params: SessionNotification): void {
    // Recorded after what the host drew for it (a turn it opens, a marker), so a replay draws those first, as live did.
    let recorded = false
    try {
      live.stall?.progress()
      reportBackground(background?.sessionUpdate?.(params))
      announceProviderTurn(providerTurns?.updateCause?.(params))
      // Before the child filter: a subagent's reading is never transcript, and its spend is the conversation's.
      if (params.update.sessionUpdate === "usage_update") {
        const read = acpUsageReading(source, params.update)
        observeUsage(read.observations ?? [])
        return
      }
      if (live.agents?.observe(params) === "child") return
      // After the child filter: a child's call isn't the transcript's, so neither is what its output files say.
      live.liveFiles?.files.observe(params.update)
      followCalls(live, params.update)
      approvals?.observe?.(params)
      live.compaction?.observe(params.update)
      if (params.update.sessionUpdate === "config_option_update") {
        live.configOptions = params.update.configOptions
        const native = acpNativeModes(live.configOptions)
        if (native) observeNativeMode(id, native.currentModeId)
      }
      if (params.update.sessionUpdate === "current_mode_update") {
        observeNativeMode(id, params.update.currentModeId)
        return
      }
      if (params.update.sessionUpdate === "available_commands_update") {
        update(live, {
          commands: params.update.availableCommands.map((command) => ({
            name: command.name,
            description: command.description || undefined,
            hint: command.input?.hint ? String(command.input.hint) : undefined,
          })),
        })
        return
      }
      const cause = live.providerTurnCause ?? live.heldCause
      if (cause !== undefined && !live.compaction && TURN_CONTENT.has(params.update.sessionUpdate) &&
        (live.state.status === "ready" || live.state.status === "failed")) {
        live.providerTurn = true
        update(live, { status: "running", nativeRunId: undefined, error: undefined, lastStop: undefined })
        // The observer read the cause from several notifications and timed it by the host's clock, which a replay can't.
        const frame = live.stream?.prompted({ turn: cause })
        withFrame(frame, () => engine.emitUpdate(live, { kind: "provider-turn", ...cause }))
        live.providerTurnCause = undefined
        live.heldCause = undefined
        if (live.storedCause && stored) {
          live.storedEnd?.()
          live.storedEnd = stored.watch(endStoredTurn)
        }
        live.storedCause = undefined
      }
      // The agent saying it lost what runs its turns is no answer of the turn's: its end carries the turn on in a new process.
      const gone = params.update.sessionUpdate === "agent_message_chunk" && params.update.content.type === "text" && live.turn && !live.providerTurn
        ? source.agentGone?.(params.update.content.text) : undefined
      if (gone) live.agentGone = gone
      if (live.turn && !live.providerTurn && !live.compaction && TURN_CONTENT.has(params.update.sessionUpdate)) {
        live.turnReceipt?.()
        if (!gone) live.turnOutput = true
      }
      // The agent went on past what the person sent: it had it.
      if (TURN_CONTENT.has(params.update.sessionUpdate)) {
        live.waitingSteers = []
        for (const went of live.wentOn.splice(0)) went()
      }
      const frame = record({ method: "session/update", params })
      recorded = true
      const decoded = decoder.update(params, live.turn?.stopping === true)
      // The agent's reply says its turn failed, but its store, read as the turn ends, may say Mako carries it on
      // (`watchTurn`): the marker waits for that, so a turn that goes on by itself never shows it.
      const failure = live.turn && !live.providerTurn && live.turnWatch && params.update.sessionUpdate === "agent_message_chunk" &&
        params.update.content.type === "text" && source.agentMessage?.(params.update.content.text) !== undefined
      if (failure) (live.heldFailures ??= []).push(() => withFrame(frame, () => deliverDecoded(decoded, sink)))
      else withFrame(frame, () => deliverDecoded(decoded, sink))
    } finally {
      if (!recorded) record({ method: "session/update", params })
    }
  }
  /**
   * A notification for another session is not this conversation's; an unknown one is logged either way.
   * Notices said while the session is still opening (MCP servers failing to start) wait for its id.
   */
  function applyNotification(notified: AcpNotificationDecoding, raw?: JsonObject): void {
    // What of a child's spend this session counts is read before the notification is screened by session.
    const params = objectValue(raw?.["params"])
    const decoded = childSpend && params ? { ...notified, usage: childSpend.screen(params, notified.usage) } : notified
    const { sessionId, kind, notices, state, id: noticeId } = decoded
    if ((notices?.length || decoded.usage?.length) && !live.sessionId) {
      opening.push({ decoded, line: lineOf() })
      return
    }
    if (notices && sessionId !== live.sessionId) return
    if (notices === undefined && raw) {
      engine.unknown(live, kind, "unknown", raw)
      return
    }
    const marked = live.compaction ? notices?.map(asManualCompaction) : notices
    engine.observe(live, kind, marked, noticeId)
    if (notices && state) update(live, state)
    const observations = notices ? [...acpNotificationUsage(decoded), ...decoded.models ? live.models.relisted(decoded.models) : []] : []
    if (observations.length) observeUsage(observations)
    const outcome = live.compaction && notices ? compactionOutcome(notices, decoded.usage) : undefined
    if (outcome) live.compaction?.confirm(outcome)
  }
  /** Spend reported before the session opened is history `session/load` replays, already counted when it happened. */
  function observeUsage(observations: UsageObservation[]): void {
    if (!observations.length) return
    const usage = live.usage.observe(...live.sessionId ? observations : historyOnly(observations))
    if (usage) update(live, { usage })
  }
  /**
   * An update the SDK would have dropped. The provider's decoder reads a kind
   * of its own; anything else is logged, a malformed known kind under its own name.
   */
  function refusedUpdate({ params, kind, known }: RefusedSessionUpdate): void {
    const decoded = known ? undefined : source.decodeNotification?.("session/update", params)
    if (decoded) applyNotification(decoded, { method: "session/update", params })
    else engine.unknown(live, known ? `session/update/${kind}/invalid` : `session/update/${kind}`, known ? "unreadable" : "unknown", { method: "session/update", params })
  }
  /** The SDK kept this update but not all of it; each lost place is logged once. */
  function lossyUpdate({ params, kind, paths }: LossySessionUpdate): void {
    const mirrored = source.mirroredUpdateFields ?? []
    for (const path of paths) if (!mirrored.some((field) => path === field || path.startsWith(field + ".") || path.startsWith(field + "[")))
      engine.unknown(live, `session/update/${kind}/lost/${path}`, "unreadable", { method: "session/update", params })
  }
  const mcpStartup = source.mcpStartup?.()
  const childSpend = source.childSpend?.()
  const opening: { decoded: AcpNotificationDecoding; line: RecordedLine | undefined }[] = []
  const background = source.observeBackground?.()
  live.background = background
  const providerTurns = source.providerTurns?.()
  const stored = providerTurns?.stored
  const side = source.sideQuestions.kind === "native" ? source.sideQuestions : undefined
  function announceProviderTurn(cause: AcpProviderTurnCause | undefined): void {
    if (!cause || cause.sessionId !== live.sessionId) return
    const announced = { reason: cause.reason, ...cause.cause && { cause: cause.cause }, ...cause.body && { body: cause.body } }
    if (live.state.status !== "running") {
      live.providerTurnCause = announced
      return
    }
    if (cause.wakes) {
      live.heldCause = announced
      return
    }
    if (providerTurns?.midTurn !== "marker") return
    // Taken into the running turn, where saved history draws it. The observer timed it by the host's clock, which a replay can't.
    const marker = midTurnMarker(cause)
    const frame = live.stream?.drawn({ kind: "event", ...marker })
    withFrame(frame, () => engine.event(live, marker))
  }
  /** Whether the notification is one the provider-turn observer knows. */
  function observeProviderTurn(method: string, params: JsonObject): boolean {
    if (!providerTurns || !live.sessionId) return false
    const cause = providerTurns.cause?.(method, params)
    announceProviderTurn(cause)
    const ended = providerTurns.ended(method, params)
    if (ended?.sessionId !== live.sessionId) return Boolean(cause || ended)
    live.providerTurnCause = undefined
    if (!live.providerTurn) return true
    live.providerTurn = false
    if (live.state.status === "running")
      update(live, { status: "ready", nativePath: located(), lastStop: ended.interrupted ? "interrupted" : "completed" })
    return true
  }
  function reportBackground(report: AcpBackgroundReport | undefined): void {
    if (!report || !live.sessionId || report.sessionId !== live.sessionId) return
    for (const item of report.items ?? []) engine.emitAgent(live, item)
    if (report.running !== (live.state.backgroundTasks ?? 0))
      update(live, { backgroundTasks: report.running })
  }
  return { client, refusedUpdate, lossyUpdate, applyNotification, observeUsage, opening, stored, mcpStartup }
}

/** Follows which of the session's calls are open: started, and neither completed nor failed. */
function followCalls(live: Pick<AcpLive, "openCalls">, update: SessionNotification["update"]): void {
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return
  if (update.status === "completed" || update.status === "failed") live.openCalls.delete(update.toolCallId)
  else if (update.sessionUpdate === "tool_call" || update.status) live.openCalls.add(update.toolCallId)
}

/** A compaction that ends while one Mako asked for is pending is that one. */
function asManualCompaction(notice: NativeNotice): NativeNotice {
  return notice.kind === "event" ? { ...notice, event: manualCompaction(notice.event) } : notice
}

/** The tier of the mode Plan replaced, for an agent whose build option names the level it goes on at (`AcpPlanDecoder.approval`). */
function planReturnTier(live: Pick<AcpLive, "planReturn" | "state">): AccessTier | undefined {
  const mode = live.planReturn
  if (!mode) return undefined
  return live.state.modes.find((offered) => offered.id === mode)?.access ?? accessTierOfModeId(mode) ?? undefined
}

async function requestElicitation(
  engine: AcpLiveEngine,
  live: AcpLive,
  params: CreateElicitationRequest,
  native?: NativeApprovalIdentity
): Promise<CreateElicitationResponse> {
  const [{ CreateElicitationRequest: ElicitationRequest }, { elicitationContent, elicitationForm }] =
    await Promise.all([heavy.acpSdk.load("ACP elicitation"), adapters.acpElicitation.load("ACP elicitation")])
  if (!ElicitationRequest.isForm(params)) return { action: "cancel" }
  const form = elicitationForm(params.requestedSchema.properties ?? {}, new Set(params.requestedSchema.required ?? []))
  if (!form) return { action: "cancel" }
  const response = await askUser(engine, live, params.message, form.questions, native)
  if (response.kind !== "answers") return { action: "decline" }
  const content = elicitationContent(form.questions, response.answers, form.others)
  return content ? { action: "accept", content } : { action: "decline" }
}

/**
 * Put questions to the user on the conversation's question card and wait.
 * A closed session answers every open question with a dismissal.
 */
async function askUser(
  engine: AcpLiveEngine,
  live: AcpLive,
  title: string,
  questions: LiveInputQuestion[],
  native?: NativeApprovalIdentity
): Promise<LivePermissionResponse> {
  const requestId = `${live.id}-input-${live.pendingPermissions.size}-${Date.now()}`
  const request: LivePermissionRequest = {
    id: requestId,
    native,
    sessionId: live.id,
    title,
    options: [],
    questions,
  }
  return engine.ask(live, request)
}

/** What an `execute` call's input carries by ACP's convention: its command, as one line or its words. */
const ExecuteInput = z.lazy(() => z.object({ command: z.union([z.string(), z.array(z.string())]) }).loose())

/** The command an agent asks to run (`kind: "execute"`), as one line; undefined for any other call. */
function acpShellLine(toolCall: RequestPermissionRequest["toolCall"]): string | undefined {
  if (toolCall.kind !== "execute") return undefined
  const command = ExecuteInput.safeParse(toolCall.rawInput).data?.command
  return Array.isArray(command) ? command.join(" ") : command
}
