import { personNow } from "@/state/screen-origin"
import { useCloudHold } from "@/state/cloud-recovery"
import { usageLimitWait } from "@/state/usage-limit-wait"
import { clockText } from "@/state/request-recovery"
import { retryWords, waitsForReset } from "@mako/host/contracts/delivery-retry"
import { DIGEST_WAITS } from "@mako/host/contracts/children"
import { harnessLabel } from "@/lib/harness-label"
import { savedContinuation } from "@mako/host/contracts/turn-continuation"
import { queuedBody, useEditingHere, useEditingInQueue } from "@/state/queued-edit"
import { useThreads } from "@/state/threads"
import { useState, type ReactNode } from "react"
import { ExitScene } from "@/components/ui/exit"
import { useExit } from "@/components/ui/exit-motion"
import {
  ArrowUpIcon,
  ChevronDownIcon,
  ClockIcon,
  PencilIcon,
  XIcon,
  CornerDownRightIcon,
} from "lucide-react"
import { acp, activeAcp, activeLiveAcp, useAcp } from "@/state/acp"
import { queuedNotThePerson, queuedPrompts, type PendingPrompt } from "@/state/prompt-delivery"
import { discardWaiting, editQueuedPrompt, sendWaitingNow, useMessageHeld, type QueueTarget } from "@/state/acp-queue"

const EMPTY: PendingPrompt[] = []

/** A queued message's place in the list: arriving after the list was drawn, and leaving once it's sent or removed. */
function QueueSlot({ id, arrives, children }: { id: string; arrives: boolean; children: ReactNode }) {
  const exit = useExit<HTMLDivElement>(`queued:${id}`, { transcript: true })
  return (
    <div ref={exit} className={arrives ? "animate-enter" : undefined}>
      {children}
    </div>
  )
}

/**
 * `onEdit`: the pencil, which takes the message into the composer the queue sits over (`queued-edit.ts`), with its
 * words as the person wrote them (`queuedBody`). It answers once the message is held for the edit; what it throws is
 * said under the row.
 */
