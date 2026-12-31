import { copyRefusals } from "@mako/host/contracts/copy-history"
import { separatePromptFiles } from "@mako/host/contracts/prompt-attachments"
import { cloudHold, holdCloud } from "./cloud-recovery"
import { CloudRecoveryError, hostInterruption, recoveryHold } from "@mako/host/contracts/host-connection"
import { updateLive } from "./acp-live"
import { cloudAccountStore } from "@/state/cloud-account"
import { cloudMovesStore, moveInFlight } from "@/state/cloud-moves"
import { continueTurnPrompt, type PendingPrompt } from "@/state/prompt-delivery"
import type { InterruptionReason } from "@/lib/types"
import type { QueuedPromptEdit } from "@mako/host/contracts/live-queue"
import { threadsStore } from "@/state/thread-store"
import { hydrateLive, readLive } from "@/state/live-recovery"
import { stagePrompt, removePendingPrompt } from "@/state/acp-pending"
import { prefsStore } from "@/state/prefs"
import { liveSettingsTarget, settingsForSend, settingsTargetKey } from "@/state/composer-settings"
import { revealWorkedProject } from "@/state/rail-projects"
import { getMako, hasBridge } from "@/lib/bridge"
import type { LiveActionInput, PromptAttachment } from "@/lib/types"
import { readLiveSnapshot } from "@/state/live-history"
import {
  acpStore,
  refreshingCopy,
  updateAcpConversation,
  type LiveAcpConversation,
} from "@/state/acp-state"
import { projectAcp } from "@/state/live-projection"
import { toast } from "sonner"
import { hostConnectionStore } from "@/state/host-connection"
import { interruptSendingDraft } from "./send-recovery"
import { pendingAccountSwitch } from "@/state/account-room"
import { modeSettled, refusedNarrowing } from "@/state/live-mode"
import { DeliveryWaitError, WAITING_FOR_MAKO, quietTimer, waitsFor, withinPatience } from "@/state/delivery-policy"
import { createHook, createStore } from "@/state/store"
import type { HeldWrite, HeldWriteEnd } from "@mako/host/contracts/held-writes"
import { beginDelivery, commandId, deliveryState, durableAttachments, hasMessageReceipt, messageRequestId, pendingMessages, refusedDelivery, retryRefusedDelivery, saveMessage, settleMessage, type OutboxCommand } from "@/state/message-outbox"

/** A conversation ID alone cannot authorize an unsent message after another sign-in or a change of owner. */
export function remoteDestination(id: string): string | undefined {
  const live = acpStore.get().conversations[id]
  if (live?.kind !== "live") return
  if (!live.elsewhere) return live.draftKey.startsWith("journal:") ? live.draftKey : undefined
  const state = cloudAccountStore.get().account?.state
  const sender = state?.status === "signed-in" ? [state.account.id, state.device.id] : undefined
  return JSON.stringify([sender, live.threadId, live.sessionId, live.elsewhere])
}

const CHANGED_DESTINATION = "The destination changed. Check the conversation before sending your message."

// The timer changes what the person sees. The durable record, set before the bridge is called, stays
// until a receipt or a definite refusal, even if the answer comes after the timer or this desk closes.
const dispatched = new Set<string>()
const preparing = new Map<string, string>()
async function dispatch<T>(id: string, requestId: string, kind: "prompt" | "steer", destination: string | undefined, files: PromptAttachment[], send: (prepared: PromptAttachment[]) => Promise<T>): Promise<T> {
  dispatched.add(requestId)
  const deliver = async () => {
    if (destination !== remoteDestination(id)) throw new Error(CHANGED_DESTINATION)
    // A restarted desk can resume transferring bytes. Only the following admission needs a receipt.
    // Only the host knows the current owner. A restored window can still be missing the account listing.
    if ((separatePromptFiles(files) || files.some(file => file.size === undefined)) &&
        files.every(file => file.path && file.data === undefined) && deliveryState(requestId) === "ready" && !cloudHold(id)) {
      const attempt = crypto.randomUUID()
      preparing.set(requestId, attempt)
      try {
        files = await getMako().preparePromptFiles(id, files, attempt)
      } catch (error) {
        if (!deliveryState(requestId)) throw new DeliveryWaitError()
        if (!deliveries.has(requestId) && error instanceof Error && !waitsFor(error)) {
          refusedDelivery(requestId, kind, true)
          markWaiting(id, requestId, "This message wasn’t sent")
          toast.error(error.message)
        }
        throw error
      } finally { preparing.delete(requestId) }
    }
    if (!await beginDelivery(requestId)) throw new DeliveryWaitError()
    if (destination !== remoteDestination(id)) throw new Error(CHANGED_DESTINATION)
    // An earlier command in the same lane, or a wake during mode selection, can have learned of a hold.
    if (cloudHold(id)) throw new CloudRecoveryError(false, id)
    if (!deliveries.has(requestId)) markWaiting(id, requestId, WAITING_FOR_MAKO)
    return send(files)
  }
  const answer = deliver().catch((error: Error) => {
    if (error instanceof DeliveryWaitError) throw error
    const held = holdCloud(id, { error }, true)
    if (held) {
      if (!held.unconfirmed) {
        refusedDelivery(requestId, kind, true)
        if (!deliveries.has(requestId)) markWaiting(id, requestId, held.message)
      }
      throw held
    }
    const waiting = waitsFor(error)
    if (waiting && !hostInterruption(error)?.unconfirmed) {
      refusedDelivery(requestId, kind)
      if (!deliveries.has(requestId)) {
        retryDelays.delete(id)
        markWaiting(id, requestId, waiting)
      }
    }
    throw error
  }).finally(() => {
    dispatched.delete(requestId)
    // If patience ran out, resume status checks only after the original bridge call has settled.
    if (!deliveries.has(requestId)) {
      retryDelays.delete(id)
      scheduleRecovery(id)
    }
  })
  return withinPatience(answer)
}

