import { usageLimitWait } from "@/state/usage-limit-wait"
import { clockText } from "@/state/request-recovery"
import { retryWords, waitsForReset } from "@mako/host/contracts/delivery-retry"
import { DIGEST_WAITS } from "@mako/host/contracts/children"
import { harnessLabel } from "@/lib/harness-label"
import { savedContinuation } from "@mako/host/contracts/turn-continuation"
import { draftText, rememberDraft, clearSubmittedDraft } from "@/state/drafts"
import { useThreads } from "@/state/threads"
import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ExitScene } from "@/components/ui/exit"
import { useExit } from "@/components/ui/exit-motion"
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  PencilIcon,
  XIcon,
  CornerDownRightIcon,
} from "lucide-react"
import { acp, activeAcp, activeLiveAcp, useAcp } from "@/state/acp"
import { promptDelivery, queuedNotThePerson, type PendingPrompt } from "@/state/prompt-delivery"
import { discardWaiting, editQueuedPrompt, sendWaitingNow, type QueueTarget } from "@/state/acp-queue"
import { parsePlanContext } from "@/lib/proposed-plan"
import { readMessage } from "@/lib/context/wire"
import { stripThreadReferenceAppendix } from "@/lib/thread-references"
import { parseAttachmentAppendix } from "@/lib/attachments"
import { stripSkillAppendix } from "@/lib/skill-references"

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
 * `onEdit`: where a queued message is edited instead of in its row (the phone's composer, which takes its words and
 * saves them in place); without it, the row opens its own field.
 */