export function PromptQueue({ onEdit }: { onEdit: (request: PendingPrompt, body: string, target: QueueTarget) => Promise<void> }) {
  const liveDelivery = useAcp(
    (state) => {
      const current = activeAcp(state)
      return current
        ? queuedPrompts({
            ...current,
            session:
              current.kind === "live"
                ? current.session
                : { status: "starting" },
          })
        : EMPTY
    },
    (left, right) =>
      left.length === right.length &&
      left.every(
        (item, index) =>
          item.id === right[index]?.id &&
          item.text === right[index]?.text &&
          item.status === right[index]?.status &&
          item.signIn === right[index]?.signIn &&
          item.retry === right[index]?.retry &&
          item.waiting === right[index]?.waiting &&
          item.checking === right[index]?.checking &&
          item.steering === right[index]?.steering &&
          item.attachments === right[index]?.attachments
      )
  )
  const id = useAcp((state) => activeAcp(state)?.key)
  // Another device's conversation read from its copy: what's queued waits in the account for that device.
  const waitsFor = useAcp((state) => {
    const active = activeAcp(state)
    return active?.kind === "live" && active.copy ? (active.elsewhere ?? "its computer") : undefined
  })
  const livePath = useAcp((state) => activeAcp(state)?.threadPath)
  const viewingPath = useThreads(
    (state) => state.opening?.ref.path ?? state.viewing?.ref.path
  )
  const nativeDelivery = useThreads(
    (state) => {
      if (!viewingPath || viewingPath === livePath) return EMPTY
      const requests = state.nativeRequests.filter(
        (request) => request.input.path === viewingPath
      )
      const queued = requests
        .filter(
          (request) => request.status === "queued" || request.status === "held"
        )
        .map((request) => ({
          ...request.input,
          status:
            request.status === "held" ? ("held" as const) : ("queued" as const),
        }))
      return queued[0]?.status === "held" ||
        state.working[viewingPath] ||
        requests.some((request) => request.status === "dispatching")
        ? queued
        : queued.slice(1)
    },
    (left, right) =>
      left.length === right.length &&
      left.every(
        (item, index) =>
          item.id === right[index]?.id &&
          item.text === right[index]?.text &&
          item.status === right[index]?.status &&
          item.attachments === right[index]?.attachments
      )
  )
  const native = Boolean(viewingPath && viewingPath !== livePath)
  const listed = native ? nativeDelivery : liveDelivery
  const target: QueueTarget | null =
    native && viewingPath
      ? { kind: "native", path: viewingPath }
      : id
        ? { kind: "live", id }
        : null
  const accepted = useAcp((state) => activeLiveAcp(state)?.requests)
  const limit = native || waitsFor ? undefined : usageLimitWait(accepted ?? [])
  const delivery = limit?.request.continues?.auto ? listed.filter(request => request.id !== limit.request.id) : listed
  // The first held by the host for its device: the header says what the row does, why it waits.
  const firstHeld = useMessageHeld(delivery[0]?.id ?? "")
  const elsewhere = useAcp((state) => activeLiveAcp(state)?.elsewhere)
  const [expanded, setExpanded] = useState(false)
  const [pageIndex, setPageIndex] = useState(0)
  // What was queued when the list was first drawn stands; what's queued after it arrives (`animate-enter`).
  const [standing] = useState(() => new Set(delivery.map((request) => request.id)))
  // Sent or removed, a row leaves and the rest glide into its room; the last takes the queue with it (`exit.tsx`).
  // Another conversation's queue, or another page of this one, is another view: nothing leaves for it.
  const place = target ? (target.kind === "native" ? `native:${target.path}` : `live:${target.id}`) : undefined
  const exit = useExit<HTMLElement>(place && `queue:${place}`, { transcript: true, scene: place })
  if (!target || !delivery.length) return null
  const page = Math.min(
    pageIndex,
    Math.max(0, Math.ceil(delivery.length / 20) - 1)
  )
  const confirmed = waitsFor && delivery.every(request => request.status === "queued")
  const shown = expanded
    ? delivery.slice(page * 20, (page + 1) * 20)
    : delivery.slice(0, 2)
  return (
    <section
      ref={exit}
      aria-label="Queued messages"
      className="flex max-h-[min(240px,20dvh)] shrink-0 flex-col overflow-hidden raised-panel mb-2"
    >
      <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-label text-faint">
        {waitsFor ? <ClockIcon className="size-3.5" /> : <CornerDownRightIcon className="size-3.5" />}
        <span className="min-w-0 truncate font-medium text-muted-foreground">{confirmed ? `Waiting for ${waitsFor}` : waitsFor ? "Messages" : "Up next"}</span>
        <span className="shrink-0 whitespace-nowrap">
          {delivery.length} {delivery.length === 1 ? "message" : "messages"}
        </span>
        <span className="ml-auto truncate" data-queue-when>
          {limit ? null : waitsFor
            ? confirmed ? "Queued in your account" : undefined
            : delivery[0] && "signIn" in delivery[0] && delivery[0].signIn
              ? "Sends after Resume"
              : delivery[0] && "folder" in delivery[0] && delivery[0].folder
                ? "Sends once its folder is back"
              : delivery[0] && "wake" in delivery[0] && delivery[0].wake
                ? `Sends at ${clockText(delivery[0].wake.at)}`
              : delivery[0]?.status === "held" && "editing" in delivery[0] && delivery[0].editing
                ? "Waits for the edit"
              : delivery[0]?.status === "held" && "retry" in delivery[0] && delivery[0].retry
                ? `Trying again at ${clockText(delivery[0].retry.at)}`
              : delivery[0]?.status === "held"
                ? "Paused"
                : firstHeld
                  ? `Sends once ${elsewhere ?? "its device"} can be reached`
                : delivery[0] && "waiting" in delivery[0] && delivery[0].waiting
                  ? "Waiting for Mako"
                  : delivery[0] && "steering" in delivery[0] && delivery[0].steering
                    ? "Into this turn"
                    : "After this turn"}
        </span>
      </div>
      <div className="min-h-0 overflow-y-auto">
        <ExitScene scene={`${place}:${expanded ? page : "folded"}`}>
        {shown.map((request) => (
          <QueueSlot key={request.id} id={request.id} arrives={!standing.has(request.id)}>
            <QueueRow
              target={target}
              request={request}
              limitWait={request.id === limit?.request.id}
              onEdit={onEdit}
              editable={
                native ||
                Boolean(
                  accepted?.some(
                    (item) =>
                      item.id === request.id &&
                      (item.status === "queued" || item.status === "held")
                  )
                )
              }
            />
          </QueueSlot>
        ))}
        </ExitScene>
      </div>
      {expanded && delivery.length > 20 ? (
        <div className="flex items-center justify-between px-3 py-1 text-label text-faint">
          <button
            type="button"
            disabled={page === 0}
            className="pressable px-2 py-1 hover:bg-fill-hover disabled:opacity-30"
            onClick={() => setPageIndex(page - 1)}
          >
            Previous
          </button>
          <span>
            Messages {page * 20 + 1}–
            {Math.min((page + 1) * 20, delivery.length)} of {delivery.length}
          </span>
          <button
            type="button"
            disabled={(page + 1) * 20 >= delivery.length}
            className="pressable px-2 py-1 hover:bg-fill-hover disabled:opacity-30"
            onClick={() => setPageIndex(page + 1)}
          >
            Next
          </button>
        </div>
      ) : null}
      {delivery.length > 2 ? (
        <button
          type="button"
          className="pressable flex h-7 w-full items-center justify-center gap-1 text-label text-faint hover:bg-fill-hover hover:text-foreground"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDownIcon
            className={`size-3 ${expanded ? "rotate-180" : ""}`}
          />
          {expanded ? "Show less" : `Show ${delivery.length - 2} more`}
        </button>
      ) : null}
    </section>
  )
}