const deliveries = new Map<string, Promise<boolean>>()
const retries = new Map<string, ReturnType<typeof setTimeout>>()
const retryDelays = new Map<string, number>()
/** A waiting message is asked again after 1 s, then 2, 4, 8 and every 16 s: under its one id, so never twice. */
const FIRST_RETRY_MS = 1_000
const LAST_RETRY_MS = 16_000
/** A momentary refusal can clear quickly. Back off within the original two seconds instead of making forty calls. */
const STEER_DELAYS = [50, 100, 200, 400, 800] as const

function scheduleRecovery(id: string): void {
  if (retries.has(id) || cloudHold(id)) return
  const delay = retryDelays.get(id) ?? FIRST_RETRY_MS
  // Once a delivery is uncertain, check at 1, 2 and 4 seconds. Further evidence comes from an event,
  // reconnect or Check status. A sleeping machine should not wake forever for a missing receipt.
  const first = acpStore.get().conversations[id]?.pendingPrompts?.find(prompt => prompt.unconfirmed)
  if (first?.refused || (delay > 4_000 && first?.checking)) return
  retries.set(id, quietTimer(() => {
    retries.delete(id)
    void recoverPendingPrompts([id])
  }, delay))
  retryDelays.set(id, Math.min(delay * 2, LAST_RETRY_MS))
}

/** One conversation's messages reach the host one at a time, in the order the person sent them. */
const lanes = new Map<string, Promise<void>>()
function inLane<T>(conversation: string, run: () => Promise<T>): Promise<T> {
  const next = (lanes.get(conversation) ?? Promise.resolve()).then(run)
  const tail = next.then(() => undefined, () => undefined)
  lanes.set(conversation, tail)
  void tail.then(() => { if (lanes.get(conversation) === tail) lanes.delete(conversation) })
  return next
}

/** Marks a staged message as waiting in this device's outbox, `why`, for the next try (`scheduleRecovery`). */
function markWaiting(id: string, requestId: string, why: string): void {
  const state = deliveryState(requestId)
  if (!state) return
  const checking = state === "checking"
  updateAcpConversation(id, (current) => {
    const next = {
      ...current,
      pendingPrompts: current.pendingPrompts?.map((prompt) =>
        prompt.id === requestId ? { ...prompt, unconfirmed: true, checking, refused: state === "refused", waiting: why } : prompt
      ),
    }
    return { ...next, projection: projectAcp(next) }
  })
  updateLive(id, (conversation) => ({ ...conversation, sending: false, updatedAt: Date.now() }))
  scheduleRecovery(id)
}

/** Why a message can't go to the host yet before any try: Mako is away, or an earlier message of the conversation still waits. */
function holdsBack(id: string, requestId: string): string | undefined {
  if (hostConnectionStore.get().kind === "disconnected") return "Waiting for Mako to reconnect"
  const pending = acpStore.get().conversations[id]?.pendingPrompts ?? []
  const at = pending.findIndex((prompt) => prompt.id === requestId)
  return pending.slice(0, at < 0 ? pending.length : at).some((prompt) => prompt.unconfirmed) ? "Waiting behind an earlier message" : undefined
}