export function PromptQueue({ onEdit }: { onEdit?: (request: PendingPrompt, body: string) => void } = {}) {
  const liveDelivery = useAcp(
    (state) => {
      const current = activeAcp(state)
      return current
        ? promptDelivery({
            ...current,
            session:
              current.kind === "live"
                ? current.session
                : { status: "starting" },
          }).queued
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
  const shown = expanded
    ? delivery.slice(page * 20, (page + 1) * 20)
    : delivery.slice(0, 2)
  return (
    <section
      ref={exit}
      aria-label="Queued messages"
      className="flex max-h-[min(240px,20dvh)] shrink-0 flex-col overflow-hidden rounded-none bg-raised/40"
    >
      <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-label text-faint">
        {waitsFor ? <ClockIcon className="size-3.5" /> : <CornerDownRightIcon className="size-3.5" />}
        <span className="min-w-0 truncate font-medium text-muted-foreground">{waitsFor ? `Waiting for ${waitsFor}` : "Up next"}</span>
        <span className="shrink-0 whitespace-nowrap">
          {delivery.length} {delivery.length === 1 ? "message" : "messages"}
        </span>
        <span className="ml-auto truncate" data-queue-when>
          {limit ? null : waitsFor
            ? "Runs there once it's back"
            : delivery[0] && "signIn" in delivery[0] && delivery[0].signIn
              ? "Sends after Resume"
              : delivery[0] && "folder" in delivery[0] && delivery[0].folder
                ? "Sends once its folder is back"
              : delivery[0] && "wake" in delivery[0] && delivery[0].wake
                ? `Sends at ${clockText(delivery[0].wake.at)}`
              : delivery[0]?.status === "held" && "retry" in delivery[0] && delivery[0].retry
                ? `Trying again at ${clockText(delivery[0].retry.at)}`
              : delivery[0]?.status === "held"
                ? "Paused"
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
  const words = request.waiting
    ? `${request.waiting.replace(/\.$/, "")}. It goes by itself${request.steering ? ", into the turn or after it" : ""}.`
    : request.steering ? "Steering into the running turn…" : "Sending…"
  return (
    <div className="mt-1 flex items-center gap-2 text-label text-faint" data-outbox={request.waiting ? "waiting" : request.steering ? "steering" : "sending"}>
      <span className="min-w-0 flex-1 truncate" title={words}>{words}</span>
      {request.waiting ? (
        <>
          <button type="button" data-outbox-action="send" className="pressable px-2 py-0.5 text-foreground hover:bg-fill-hover" onClick={() => void sendWaitingNow(conversation)}>
            Send now
          </button>
          <button type="button" data-outbox-action="remove" className="pressable px-2 py-0.5 hover:bg-fill-hover hover:text-foreground" onClick={() => discardWaiting(conversation, request.id)}>
            Remove
          </button>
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
  onEdit: ((request: PendingPrompt, body: string) => void) | undefined
}) {
  // The body must stay a prefix of the queued text: an edit is spliced onto
  // the appendices that follow it, so the placeholders a referenced
  // conversation left are kept here rather than restored to tokens.
  const wire = readMessage(request.text)
  const rawBody = wire.items.length
    ? wire.body
    : parsePlanContext(stripThreadReferenceAppendix(stripSkillAppendix(request.text))).body
  const parsedBody = wire.items.length ? rawBody : parseAttachmentAppendix(rawBody).body
  const body = request.text.startsWith(parsedBody) ? parsedBody : rawBody
  // Mako's words picking up a turn cut short are not the person's to read as theirs, or to edit.
  const continuation = savedContinuation(request.text) !== undefined
  // An agent's message or Mako's note waiting its turn reads as who wrote it, in a line; it isn't the person's to edit.
  const notThePerson = continuation ? undefined : queuedNotThePerson(request.text)
  const [editing, setEditing] = useState(false)
  const [editingSource, setEditingSource] = useState<PendingPrompt>()
  const editKey = `queue:${target.kind === "live" ? target.id : target.path}:${request.id}`
  const [draft, setDraft] = useState(() => draftText(editKey) || body)
  const editButton = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(false)
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus()
    wasEditing.current = editing
  }, [editing])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [waiting, setWaiting] = useState(false)
  const harness = useAcp((state) => activeLiveAcp(state)?.harness)
  const canSteer = useAcp(
    (state) =>
      target.kind === "live" &&
      activeLiveAcp(state)?.key === target.id &&
      acp.canSteer()
  )
  async function sendNow() {
    setBusy(true)
    setError(undefined)
    setWaiting(false)
    try {
      // Not taken now, it goes first by itself once this step ends: a note, never a dead end to press again.
      if (!(await acp.steerQueued(request.id))) setWaiting(true)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }
  async function change(kind: "edit" | "remove" | "pause" | "resume") {
    setBusy(true)
    setError(undefined)
    try {
      await editQueuedPrompt(
        target,
        editing && editingSource && (kind === "edit" || kind === "resume")
          ? editingSource
          : request,
        kind === "edit"
          ? {
              kind,
              text: draft + (editingSource ?? request).text.slice(body.length),
            }
          : { kind }
      )
      if (kind === "pause") {
        const saved = draftText(editKey) || body
        setDraft(saved)
        rememberDraft(editKey, saved)
        setEditingSource(request)
        setEditing(true)
      } else {
        clearSubmittedDraft(editKey, draft)
        setEditing(false)
        if (kind === "remove")
          window.dispatchEvent(new CustomEvent("mako:focus-composer"))
      }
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
    <div className="group/queued px-3 py-2">
      {editing ? (
        <div className="space-y-2">
          <textarea
            aria-label="Edit queued message"
            autoFocus
            value={draft}
            disabled={busy}
            onChange={(event) => {
              setDraft(event.target.value)
              rememberDraft(editKey, event.target.value)
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault()
                event.stopPropagation()
                if (!busy) void change("resume")
              }
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                if (!busy && draft.trim()) void change("edit")
              }
            }}
            rows={3}
            className="w-full resize-none bg-surface px-2 py-1.5 text-ui leading-relaxed text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
          <div className="flex items-center justify-end gap-2 text-label">
            <button
              type="button"
              disabled={busy}
              onClick={() => void change("resume")}
              className="pressable px-2 py-1 text-faint hover:bg-fill-hover hover:text-foreground"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || (!draft.trim() && !request.attachments.length)}
              onClick={() => void change("edit")}
              className="pressable flex items-center gap-1 bg-fill-selected px-2 py-1 text-foreground disabled:opacity-40"
            >
              <CheckIcon className="size-3" />
              Save message
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-2">
          <p className="line-clamp-2 min-w-0 flex-1 text-ui leading-relaxed whitespace-pre-wrap text-muted-foreground">
            {continuation ? "Continues the turn where it stopped" : notThePerson ?? (body || `${request.attachments.length} attachments`)}
          </p>
          <div className="flex shrink-0 items-center gap-0.5 text-faint">
            {request.status === "held" && !request.signIn && !limitWait ? <button type="button" data-queued-action="resume" aria-label={request.wake ? "Send this message now" : request.folder ? "Look for the folder again and send" : "Resume queued message"} disabled={busy} onClick={() => void change("resume")} className="pressable h-6 px-2 text-label text-foreground hover:bg-fill-hover disabled:opacity-40">{request.wake ? "Send now" : request.folder ? "Try now" : "Resume"}</button> : null}
            {canSteer ? (
              <button
                type="button"
                data-queued-action="steer"
                aria-label="Send now, into the running turn"
                title="Send now, into the running turn"
                disabled={!editable || busy}
                className="pressable grid size-6 place-items-center hover:bg-fill-hover hover:text-foreground disabled:opacity-30"
                onClick={() => void sendNow()}
              >
                <ArrowUpIcon className="size-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              data-queued-action="edit"
              aria-label="Edit queued message"
              title="Edit queued message"
              disabled={!editable || busy || continuation || notThePerson !== undefined}
              className="pressable grid size-6 place-items-center hover:bg-fill-hover hover:text-foreground disabled:opacity-30"
              ref={editButton}
              onClick={() => (onEdit ? onEdit(request, body) : void change("pause"))}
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
        </div>
      )}
      {request.status === "held" && !editing && !request.signIn && !limitWait ? (
        <p className="mt-1 text-label text-faint" data-queue-wake={request.wake?.at ?? request.retry?.at} data-queue-retry={request.retry?.cause}>
          {request.wake?.after === DIGEST_WAITS
            ? request.wake.since !== undefined
              ? "Your Fins' news, going when the rest finish or with your next message."
              : "Your Fins' news, going in a moment with whatever else they say."
            : request.folder
            ? "Waits for this Thread's folder, and sends by itself once it's back."
            : request.wake
            ? `Sends by itself at ${clockText(request.wake.at)}, when the usage limit resets`
            : request.retry
              ? `Sends again by itself${waitsForReset(request.retry) ? "" : ` at ${clockText(request.retry.at)}`}: ${retryWords(request.retry, harness ? harnessLabel(harness) : "the agent")}`
              : request.digest?.resting
                ? request.digest.nextTry === undefined ? "Your Fins' news, going with your next message." : `Your Fins' news, going with your next message or at ${clockText(request.digest.nextTry)}.`
              : request.editing
                ? "Held while you edit it. Nothing behind it goes until you save or resume it."
                : request.pause === "stop"
                  ? "Paused by Stop. Messages you send now go ahead of it; Resume sends it."
                  : "Paused when Mako stopped. Resume sends it, then what waits behind it."}
        </p>
      ) : null}
      {target.kind === "live" && !editable && !editing && !request.status ? (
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