/**
 * Where a message this device hasn't handed to the host yet stands: steering into the running turn, on its way, or
 * waiting in the outbox and why, which it leaves by itself, in order, once the host can take it.
 */
function OutboxLine({ conversation, request }: { conversation: string; request: PendingPrompt }) {
  const held = useCloudHold(conversation)
  // Its answer was lost on the way, and the host sends it again, once, when the device that runs it can be reached. It
  // can be removed only while the host waits for that device: a try on its way may still land.
  const hostHeld = useMessageHeld(request.id)
  const elsewhere = useAcp((state) => activeLiveAcp(state)?.elsewhere)
  const words = request.refused ? "This message wasn’t sent." : hostHeld ? `On its way once ${elsewhere ?? "its device"} can be reached.` : held ? request.checking ? "Delivery hasn’t been confirmed" : "Waiting for recovery" : request.checking ? "Delivery hasn’t been confirmed. Mako won’t send this again." : request.waiting
    ? `${request.waiting.replace(/\.$/, "")}. It goes by itself${request.steering ? ", into the turn or after it" : ""}.`
    : request.steering ? "Steering into the running turn…" : "Sending…"
  return (
    <div className="mt-1 flex items-center gap-2 text-label text-faint" data-outbox={request.waiting ? "waiting" : request.steering ? "steering" : "sending"}>
      <span className="min-w-0 flex-1 truncate" title={words}>{words}</span>
      {request.waiting ? (
        <>
          {!held && !hostHeld && <button type="button" data-outbox-action="send" className="pressable px-2 py-0.5 text-foreground hover:bg-fill-hover" onClick={() => void sendWaitingNow(conversation, request.id)}>
            {request.checking ? "Check status" : "Send now"}
          </button>}
          {hostHeld !== "sending" && <button type="button" data-outbox-action="remove" className="pressable px-2 py-0.5 hover:bg-fill-hover hover:text-foreground" onClick={() => discardWaiting(conversation, request.id)}>
            {request.checking ? "Dismiss" : "Remove"}
          </button>}
        </>
      ) : null}
    </div>
  )
}