/**
 * A message to the conversation, after what it holds: drawn and kept in this device's outbox at once, then sent to the
 * host in order. Answers false only when the host refused it for good; a host that's away, slow or busy keeps it waiting
 * (`waitsFor`), and it goes by itself, under its one ID, once the host can take it.
 */
export function sendTo(
  id: string, text: string, attachments: PromptAttachment[] = [],
  requestId: string = messageRequestId(attachments), bindingId?: string, intent?: "queue" | "live"
): Promise<boolean> {
  if (cloudHold(id)) return Promise.resolve(false)
  // A switch may be waiting on its host or its binding event. A refused move keeps the draft here.
  const moving = pendingAccountSwitch(id)
  if (moving) return moving.then((taken) => taken && sendTo(id, text, attachments, requestId, bindingId, intent))
  const existing = deliveries.get(requestId)
  if (existing) return existing
  if (dispatched.has(requestId) || deliveryState(requestId) === "checking") return Promise.resolve(true)
  const current = acpStore.get().conversations[id]
  if (current?.kind === "live" && refreshingCopy(current)) return Promise.resolve(false)
  if (current?.kind === "live") stagePrompt(id, { id: requestId, text, attachments: durableAttachments(attachments), bindingId })
  const destination = remoteDestination(id)
  const queueOnly = (intent ? intent === "queue" : current?.kind === "live" && !!current.copy) || undefined
  const delivery = inLane(id, () => attemptSend(id, text, attachments, requestId, bindingId, destination, queueOnly))
    .finally(() => deliveries.delete(requestId))
  deliveries.set(requestId, delivery)
  return delivery
}

async function attemptSend(
  id: string,
  text: string,
  attachments: PromptAttachment[],
  requestId: string,
  bindingId: string | undefined,
  destination: string | undefined,
  queueOnly?: true
): Promise<boolean> {
  const current = acpStore.get().conversations[id]
  if (!current || current.kind !== "live" || !hasBridge()) return false
  attachments = durableAttachments(attachments)
  revealWorkedProject(current.session.cwd)
  stagePrompt(id, { id: requestId, text, attachments, bindingId })
  updateAcpConversation(id, (conversation) => ({ ...conversation,
    pendingPrompts: conversation.pendingPrompts?.map((prompt) => prompt.id === requestId ? { ...prompt, steering: undefined } : prompt),
  }))
  updateLive(id, (conversation) => ({
    ...conversation,
    sending: true,
    updatedAt: Date.now(),
  }))
  try {
    const staged = acpStore.get().conversations[id]?.pendingPrompts?.find((prompt) => prompt.id === requestId)
    const target = liveSettingsTarget({ ...current, replyBindingId: bindingId ?? current.replyBindingId })
    // Only a deliberate picker change overrides the agent. Keep resends on their original receipt.
    const delegated = !bindingId && !current.replyBindingId && !current.elsewhere &&
      (current.control?.modelGrant || current.control?.modelDecision?.allow) &&
      !prefsStore.get().settingsOverrides[settingsTargetKey(target)]
    const tuning = staged?.delivery ? staged.delivery.tuning : delegated ? undefined : await settingsForSend(target)
    updateAcpConversation(id, (conversation) => ({ ...conversation,
      pendingPrompts: conversation.pendingPrompts?.map((prompt) => prompt.id === requestId ? { ...prompt, delivery: { tuning } } : prompt),
    }))
    if (destination !== remoteDestination(id)) throw new Error(CHANGED_DESTINATION)
    if (queueOnly && bindingId) throw new Error(CHANGED_DESTINATION)
    saveMessage({ kind: "prompt", destination, queueOnly, conversationId: id, requestId, text, attachments, bindingId, tuning })
    const held = holdsBack(id, requestId)
    if (held) {
      markWaiting(id, requestId, held)
      return true
    }
    // An access change on its way settles first: no turn starts under the level the person just left (`live-mode.ts`).
    const refusal = refusedNarrowing(id, await modeSettled(id))
    if (refusal) throw new Error(refusal)
    await dispatch(id, requestId, "prompt", destination, attachments, async prepared => {
      if (bindingId) await getMako().liveContinue(id, bindingId, requestId, text, prepared, tuning)
      else await getMako().livePrompt(id, requestId, text, prepared, tuning, queueOnly ? "queue" : undefined)
      settleMessage(requestId)
      updateAcpConversation(id, (conversation) => ({ ...conversation, pendingPrompts: conversation.pendingPrompts?.map((prompt) =>
        prompt.id === requestId ? { ...prompt, unconfirmed: false, checking: false, waiting: undefined } : prompt) }))
    })
    return true
  } catch (error) {
    const held = recoveryHold({ error })
    if (held && !held.unconfirmed && !current.pendingPrompts?.find(prompt => prompt.id === requestId)?.unconfirmed) {
      settleMessage(requestId)
      removePendingPrompt(id, requestId)
      updateLive(id, live => ({ ...live, sending: false }))
      return false
    }
    const waiting = held?.message ?? (error instanceof Error ? waitsFor(error) : undefined)
    if (waiting) {
      markWaiting(id, requestId, waiting)
      return true
    }
    const snapshot = await readLive(id, () => withinPatience(getMako().liveSnapshot(id)).catch(() => null))
    if (snapshot?.requests.some(request => request.id === requestId) ||
        snapshot?.control?.transfers.some(transfer => transfer.input.id === requestId)) {
      settleMessage(requestId)
      return true
    }
    // A restored message no longer has a composer to put its words and files back into.
    if (current.pendingPrompts?.some(prompt => prompt.id === requestId && prompt.unconfirmed)) {
      refusedDelivery(requestId, "prompt", true)
      markWaiting(id, requestId, "This message wasn’t sent")
      toast.error(error instanceof Error ? error.message : String(error))
      return true
    }
    settleMessage(requestId)
    removePendingPrompt(id, requestId)
    updateLive(id, (conversation) => ({
      ...conversation,
      sending: false,
      updatedAt: Date.now(),
    }))
    toast.error(error instanceof Error ? error.message : String(error))
    return false
  }
}

