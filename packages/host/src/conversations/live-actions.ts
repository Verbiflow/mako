import { bindAttachments } from "./prompt-chips.js"
import { AdmissionRefusedError } from "../contracts/host-connection.js"
import { compactionRecovering } from "../contracts/conversation-control.js"
import type { LiveCompactions } from "./live-compactions.js"
import { isDeepStrictEqual } from "node:util"
import { retireQuestionsForInput } from "../contracts/live-questions.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import { createHash } from "node:crypto"
import {
  LiveActionInputSchema,
  LiveActionResultSchema,
  type LiveAction,
  type LiveActionInput,
  type LiveActionResult,
} from "../contracts/live-actions.js"
import {
  compactionAvailable,
  COMPACTION_CONFIRMATION_MS,
} from "../contracts/recovery.js"
import type { LiveAccess, Resident } from "./live-runtime.js"
import { errorMessage } from "../base/error-message.js"
import { HARNESS_TURN } from "../contracts/live-actions.js"
import { hostLog } from "../base/host-log.js"
import { stagedCall } from "../base/live-steps.js"
import { heldSubmission, STEER_LANDS_MS } from "../harnesses/index.js"

export type SteerInput = Extract<LiveActionInput, { kind: "steer" | "steer-queued" }>

/**
 * Who sends a steer, which decides how it lands. `person`: within `STEER_LANDS_MS`, by the harness's
 * `SteerCapability.landing`. `native`: as the harness takes it, for an agent's `agents_send` and a question's answer.
 */
export type SteerSender = "person" | "native"

/** Durable command receipts. A retry returns its receipt and never repeats a provider write. */
export class LiveActions {
  private readonly host: LiveAccess
  private readonly deadlines = new Map<string, ReturnType<typeof setTimeout>>()
  /** Stops the running turn `running` and sends the steer's words as the next message (`LiveConversations.steerByRestart`). */
  private readonly restart: (id: string, running: string, input: SteerInput) => SteerInput
  /**
   * The queued message goes next, first in line; `stop`: the turn its harness started by itself is stopped for it, as
   * a steer that restarts stops a Mako turn (`LiveConversations.steerHarnessTurn`).
   */
  private readonly harnessTurn: (id: string, queued: string, stop: boolean) => void
  private readonly compactions: () => LiveCompactions
  constructor(host: LiveAccess, restart: (id: string, running: string, input: SteerInput) => SteerInput, compactions: () => LiveCompactions, harnessTurn: (id: string, queued: string, stop: boolean) => void = () => {}) {
    this.compactions = compactions
    this.host = host
    this.restart = restart
    this.harnessTurn = harnessTurn
  }

  blocks(resident: Resident): boolean {
    const control = this.host.control(resident)
    const recovery = control.compactionRecovery
    const handingOff = recovery?.state.kind === "replace" && control.transfers.some(transfer =>
      transfer.state.kind === "queued" || transfer.state.kind === "preparing")
    return (compactionRecovering(recovery) && recovery.bindingId === control.activeBindingId && !handingOff) || (control.actions?.some(action =>
      action.state.kind === "dispatching" || (action.input.kind === "compact" && action.bindingId === control.activeBindingId && ["accepted", "uncertain"].includes(action.state.kind))) ?? false)
  }

  private provider(resident: Resident): string {
    const control = this.host.control(resident)
    return control.bindings.find((binding) => binding.id === control.activeBindingId)?.provider ?? ""
  }

  private state(
    resident: Resident,
    id: string,
    state: LiveAction["state"]
  ): LiveAction {
    const control = this.host.control(resident)
    const action = control.actions?.find((item) => item.input.id === id)
    if (!action) throw new Error("This provider action is unavailable")
    const updated = { ...action, state }
    const restoreQueue = state.kind === "not-accepted" && action.input.kind === "steer-queued" && action.queueStatus
      ? { id: action.input.queuedRequestId, status: action.queueStatus } : undefined
    if (state.kind !== "dispatching" && state.kind !== "accepted") {
      const key = `${resident.snapshot.session.id}:${id}`
      clearTimeout(this.deadlines.get(key))
      this.deadlines.delete(key)
    }
    resident.snapshot = {
      ...resident.snapshot,
      // Restore ownership and the refusal in the same journal transaction.
      requests: restoreQueue
        ? resident.snapshot.requests.map((request) => request.id === restoreQueue.id && request.status === "canceled"
          ? { ...request, status: restoreQueue.status } : request)
        : resident.snapshot.requests,
      control: {
        ...control,
        actions: control.actions?.map((item) =>
          item === action ? updated : item
        ),
      },
    }
    this.compactions().record(resident, updated)
    this.host.flush(resident)
    queueMicrotask(() => this.compactions().resume(resident))
    return updated
  }