function QueueRow({
  target,
  request,
  editable,
  onEdit,
  limitWait,
}: {
  limitWait: boolean
  target: QueueTarget
  request: PendingPrompt
  editable: boolean
  onEdit: (request: PendingPrompt, body: string, target: QueueTarget) => Promise<void>
}) {
  const body = queuedBody(request.text)
  // Mako's words picking up a turn cut short are not the person's to read as theirs, or to edit.
  const continuation = savedContinuation(request.text) !== undefined
  // An agent's message or Mako's note waiting its turn reads as who wrote it, in a line; it isn't the person's to edit.
  const notThePerson = continuation ? undefined : queuedNotThePerson(request.text)
  // Being edited in this device's composer: the row stays where it is, marked, its actions the composer's now.
  const editingHere = useEditingHere(target, request.id)
  // Another of this queue's messages is: one edit at a time, so its words are never set aside for a second.
  const editingAnother = useEditingInQueue(target) && !editingHere
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [waiting, setWaiting] = useState(false)
  const harness = useAcp((state) => activeLiveAcp(state)?.harness)
  // The ↑ keeps its place whenever this queue's harness steers, and shows once a turn runs to take it: drawn only then,
  // it came as the turn was taken as running and moved the pencil and × over, under a pointer on its way to them.
  const steers = useAcp((state) => target.kind === "live" && activeLiveAcp(state)?.key === target.id && acp.steers())
  const canSteer = useAcp((state) => steers && activeLiveAcp(state)?.session.status === "running")
  async function sendNow() {
    setBusy(true)
    setError(undefined)
    setWaiting(false)
    try {
      // Not taken now, it goes first by itself once this step ends: a note, never a dead end to press again.
      if (!(await acp.steerQueued(personNow(), request.id))) setWaiting(true)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }
  async function change(kind: "remove" | "resume") {
    setBusy(true)
    setError(undefined)
    try {
      await editQueuedPrompt(target, request, { kind })
      if (kind === "remove") window.dispatchEvent(new CustomEvent("mako:focus-composer"))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }
  async function edit() {
    setBusy(true)
    setError(undefined)
    try {
      await onEdit(request, body, target)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    // Laid out as it is from its first frame, not as a turn of the transcript (`.contain-turn`): that stands at 120 px
    // until it's found on screen, so a queue of two messages came up 31 px too tall for a frame and the conversation
    // above, with its "Jump to latest", moved up and back under the pointer.
    <div className="group/queued px-3 py-2" data-queued-editing={editingHere ? "" : undefined}>
      <div className="flex items-start gap-2">
        <p className={`line-clamp-2 min-w-0 flex-1 text-ui leading-relaxed whitespace-pre-wrap ${editingHere ? "text-faint" : "text-muted-foreground"}`}>
          {continuation ? "Continues the turn where it stopped" : notThePerson ?? (body || `${request.attachments.length} attachments`)}
        </p>
        {editingHere ? (
          <span className="flex h-6 shrink-0 items-center gap-1 px-1 text-label text-sea" data-queued-edit-mark>
            <PencilIcon className="size-3" />
            Editing
          </span>
        ) : (
          <div className="flex shrink-0 items-center gap-0.5 text-faint">
            {request.status === "held" && !request.signIn && !limitWait ? <button type="button" data-queued-action="resume" aria-label={request.wake ? "Send this message now" : request.folder ? "Look for the folder again and send" : "Resume queued message"} disabled={busy} onClick={() => void change("resume")} className="pressable h-6 px-2 text-label text-foreground hover:bg-fill-hover disabled:opacity-40">{request.wake ? "Send now" : request.folder ? "Try now" : "Resume"}</button> : null}
            {steers ? (
              <button
                type="button"
                data-queued-action="steer"
                aria-label="Send now, into the running turn"
                aria-hidden={!canSteer || undefined}
                title="Send now, into the running turn"
                disabled={!canSteer || !editable || busy}
                className={`pressable grid size-6 place-items-center hover:bg-fill-hover hover:text-foreground disabled:opacity-30 ${canSteer ? "" : "invisible"}`}
                onClick={() => void sendNow()}
              >
                <ArrowUpIcon className="size-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              data-queued-action="edit"
              aria-label="Edit queued message"
              title={editingAnother ? "Save or cancel the message you're editing first" : "Edit queued message"}
              disabled={!editable || busy || editingAnother || continuation || notThePerson !== undefined}
              className="pressable grid size-6 place-items-center hover:bg-fill-hover hover:text-foreground disabled:opacity-30"
              onClick={() => void edit()}
            >
              <PencilIcon className="size-3" />
            </button>
            <button
              type="button"
              data-queued-action="remove"
              aria-label="Remove queued message"
              title="Remove queued message"
              disabled={!editable || busy}
              className="pressable grid size-6 place-items-center hover:bg-fill-hover hover:text-foreground disabled:opacity-30"
              onClick={() => void change("remove")}
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        )}
      </div>
      {request.status === "held" && !editingHere && !request.signIn && !limitWait ? (
        <p className="mt-1 text-label text-faint" data-queue-wake={request.wake?.at ?? request.retry?.at} data-queue-retry={request.retry?.cause}>
          {request.wake?.after === DIGEST_WAITS
            ? request.wake.since !== undefined
              ? "Your Fins' news, going when the rest finish or with your next message."
              : "Your Fins' news, going in a moment with whatever else they say."
            : request.folder
            ? "Sends by itself once its folder is back."
            : request.wake
            ? `Sends by itself at ${clockText(request.wake.at)}, when the usage limit resets`
            : request.retry
              ? `Sends again by itself${waitsForReset(request.retry) ? "" : ` at ${clockText(request.retry.at)}`}: ${retryWords(request.retry, harness ? harnessLabel(harness) : "the agent")}`
              : request.digest?.resting
                ? request.digest.nextTry === undefined ? "Your Fins' news, going with your next message." : `Your Fins' news, going with your next message or at ${clockText(request.digest.nextTry)}.`
              : request.editing
                ? "Being edited on another device. Nothing behind it goes until it's saved; Resume sends it as it was."
                : request.pause === "stop"
                  ? "Paused by Stop. Messages you send now go ahead of it; Resume sends it."
                  : "Paused when Mako stopped. Resume sends it, then what waits behind it."}
        </p>
      ) : null}
      {target.kind === "live" && !editable && !request.status ? (
        <OutboxLine conversation={target.id} request={request} />
      ) : null}
      {request.attachments.length ? (
        <p className="mt-1 truncate text-label text-faint">
          {request.attachments.map((attachment) => attachment.name).join(", ")}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-label text-destructive">
          {error}
        </p>
      ) : waiting ? (
        <p className="mt-1 text-label text-faint">Sends when this step finishes</p>
      ) : null}
    </div>
  )
}