/**
 * The request a steer goes into: the running turn's, or the one starting (dispatching before its run answers, or
 * first in line while the session opens). The host holds a steer for a starting turn and gives it to the run once it
 * starts (`LiveActions.turnAt`), so a steer sent in that window is never turned into a later message.
 */
function steerableTurn(conversation: Pick<LiveAcpConversation, "session" | "requests">): string | undefined {
  const { status } = conversation.session
  if (status === "failed" || status === "closed") return undefined
  const running = conversation.requests?.find((request) => request.status === "dispatching")
  if (running) return running.id
  return status === "starting" ? conversation.requests?.find((request) => request.status === "queued")?.id : undefined
}

/**
 * Whether a steer has a turn to go into: one running (a turn its harness started itself has no request of Mako's, and
 * the host steers it all the same) or one starting (`steerableTurn`).
 */
export function takesSteer(conversation: Pick<LiveAcpConversation, "session" | "requests">): boolean {
  return conversation.session.status === "running" || steerableTurn(conversation) !== undefined
}

/** How a steer went: into the turn, refused (with why, when the person should hear it), or not known yet (with why). */
type Steered = "steered" | "held" | { refused: string | undefined } | { unknown: string }

/**
 * A message into the running turn, kept in the outbox under the composer's request ID like any send, which its action
 * takes, and drawn at once as steering: a page that dies mid-steer finds it there again, and never puts its words back
 * once the steer landed. With no turn to steer (it ended between the tap and now) or a steer the host refused before
 * the harness heard it, the words go as the next message under the same ID. The host takes one ID once, as a steer or
 * as a message, never both (`LiveConversations.submit`, `LiveActions.submit`). `interrupt` is the person's "interrupt
 * and send": the host stops the turn and the words start the next one.
 */
export function steerTo(id: string, text: string, attachments: PromptAttachment[] = [], requestId: string = messageRequestId(attachments), interrupt = false): Promise<boolean> {
  if (cloudHold(id)) return Promise.resolve(false)
  const existing = deliveries.get(requestId)
  if (existing) return existing
  if (dispatched.has(requestId) || deliveryState(requestId) === "checking") return Promise.resolve(true)
  const current = acpStore.get().conversations[id]
  if (current?.kind === "live") stagePrompt(id, { id: requestId, text, attachments: durableAttachments(attachments), steering: true })
  const destination = remoteDestination(id)
  const delivery = inLane(id, () => attemptSteer(id, text, attachments, requestId, destination, interrupt)).finally(() => deliveries.delete(requestId))
  deliveries.set(requestId, delivery)
  return delivery
}