  result(
    resident: Resident,
    bindingId: string,
    actionId: string,
    raw: LiveActionResult
  ): void {
    const action = this.host
      .control(resident)
      .actions?.find((item) => item.input.id === actionId)
    if (
      !action ||
      action.bindingId !== bindingId ||
      action.input.kind !== "compact" ||
      !["dispatching", "accepted", "uncertain"].includes(action.state.kind)
    )
      return
    const result = LiveActionResultSchema.parse(raw)
    this.state(resident, actionId, result)
  }

  stop(): void {
    for (const timer of this.deadlines.values()) clearTimeout(timer)
    this.deadlines.clear()
  }

  settle(resident: Resident, bindingId: string): void {
    const session = resident.snapshot.session
    const interrupted = session.connection === "disconnected" ||
      session.status === "failed" || session.status === "closed" ||
      /cancel|interrupt/i.test(session.lastStop ?? "")
    const steering = resident.driver?.steering
    const answering = session.connection !== "disconnected" && steering?.kind === "supported" && steering.answersOnEnd === true
    if (interrupted && !answering) {
      for (const action of this.host.control(resident).actions ?? []) {
        if (action.bindingId !== bindingId || action.input.kind === "compact" || action.state.kind !== "dispatching") continue
        // A provider may never answer a steer after its turn is cancelled.
        // Retain its unknown outcome and pause the queue; neither can remain
        // fictitious running work that prevents this host from shutting down.
        resident.snapshot = {
          ...resident.snapshot,
          requests: resident.snapshot.requests.map((request) =>
            request.status === "queued" ? { ...request, status: "held" } : request
          ),
        }
        this.state(resident, action.input.id, {
          kind: "uncertain",
          reason: "The turn ended before the provider confirmed this steering message. It will not be sent again automatically.",
        })
      }
    }
    // An idle session does not prove that a command has completed (Devin
    // acknowledges /compact before doing the work). Only its result can.
    if (
      resident.snapshot.session.status === "ready" &&
      resident.snapshot.session.connection === "connected"
    )
      return
    for (const action of this.host.control(resident).actions ?? []) {
      if (
        action.bindingId !== bindingId ||
        action.input.kind !== "compact" ||
        !["dispatching", "accepted", "uncertain"].includes(action.state.kind)
      )
        continue
      this.state(resident, action.input.id, {
        kind: "uncertain",
        reason:
          "Compaction ended without a confirmed completion. It will not be retried automatically.",
      })
    }
  }

  async acknowledge(id: string, actionId: string): Promise<void> {
    const resident = this.host.require(id)
    const action = this.host
      .control(resident)
      .actions?.find((item) => item.input.id === actionId)
    if (action?.state.kind === "acknowledged") return
    if (!action || action.state.kind !== "uncertain")
      throw new Error("This action does not need acknowledgement")
    const outcome = action.state
    const closesActive = action.input.kind === "compact" && action.bindingId === this.host.control(resident).activeBindingId
    if (closesActive) {
      const closing = this.host.close(id)
      // Closing advances the generation itself. A further change retires us.
      const generation = resident.generation
      await closing
      if (resident.generation !== generation)
        throw new Error("The action owner changed; reload its saved receipt before continuing")
      const current = this.host.control(resident).actions?.find(item => item.input.id === actionId)
      if (current?.state.kind === "acknowledged") return
      // A native result may arrive while the connection is closing.
      if (current?.state.kind !== "uncertain") return
    }
    const previous = resident.snapshot
    if (closesActive) {
      resident.snapshot = {
        ...resident.snapshot,
        session: {
          ...resident.snapshot.session,
          status: "ready",
          connection: "disconnected",
        },
      }
    }
    try {
      this.state(resident, actionId, {
        kind: "acknowledged",
        receipt: { at: Date.now(), outcome },
      })
    } catch (error) {
      resident.snapshot = previous
      this.host.storageFailed(resident, { error })
      throw error
    }
    this.host.drain(resident)
  }

