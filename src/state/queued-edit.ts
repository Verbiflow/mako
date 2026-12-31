import { createHook, createStore } from "@/state/store"
import { draftsStore, rememberDraft, replaceDraftPlans, useDrafts, type QueuedEditRecord } from "@/state/drafts"
import { editQueuedPrompt, type QueueTarget } from "@/state/acp-queue"
import { acpStore, useAcp } from "@/state/acp-state"
import { readBackLive } from "@/state/live-recovery"
import { threadsStore, useThreads } from "@/state/thread-store"
import { getMako, hasBridge } from "@/lib/bridge"
import type { LiveRequest, PromptAttachment } from "@/lib/types"
import type { NativeRequest } from "@mako/host/contracts/native-requests"
import { useMemo } from "react"
import { causeText } from "@/lib/mend"
import { parsePlanContext } from "@/lib/proposed-plan"
import { readMessage } from "@/lib/context/wire"
import { stripThreadReferenceAppendix } from "@/lib/thread-references"
import { parseAttachmentAppendix } from "@/lib/attachments"
import { stripSkillAppendix } from "@/lib/skill-references"

/**
 * A queued message edited in the composer, rather than in its row of the queue. The pencil pauses it on the host
 * (`editQueued` `pause`, `LiveRequest.editing`), so nothing sends it, nor anything queued behind it, while the person
 * changes it, whatever the turn does meanwhile; and it puts its words, files and chips in the composer under a draft
 * of their own (`queuedEditKey`). The composer's own draft waits under its key exactly as it was, and is back the
 * moment the edit ends. Save puts the new words in the message's place in the queue, which then goes on; Cancel
 * releases it as it was. The record is kept with the drafts, so another Thread opened mid-edit, or a reload, comes
 * back to the edit. Every device draws the queue from the host, so another one sees the message held for an edit.
 *
 * One composer edits one message at a time; the phone's and the desk's composers share this.
 */
export type QueuedEdit = QueuedEditRecord

/** The edit's own draft: its words and files, apart from the composer's. */
export function queuedEditKey(edit: Pick<QueuedEdit, "target" | "requestId">): string {
  return `queue-edit:${edit.target.kind === "live" ? edit.target.id : edit.target.path}:${edit.requestId}`
}

export function queuedEditOf(key: string): QueuedEdit | undefined {
  return draftsStore.get().queueEdits.find((edit) => edit.key === key)
}

/** The edit in the composer whose own draft is `key`, if one is under way. */
export function useQueuedEdit(key: string | undefined): QueuedEdit | undefined {
  return useDrafts((state) => (key === undefined ? undefined : state.queueEdits.find((edit) => edit.key === key)))
}

// A push can announce the hold before the pause answers. Reserve the composer across row remounts,
// but never restore an unanswered command as an acknowledged edit after a reload.
interface Transition {
  key: string
  target: QueueTarget
  requestId: string
  label: "Opening…" | "Canceling…"
}

const transitions = createStore<{ pending: Transition[] }>({ pending: [] })
const useTransitions = createHook(transitions)

function reserve(entry: Transition): () => void {
  transitions.set(({ pending }) => ({ pending: [...pending, entry] }))
  return () => transitions.set(({ pending }) => ({ pending: pending.filter(each => each !== entry) }))
}

export function useQueueEditLabel(target: QueueTarget, requestId: string) {
  const pending = useTransitions(state => state.pending.find(each => sameTarget(each.target, target)))
  const edit = useDrafts(state => state.queueEdits.find(each => sameTarget(each.target, target)))
  const current = pending ?? edit
  if (!current) return undefined
  return current.requestId === requestId ? pending?.label ?? "Editing" : "another"
}

function sameTarget(left: QueueTarget, right: QueueTarget): boolean {
  return left.kind === "live" ? right.kind === "live" && right.id === left.id : right.kind === "native" && right.path === left.path
}

function putEdit(edit: QueuedEdit): void {
  draftsStore.set((state) => ({ queueEdits: [...state.queueEdits.filter((each) => each.key !== edit.key), edit] }))
}