async function attemptSteer(id: string, text: string, attachments: PromptAttachment[], requestId: string, destination: string | undefined, interrupt: boolean): Promise<boolean> {
  const current = acpStore.get().conversations[id]
  if (current?.kind !== "live" || !hasBridge()) return false
  attachments = durableAttachments(attachments)
  const turn = steerableTurn(current)
  if (!turn || destination !== remoteDestination(id)) return attemptSend(id, text, attachments, requestId, current.replyBindingId, destination)
  saveMessage({ kind: "steer", destination, conversationId: id, requestId, text, attachments })
  stagePrompt(id, { id: requestId, text, attachments, steering: true })
  const held = holdsBack(id, requestId)
  if (held) {
    markWaiting(id, requestId, held)
    return true
  }
  const input: Extract<LiveActionInput, { kind: "steer" }> = { kind: "steer", id: requestId, requestId: turn, text, attachments }
  if (interrupt) input.interrupt = true
  // As a message does: a steer some harnesses land by starting the next turn with it.
  const refusal = refusedNarrowing(id, await modeSettled(id))
  if (refusal) {
    settleMessage(requestId)
    removePendingPrompt(id, requestId)
    toast.error(refusal)
    return false
  }
  let steered = await steerOnce(id, input, destination)
  const by = Date.now() + 2_000
  for (const delay of STEER_DELAYS) {
    if (steered === "steered" || steered === "held" || !("busy" in steered) || Date.now() + delay > by) break
    await new Promise((resolve) => setTimeout(resolve, delay))
    const live = acpStore.get().conversations[id]
    if (live?.kind !== "live" || live.epoch !== current.epoch || steerableTurn(live) !== turn) break
    steered = await steerOnce(id, input, destination)
  }
  if (steered === "held" && current.pendingPrompts?.find(prompt => prompt.id === requestId)?.unconfirmed) {
    markWaiting(id, requestId, "This message wasn’t sent")
    return true
  }
  if (steered === "steered" || steered === "held") {
    settleMessage(requestId)
    // The turn shows its words now, as the host wrote them into it.
    removePendingPrompt(id, requestId)
    return steered === "steered"
  }
  // A missing reply stays a steer even if the turn ends before its receipt arrives.
  if ("unknown" in steered) {
    markWaiting(id, requestId, steered.unknown)
    return true
  }
  if (steered.refused) toast(steered.refused)
  return attemptSend(id, text, attachments, requestId, current.replyBindingId, destination)
}

async function steerOnce(id: string, input: Extract<LiveActionInput, { kind: "steer" }>, destination: string | undefined): Promise<Steered | { busy: string; refused: string | undefined }> {
  try {
    const action = await dispatch(id, input.id, "steer", destination, input.attachments, async attachments => {
      const result = await getMako().liveAction(id, { ...input, attachments })
      if (result.state.kind === "not-accepted") refusedDelivery(input.id, "steer")
      else if (result.state.kind !== "dispatching") {
        settleMessage(input.id)
        removePendingPrompt(id, input.id)
      }
      return result
    })
    if (action.state.kind === "dispatching") return { unknown: WAITING_FOR_MAKO }
    if (action.state.kind === "not-accepted") return { refused: action.state.reason }
    if (action.state.kind === "uncertain" || action.state.kind === "failed") toast.error(action.state.reason)
    return "steered"
  } catch (error) {
    const held = recoveryHold({ error })
    if (held) return held.unconfirmed ? { unknown: held.message } : "held"
    const reason = error instanceof Error ? error.message : String(error)
    const waiting = error instanceof Error ? waitsFor(error) : undefined
    // A known refusal has no receipt to look up. A slow RPC is still the only writer for its ID.
    if (waiting && BUSY_STEER.test(reason)) return { busy: waiting, refused: steerRefusal(reason) }
    if (waiting) return { unknown: waiting }
    const snapshot = await readLive(id, () => withinPatience(readLiveSnapshot(id)).catch(() => null))
    if (cloudHold(id)) return { unknown: WAITING_FOR_MAKO }
    const receipt = snapshot?.control?.actions?.find((action) => action.input.id === input.id)
    if (receipt) return receipt.state.kind === "not-accepted" ? { refused: receipt.state.reason } : "steered"
    // It came first as a message of its own: that is where its words went.
    if (snapshot?.requests.some((request) => request.id === input.id)) return "steered"
    return { refused: steerRefusal(reason) }
  }
}

/** A refusal that means the host is busy with another steer or a turn ending: tried again for a moment, then queued. */
const BUSY_STEER = /Resolve the previous provider action|Wait for this conversation to connect|is still ending the previous turn/i

/**
 * What the person hears of a steer the host refused before taking it, which then goes as the next message: nothing
 * when the turn it was for had just ended, as a message sent then would have gone the same way.
 */
function steerRefusal(reason: string): string | undefined {
  if (/no longer running|has not started yet/i.test(reason)) return undefined
  return `Mako couldn't steer your message into the running turn (${reason.replace(/[.\s]+$/, "")}), so it goes as the next message.`
}