  /** An action settled as it's taken, saved as its receipt. */
  private receipt(resident: Resident, action: LiveAction): LiveAction {
    const control = this.host.control(resident)
    action = { ...action, owner: { epoch: this.host.epoch, stop: this.host.stopMark(resident.snapshot.session.id) } }
    resident.snapshot = { ...resident.snapshot, control: { ...control, actions: [...(control.actions ?? []), action] } }
    this.compactions().record(resident, action)
    try {
      this.host.flush(resident)
    } catch (error) {
      this.host.storageFailed(resident, { error })
      throw error
    }
    return action
  }

  async submit(id: string, raw: LiveActionInput, sender: SteerSender = "native", recoveryId?: string): Promise<LiveAction> {
    const input = LiveActionInputSchema.parse(raw)
    const resident = this.host.require(id)
    const control = this.host.control(resident)
    const digest = createHash("sha256")
      .update(JSON.stringify(input))
      .digest("hex")
    const existing = control.actions?.find(
      (action) => action.input.id === input.id
    )
    if (existing) {
      if (existing.digest !== digest)
        throw new AdmissionRefusedError("This action ID was already used for different input")
      return existing
    }
    // A steer whose words already came as a message of their own, under the same ID (`LiveConversations.submit`).
    if (input.kind !== "compact" && resident.snapshot.requests.some((request) => request.id === input.id))
      throw new AdmissionRefusedError("This message was already sent after the turn.")
    if (input.kind === "compact" && !resident.driver && this.host.dependencies.driver(this.provider(resident))?.compaction?.kind === "supported") {
      await this.host.reopen(resident)
      if (!resident.driver)
        throw new AdmissionRefusedError(resident.snapshot.session.error ?? "This conversation could not reconnect to compact")
    }
    if (recoveryId) {
      const plan = this.host.control(resident).compactionRecovery
      if (input.kind !== "compact" || plan?.id !== recoveryId || plan.origin === "native" || plan.state.kind !== "retry" || plan.retryActionId !== input.id || plan.bindingId !== this.host.control(resident).activeBindingId)
        throw new AdmissionRefusedError("The compaction recovery no longer owns this retry")
    }
    const driver = resident.driver
    if (
      !driver ||
      resident.opening ||
      resident.closing ||
      resident.transferring ||
      resident.rewinding ||
      // Only a capture still reading the live files: a closing checkpoint's publication runs beside the next turn,
      // which the person steers as any.
      resident.checkpointReading ||
      resident.storageFault
    )
      throw new AdmissionRefusedError(
        "Wait for this conversation to connect and finish its pending operation"
      )
    if (
      (!recoveryId && this.blocks(resident)) ||
      control.actions?.some(
        (action) =>
          action.state.kind === "dispatching" ||
          // A steer whose outcome is unknown says so on its own notice; it doesn't hold the person's next message.
          (action.state.kind === "uncertain" && (input.kind === "compact" || action.input.kind === "compact"))
      )
    )
      throw new AdmissionRefusedError(
        "Resolve the previous provider action before sending another"
      )
    if ((control.actions?.length ?? 0) >= 2000)
      throw new AdmissionRefusedError(
        "This conversation has reached its provider-action limit. Continue in a new fork."
      )
    const bindingId = control.activeBindingId
    let perform: () => Promise<LiveAction["state"]>
    let retained = input
    let queued: LiveRequest | undefined
    // Set once a steer that went unconfirmed went as the next message instead: its words aren't in the turn.
    let restarted = false
    if (input.kind !== "compact") {
      const steering = driver.steering
      const request = resident.snapshot.requests.find(
        (item) => item.id === input.requestId && item.status === "dispatching"
      )
      if (input.kind === "steer-queued") {
        queued = resident.snapshot.requests.find((item) => item.id === input.queuedRequestId)
        if (!queued || (queued.status !== "queued" && queued.status !== "held"))
          throw new AdmissionRefusedError("This queued message is no longer available for steering")
        if (queued.targetBindingId && queued.targetBindingId !== bindingId)
          throw new AdmissionRefusedError("This queued message belongs to a different agent session")
        if (queued.text !== input.text || !isDeepStrictEqual(queued.attachments, input.attachments))
          throw new AdmissionRefusedError("This queued message changed. Review it before steering")
      }
      // A turn its harness started by itself has no Mako message running: "send now" goes into it all the same.
      if (input.kind === "steer-queued" && input.requestId === HARNESS_TURN) {
        const ownTurn = resident.snapshot.session.status === "running" && !resident.snapshot.requests.some((item) => item.status === "dispatching")
        const landing = steering.kind === "supported" ? (sender === "person" ? steering.landing ?? "native" : "native") : undefined
        const runId = resident.snapshot.session.nativeRunId
        if (ownTurn && landing === "restart") {
          this.harnessTurn(id, input.queuedRequestId, true)
          hostLog("live", "a queued message went next, the harness's own turn stopped for it", { conversation: id, provider: this.provider(resident) })
          return this.receipt(resident, { input, digest, bindingId, createdAt: Date.now(), sender, state: { kind: "accepted" } })
        }
        if (!ownTurn || landing !== "native" || !runId || steering.kind !== "supported") {
          // It can't go into the turn now: it goes first once the turn ends, by itself.
          this.harnessTurn(id, input.queuedRequestId, false)
          const why = !ownTurn ? "no turn is running" : landing === undefined ? "this harness can't steer a running turn" : "the harness's own turn names no run to steer"
          hostLog("live", "a queued message waits for the turn to end, first in line", { conversation: id, provider: this.provider(resident), why })
          return this.receipt(resident, { input, digest, bindingId, createdAt: Date.now(), sender, state: { kind: "not-accepted", reason: `Sends when this step finishes: ${why}.` } })
        }
      }
      if (steering.kind !== "supported")
        throw new AdmissionRefusedError(`This provider can't steer an active turn: ${steering.reason}`)
      const steer = steering.steer
      const harnessRun = input.kind === "steer-queued" && input.requestId === HARNESS_TURN ? resident.snapshot.session.nativeRunId : undefined
      if (harnessRun === undefined && (
        resident.snapshot.session.status !== "running" ||
        !request?.nativeRun ||
        request.nativeRun.bindingId !== bindingId
      ))
        throw new AdmissionRefusedError(
          "The selected turn is no longer running or has not started yet"
        )
      const landing = sender === "person" ? steering.landing ?? "native" : "native"
      const running = request?.id
      if (landing === "restart" && running) {
        // Its words go as a message of their own, which retains its attachments; the receipt is the retry's answer.
        const restartedInput = this.restart(id, running, input)
        hostLog("live", "a steer went as the next message, its turn stopped for it", { conversation: id, landing, provider: this.provider(resident) })
        return this.receipt(resident, { input: restartedInput, digest, bindingId, createdAt: Date.now(), sender, state: { kind: "accepted" } })
      }
      const expectedRunId = harnessRun ?? request?.nativeRun?.runId
      if (!expectedRunId) throw new AdmissionRefusedError("The selected turn is no longer running or has not started yet")
      // A queued steer uses the owner's exact request checked above. A fresh one must pass source validation.
      const attachments = queued?.attachments ?? this.host.retainAttachments(input.attachments, input.id)
      retained = { ...input, attachments }
      bindAttachments(retained, input.attachments)
      const { text, displayText } = retained
      const send = (files: SteerInput["attachments"]) => stagedCall(id, "driver.steer", () =>
        steer(bindingId, {
          id: input.id,
          expectedRunId,
          text,
          ...displayText !== undefined && displayText !== text && { shown: displayText },
          attachments: files,
        }))
      perform = async () => {
        // A steer is submitted as a message is. Preparation must finish before the landing timer starts.
        const held = heldSubmission(this.host.dependencies.writeHolds, driver.firstWrite?.submitRuns, bindingId, text)
        if (held) await held
        let files = attachments
        if (attachments.some(file => file.inlineImage)) {
          try {
            files = await this.host.driverAttachments(attachments)
          } catch (error) {
            return { kind: "not-accepted", reason: errorMessage({ error }) }
          }
          if (resident.driver !== driver || resident.snapshot.session.status !== "running" || this.host.stopMark(id) !== action.owner?.stop)
            return { kind: "not-accepted", reason: "The selected turn is no longer running" }
        }
        if (landing === "native") return send(files)
        const started = Date.now()
        const answer = send(files)
        let timer: ReturnType<typeof setTimeout> | undefined
        const answered = await Promise.race([answer, new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), STEER_LANDS_MS) })])
          .finally(() => clearTimeout(timer))
        if (answered) return answered
        // The harness still holds it: its answer comes when the stopped turn ends, and finds this receipt settled.
        answer.catch(() => {})
        const current = this.host.control(resident).actions?.find((item) => item.input.id === input.id)
        if (current?.state.kind !== "dispatching" || resident.snapshot.session.status !== "running" || !running) return await answer
        restarted = true
        this.restart(id, running, input)
        hostLog("live", "a steer went as the next message, its turn stopped for it", { conversation: id, landing, provider: this.provider(resident), heldMs: Date.now() - started })
        return { kind: "accepted" }
      }
    } else {
      if (
        input.requestId &&
        !resident.snapshot.requests.some(
          (request) =>
            request.id === input.requestId && request.status === "failed"
        )
      )
        throw new AdmissionRefusedError(
          "The failed message is no longer available for recovery"
        )
      const compact = driver.compaction
      if (compact?.kind !== "supported")
        throw new AdmissionRefusedError(
          compact?.reason ??
            "This provider does not support verified compaction"
        )
      if (
        !compactionAvailable(
          resident.snapshot.session,
          control.actions ?? [],
          resident.snapshot.requests.some(
            (request) =>
              (!recoveryId && request.status === "queued") || request.status === "dispatching"
          ),
          bindingId
        )
      )
        throw new AdmissionRefusedError(
          "Wait for the conversation and queued messages to finish before compacting"
        )
      perform = async () => {
        await compact.start(bindingId, input.id)
        return { kind: "accepted" }
      }
    }
    const action: LiveAction = {
      input: retained,
      digest,
      bindingId,
      createdAt: Date.now(),
      sender,
      owner: { epoch: this.host.epoch, stop: this.host.stopMark(id) },
      queueStatus: queued?.status === "queued" || queued?.status === "held" ? queued.status : undefined,
      state: { kind: "dispatching" },
    }
    const previous = resident.snapshot
    resident.snapshot = {
      ...previous,
      // The action takes ownership before the provider write. Keep the source
      // record, but make it ineligible for the normal queue drain.
      requests: queued ? previous.requests.map((item) => item.id === queued.id ? { ...item, status: "canceled" } : item) : previous.requests,
      control: { ...control, actions: [...(control.actions ?? []), action] },
    }
    try {
      this.host.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
    const generation = resident.generation
    let result: LiveAction["state"]
    if (input.kind === "compact") {
      const timer = setTimeout(() => {
        this.state(resident, input.id, {
          kind: "uncertain",
          reason:
            "The provider has not confirmed compaction after five minutes. Its confirmation still completes it; it will not be repeated automatically.",
        })
      }, COMPACTION_CONFIRMATION_MS)
      timer.unref?.()
      this.deadlines.set(`${resident.snapshot.session.id}:${input.id}`, timer)
    }
    try {
      result = await perform()
    } catch (error) {
      result = {
        kind: "uncertain",
        reason: `${errorMessage({ error })} This action will not be retried automatically.`,
      }
    }
    if (resident.generation !== generation)
      throw new Error("The action owner changed; reload its saved receipt before continuing")
    const current = this.host
      .control(resident)
      .actions?.find((item) => item.input.id === input.id)
    if (current?.state.kind !== "dispatching") return current ?? action
    if (result.kind === "accepted" && retained.kind !== "compact" && !restarted) {
      // A delayed acknowledgement cannot retire questions that arrived after
      // this input was sent. A question answer is not an ordinary follow-up.
      const id = retained.kind === "steer-queued" ? retained.queuedRequestId : retained.id
      const steered = resident.snapshot.requests.find((request) => request.id === id)
      if (!steered?.preserveQuestions) resident.snapshot = { ...resident.snapshot,
        control: retireQuestionsForInput(this.host.control(resident), retained.id, control.questions ?? []),
      }
      this.host.dependencies.agents?.()?.inputDelivered?.(resident.snapshot.session.id, { id, text: retained.text, ...steered?.actor && { actor: steered.actor }, ...steered?.preserveQuestions && { preserveQuestions: true } }, "steer")
      this.host.dependencies.steered?.(resident.snapshot.session.id, { ...steered?.actor && { actor: steered.actor } })
      resident.updates.push({
        kind: "user",
        at: Date.now(),
        requestId: retained.id,
        steeringFor: retained.requestId,
        text: retained.displayText ?? retained.text,
        attachments: retained.attachments.map((attachment) => ({
          type: "attachment",
          name: attachment.name,
          mimeType: attachment.mimeType,
          source: attachment.path
            ? { kind: "file", path: attachment.path }
            : { kind: "unavailable", reason: "Attachment bytes were not retained" },
        })),
      })
    }
    try {
      return this.state(resident, input.id, result)
    } catch (error) {
      this.host.storageFailed(resident, { error })
      throw error
    } finally {
      this.host.drain(resident)
    }
  }
}