/** What this window last heard of the queue an edit is in: the live conversation's requests, or the native ones. */
interface HeardQueue {
  /** Undefined while the conversation isn't read. */
  live: readonly LiveRequest[] | undefined
  native: readonly NativeRequest[]
}

function heardQueue(target: QueueTarget): HeardQueue {
  return {
    live: target.kind === "live" ? acpStore.get().conversations[target.id]?.requests : undefined,
    native: threadsStore.get().nativeRequests,
  }
}

/** A message being edited, as the host holds it: `gone` once it left the queue, sent or removed. */
export interface HeldMessage {
  text: string
  displayText?: string
  attachments: PromptAttachment[]
  status: LiveRequest["status"] | NativeRequest["status"]
  editing?: boolean
  gone?: "sent" | "removed"
}

/** The message as the host holds it, from `heard`: undefined while its conversation isn't read. */
export function heldMessage(
  edit: Pick<QueuedEdit, "target" | "requestId">,
  heard = heardQueue(edit.target)
): HeldMessage | undefined {
  if (edit.target.kind === "live") {
    const request = heard.live?.find((each) => each.id === edit.requestId)
    if (!request) return undefined
    // Canceled because it went with another message's turn, or with its Thread to another machine, it was sent.
    const gone = request.status === "queued" || request.status === "held" ? undefined : request.status === "canceled" && !request.joinedInto && !request.carried ? "removed" : "sent"
    return { text: request.text, displayText: request.displayText, editing: request.editing, attachments: request.attachments, status: request.status, gone }
  }
  const path = edit.target.path
  const request = heard.native.find((each) => each.input.id === edit.requestId && each.input.path === path)
  if (!request) return undefined
  const gone = request.status === "queued" || request.status === "held" ? undefined : request.status === "dismissed" ? "removed" : "sent"
  return { text: request.input.text, attachments: request.input.attachments, status: request.status, gone }
}

/**
 * Where the message being edited stands now. `editing`: it waits for the edit, or this window can't say otherwise.
 * `sent` or `removed`: it left the queue before the save (another device sent or removed it, or it went before the
 * pause landed), so a save can only send the words as a new message. `changed`: another device saved its own edit
 * first, so a save puts these words over that one. A missing waiting ID leaves the draft in place.
 * Another device may have changed the ID or taken it while this editor was open.
 */
export type EditStanding = { kind: "missing" } | { kind: "editing" } | { kind: "sent" } | { kind: "removed" } | { kind: "changed"; text: string }

export function editStanding(edit: QueuedEdit, heard = heardQueue(edit.target)): EditStanding {
  const held = heldMessage(edit, heard)
  if (!held) return { kind: edit.waiting && heard.live ? "missing" : "editing" }
  if (held.gone) return { kind: edit.waiting ? "missing" : held.gone }
  return held.text === edit.expectedText ? { kind: "editing" } : { kind: "changed", text: held.text }
}

export function useEditStanding(edit: QueuedEdit | undefined): EditStanding | undefined {
  const live = useAcp((state) => (edit?.target.kind === "live" ? state.conversations[edit.target.id]?.requests : undefined))
  const native = useThreads((state) => state.nativeRequests)
  return useMemo(() => (edit ? editStanding(edit, { live, native }) : undefined), [edit, live, native])
}

/**
 * The pencil: the host holds the message for the edit, then the composer whose draft is `key` takes it. A message
 * that has started meanwhile can't be edited: the host refuses, and the composer stays as it was.
 */
export async function beginQueuedEdit(input: {
  key: string
  target: QueueTarget
  request: { id: string; text: string }
  caret?: number
}): Promise<void> {
  const { key, target, request, caret } = input
  const occupied = (edit: Transition | QueuedEdit) => edit.key === key || sameTarget(edit.target, target)
  if (transitions.get().pending.some(occupied) || draftsStore.get().queueEdits.some(occupied)) return
  const waiting = target.kind === "live" && acpStore.get().conversations[target.id]?.copy
  const requestId = request.id
  const held = heldMessage({ target, requestId })
  const release = reserve({ key, target, requestId, label: "Opening…" })
  try {
    await editQueuedPrompt(target, request, { kind: "pause" })
    putEdit({
      key, target, requestId, expectedText: request.text,
      ...(waiting && { waiting: true }),
      ...(held?.editing && { alreadyEditing: true }),
      ...(caret !== undefined && { caret }),
    })
  } finally {
    release()
  }
}