/**
 * Pick up a turn that was cut short — by Mako's exit or by the provider's
 * own dropped connection. The provider kept the session; a short prompt asks
 * it to go on, through the same send as any other message, so it resumes
 * the session exactly as one typed would. It names the background work the
 * cut stopped, as the host recorded it on the turn (`Interruption.stopped`),
 * the same words Mako's own continuation uses. Only a turn that has stopped
 * is picked up: while one runs or a message waits to go, there is nothing to
 * continue, and the words would only queue behind it as if the person had
 * typed them, so nothing is sent.
 */
export function continueTurn(id: string, reason: InterruptionReason = "host-quit"): Promise<boolean> {
  if (moveInFlight(cloudMovesStore.get(), id)) return Promise.resolve(false)
  const conversation = acpStore.get().conversations[id]
  if (conversation?.kind === "live" && turnUnderWay(conversation)) return Promise.resolve(false)
  const cut = conversation?.requests?.findLast((request) => request.interruption?.reason === reason)
  return sendTo(id, continueTurnPrompt(reason, "person", cut?.interruption?.stopped))
}

/** A turn runs, or a message waits to go: a continuation would queue behind it rather than pick anything up. */
export function turnUnderWay(conversation: Pick<LiveAcpConversation, "session" | "requests" | "pendingPrompts">): boolean {
  return conversation.session.status === "running" || conversation.session.status === "starting" ||
    Boolean(conversation.requests?.some((request) => request.status === "dispatching" || request.status === "queued")) ||
    Boolean(conversation.pendingPrompts?.length)
}

/**
 * Send a failed message again at `at`: the host admits a new request with its
 * words and attachments, held until then (`LiveRequest.wake`), and the queue
 * shows it with its time. The failed record stays.
 */
export async function holdUntil(id: string, after: string, at: number): Promise<boolean> {
  if (!hasBridge()) return false
  try {
    await getMako().liveHoldUntil(id, crypto.randomUUID(), { after, at })
    return true
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error))
    return false
  }
}

/** A device can report an older snapshot after a move. Absence from that snapshot proves nothing.
 * A steer may become a prompt only after a refusal, never just because its old turn disappeared. */
export async function resumeMessage(command: Extract<OutboxCommand, { kind: "steer" | "prompt" }>): Promise<void> {
  const { conversationId: id, requestId, text, attachments } = command
  const current = acpStore.get().conversations[id]
  if (current?.kind !== "live" || dispatched.has(requestId) || deliveries.has(requestId)) return
  const delivery = deliveryState(requestId)
  if (!delivery) return
  if (command.destination !== remoteDestination(id)) {
    // Keep the words in the original outbox. Never show them to a different account or retry an uncertain send.
    if (delivery === "ready") refusedDelivery(requestId, command.kind, true)
    markWaiting(id, requestId, CHANGED_DESTINATION)
    return
  }
  const action = current.control?.actions?.find(each => each.input.id === requestId)
  if (hasMessageReceipt(current, requestId)) {
    settleMessage(requestId)
    removePendingPrompt(id, requestId)
    return
  }
  const steer = command.kind === "steer"
  stagePrompt(id, { id: requestId, text, attachments, unconfirmed: true, ...(steer
    ? { steering: true as const } : { bindingId: command.bindingId, delivery: { tuning: command.tuning } }) })
  if (delivery === "refused" || cloudHold(id)) {
    markWaiting(id, requestId, delivery === "refused" ? "This message wasn’t sent" : "This cloud Thread needs recovery")
  } else if (steer && action?.state.kind === "not-accepted") {
    refusedDelivery(requestId, "steer")
    await sendTo(id, text, attachments, requestId, current.replyBindingId)
  } else if (delivery === "checking" || action?.state.kind === "dispatching") {
    markWaiting(id, requestId, "Delivery hasn’t been confirmed")
  } else if (!steer && command.queueOnly && !current.copy) {
    refusedDelivery(requestId, "prompt", true)
    markWaiting(id, requestId, copyRefusals.returned)
  } else if (steer) await steerTo(id, text, attachments, requestId)
  else await sendTo(id, text, attachments, requestId, command.bindingId, command.queueOnly ? "queue" : "live")
}

/** Read each conversation once. Only messages known to be unsent can leave the outbox. */
export async function recoverPendingPrompts(ids?: string[], hydrated: ReadonlySet<string> = new Set()): Promise<void> {
  const conversations = Object.values(acpStore.get().conversations)
  for (const conversation of conversations) {
    if (conversation.kind !== "live" || (ids && !ids.includes(conversation.key))) continue
    const first = conversation.pendingPrompts?.find(prompt => prompt.unconfirmed)
    if (!first || first.refused || cloudHold(conversation.key)) continue
    if (dispatched.has(first.id)) continue
    if (!hydrated.has(conversation.key) && !await hydrateLive(conversation.key, true, false, false, "send")) {
      scheduleRecovery(conversation.key)
      continue
    }
    const waiting = new Set(acpStore.get().conversations[conversation.key]?.pendingPrompts?.filter(prompt => prompt.unconfirmed).map(prompt => prompt.id))
    for (const command of pendingMessages()) {
      if ((command.kind === "prompt" || command.kind === "steer") && command.conversationId === conversation.key && waiting.has(command.requestId))
        await resumeMessage(command)
    }
    if (acpStore.get().conversations[conversation.key]?.pendingPrompts?.some((prompt) => prompt.unconfirmed)) scheduleRecovery(conversation.key)
    else {
      clearTimeout(retries.get(conversation.key))
      retries.delete(conversation.key)
      retryDelays.delete(conversation.key)
    }
  }
}

/** Asks the host now for a conversation's waiting messages, in order, instead of at the next backoff. */
export function sendWaitingNow(conversation: string, requestId?: string): Promise<void> {
  if (cloudHold(conversation)) return Promise.resolve()
  if (requestId && deliveryState(requestId) === "refused") {
    const current = acpStore.get().conversations[conversation]
    if (current?.kind !== "live" || refreshingCopy(current) || current.readRefusal) return Promise.resolve()
    if (current.pendingPrompts?.some(each => each.id === requestId && each.refused)) {
      retryRefusedDelivery(requestId, !!current.copy)
      markWaiting(conversation, requestId, WAITING_FOR_MAKO)
    }
  }
  clearTimeout(retries.get(conversation))
  retries.delete(conversation)
  retryDelays.delete(conversation)
  return recoverPendingPrompts([conversation])
}

/**
 * Messages the host holds by their ids, after their answer was lost on the way to the device or cloud Thread that runs
 * them: it sends each again once the link there is back, through the host the first went to (`HeldWrites`). Its row
 * says so instead of "won't send this again", and dismissing it while it waits stops the host from sending it.
 */
const hostHeldStore = createStore<{ held: ReadonlyMap<string, MessageHeld> }>({ held: new Map() })
const useHostHeld = createHook(hostHeldStore)

/**
 * How the host holds a message: `waiting` for its device with no try on its way, when the person can dismiss it, or
 * `sending` it again, a try that may still land.
 */
export type MessageHeld = "waiting" | "sending"

/** Whether the host holds message `requestId` to send again once its device can be reached, and how (`MessageHeld`). */
export function useMessageHeld(requestId: string): MessageHeld | undefined {
  return useHostHeld((state) => state.held.get(requestId))
}

/**
 * The host's held writes changed (`held-writes`). A held message it settled is followed here: taken, still unknown, or
 * let go here (its Thread moved, or this Mac is under another account) after its first try may have reached its owner,
 * its receipt is read; refused before it was taken, its row says so and can go again. One the person dismissed is gone.
 */
export function heldMessagesChanged(held: readonly HeldWrite[], ended?: HeldWriteEnd): void {
  hostHeldStore.set({ held: new Map(held.flatMap((write) => write.kind === "message" ? [[write.requestId, write.waiting ? "waiting" : "sending"] as const] : [])) })
  if (ended?.kind !== "message") return
  if (ended.outcome === "taken" || ended.outcome === "unconfirmed" || ended.outcome === "dropped" ||
      (ended.outcome === "cancelled" && ended.perhapsTaken)) {
    void sendWaitingNow(ended.conversationId)
    return
  }
  const command = pendingMessages().find((each) => (each.kind === "prompt" || each.kind === "steer") && each.requestId === ended.requestId)
  if (!command) return
  // Dismissed while the window that sent it still waited for its own call (`discardWaiting`), and never sent.
  if (ended.outcome === "cancelled") {
    settleMessage(ended.requestId)
    removePendingPrompt(ended.conversationId, ended.requestId)
    return
  }
  refusedDelivery(ended.requestId, command.kind, true)
  markWaiting(ended.conversationId, ended.requestId, "This message wasn’t sent")
  toast.error(ended.reason)
}

/**
 * Takes a waiting message out of this device's outbox, between tries. A try the host never answered may still have
 * reached it: then the host's queue shows it, where it can be removed too. One the host holds goes only while it
 * waits for its device, since a try on its way may still land (`MessageHeld`).
 */