/** The composer put the message's words, files and chips in the edit's draft: a reload keeps what was changed since. */
export function markQueuedEditLoaded(key: string): void {
  const edit = queuedEditOf(key)
  if (edit && !edit.loaded) putEdit({ ...edit, loaded: true })
}

/**
 * The edit is over, saved or not: its draft goes, and the composer's own is back as it was. Its files are the
 * composer's to let go (`useAttachments`), since only it holds them.
 */
export function endQueuedEdit(key: string): QueuedEdit | undefined {
  const edit = queuedEditOf(key)
  if (!edit) return undefined
  const own = queuedEditKey(edit)
  rememberDraft(own, "")
  replaceDraftPlans(own, [])
  draftsStore.set((state) => ({ queueEdits: state.queueEdits.filter((each) => each.key !== key) }))
  return edit
}

/**
 * Cancel: the message goes as it was, from its place, and what waited behind it after it. One that left the queue
 * meanwhile has nothing to release.
 */
export async function cancelQueuedEdit(key: string): Promise<QueuedEdit | undefined> {
  const edit = queuedEditOf(key)
  if (!edit) return undefined
  const held = heldMessage(edit)
  // Opening an existing hold doesn't give Cancel permission to release it, or a later edit.
  if (edit.alreadyEditing || held?.status !== "held" || held.text !== edit.expectedText ||
      (edit.target.kind === "live" && !held.editing)) return endQueuedEdit(key)
  const release = reserve({ ...edit, label: "Canceling…" })
  endQueuedEdit(key)
  try {
    await editQueuedPrompt(edit.target, { id: edit.requestId, text: edit.expectedText }, { kind: "resume" }, edit.waiting)
  } catch (error) {
    console.warn(`A canceled queued edit didn't release its message ${JSON.stringify({ request: edit.requestId, error: causeText(error) })}`)
  } finally {
    release()
  }
  return edit
}

/**
 * Save: the new words, and the files the composer carries, in the message's place. `over` is the text another device
 * saved first, which the person chose to replace. Throws what the host said when it took none of it; the window's
 * reading of the conversation is fresh then, so `editStanding` says why.
 */
export async function saveQueuedEdit(edit: QueuedEdit, text: string, attachments: PromptAttachment[] | undefined, over?: string): Promise<void> {
  try {
    await editQueuedPrompt(edit.target, { id: edit.requestId, text: over ?? edit.expectedText }, { kind: "edit", text, ...(attachments && { attachments }) }, edit.waiting)
  } catch (error) {
    await readQueueAgain(edit.target)
    throw error
  }
}

/** The conversation's queue read again from the host, after it refused an edit on what this window last heard. */
async function readQueueAgain(target: QueueTarget): Promise<void> {
  if (!hasBridge()) return
  if (target.kind === "live") {
    await readBackLive(target.id)
    return
  }
  const requests = await getMako().nativeRequests().catch(() => undefined)
  if (requests) threadsStore.set({ nativeRequests: requests })
}

/**
 * The words of a queued message the person wrote, without what Mako appended to them (its files' list, the
 * conversations and skills it names, a plan's context): a prefix of the queued text, so an edit of the words alone is
 * spliced back onto what follows them, and a referenced conversation's placeholders are kept rather than restored to
 * tokens.
 */
export function queuedBody(text: string): string {
  const wire = readMessage(text)
  const rawBody = wire.items.length
    ? wire.body
    : parsePlanContext(stripThreadReferenceAppendix(stripSkillAppendix(text))).body
  const parsedBody = wire.items.length ? rawBody : parseAttachmentAppendix(rawBody).body
  return text.startsWith(parsedBody) ? parsedBody : rawBody
}