export function discardWaiting(conversation: string, requestId: string): boolean {
  const hostHeld = hostHeldStore.get().held.get(requestId)
  if (hostHeld === "sending") return false
  // Held by the host to go again: it stays unsent from here. Its first try may still have reached the owner.
  const cancel = () => void getMako().heldWrites({ kind: "message", conversationId: conversation, requestId }).then((held) => heldMessagesChanged(held), () => undefined)
  // Removing a preparing row prevents beginDelivery from taking it, even if the upload finishes later.
  const attempt = preparing.get(requestId)
  if ((deliveries.has(requestId) || dispatched.has(requestId)) && !(attempt && deliveryState(requestId) === "ready")) {
    if (!hostHeld) return false
    // This window's own call stays open while the host holds it (45 s on a desktop). The host stops sending it, and
    // its word on how it ended (`heldMessagesChanged`) removes the row or follows it by its receipt; until then it's
    // on its way.
    updateAcpConversation(conversation, (current) => {
      const next = { ...current, pendingPrompts: current.pendingPrompts?.map((prompt) =>
        prompt.id === requestId ? { ...prompt, waiting: undefined, checking: false } : prompt) }
      return { ...next, projection: projectAcp(next) }
    })
    cancel()
    return true
  }
  settleMessage(requestId)
  if (hostHeld) cancel()
  if (attempt) {
    // A cancelled upload can return the same boolean as acceptance. Preserve any recovery copy.
    interruptSendingDraft(requestId)
    // Removing the row is authoritative even if the local host has already gone away.
    void getMako().cancelPromptFiles(attempt).catch(() => undefined)
    updateLive(conversation, live => ({ ...live, sending: false }))
  }
  removePendingPrompt(conversation, requestId)
  // A receipt-only row may already have exhausted its automatic checks. Resume the rows behind it now.
  void sendWaitingNow(conversation)
  return true
}

/** Recover commands before their host receipt was acknowledged, including after reload. */
let restoring: Promise<void> | undefined
let restoreAgain = false
export function restorePendingMessages(hydrated?: string): Promise<void> {
  restoreAgain = true
  if (!restoring) restoring = (async () => {
    do {
      restoreAgain = false
      await restoreMessages(hydrated)
      hydrated = undefined
    } while (restoreAgain)
  })().finally(() => { restoring = undefined })
  return restoring
}
async function restoreMessages(hydrated?: string): Promise<void> {
  const reads = new Map<string, boolean>()
  if (hydrated) reads.set(hydrated, true)
  for (let command of pendingMessages()) {
    if (dispatched.has(commandId(command))) continue
    if (command.kind === "start") {
      const { restorePendingStart } = await import("@/state/acp-start")
      await restorePendingStart(command)
      continue
    }
    if (command.kind === "queued") {
      const resolved = pendingMessages().find((entry) => entry.kind === "prompt" && entry.requestId === commandId(command))
      if (!resolved || resolved.kind !== "prompt") { scheduleOutboxRecovery(); continue }
      command = resolved
    }
    const id = command.conversationId
    if (!reads.has(id)) reads.set(id, await hydrateLive(id, true, false, false, "send"))
    if (!reads.get(id) && !cloudHold(id)) { scheduleOutboxRecovery(); continue }
    await resumeMessage(command)
  }
}
let outboxRetry: ReturnType<typeof setTimeout> | undefined
function scheduleOutboxRecovery(): void {
  if (outboxRetry) return
  outboxRetry = setTimeout(() => { outboxRetry = undefined; void restorePendingMessages() }, 10_000)
}

export type QueueTarget =
  { kind: "live"; id: string } | { kind: "native"; path: string }

export async function editQueuedPrompt(
  target: QueueTarget,
  request: Pick<PendingPrompt, "id" | "text">,
  change: QueuedPromptEdit["change"],
  waiting?: true
): Promise<void> {
  const input = { requestId: request.id, expectedText: request.text, change }
  if (target.kind === "native") {
    const previous = threadsStore.get().nativeRequests
    const updated = await getMako().nativeEditQueued(input)
    if (threadsStore.get().nativeRequests === previous)
      threadsStore.set({ nativeRequests: updated })
  } else {
    const current = acpStore.get().conversations[target.id]
    const copy = current?.kind === "live" && current.copy
    if (waiting && !copy) throw new Error(copyRefusals.returned)
    await readLive(target.id, () => getMako().liveEditQueued(target.id, input, copy ? "queue" : undefined))
  }
}
