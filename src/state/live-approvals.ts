import { getMako } from "@/lib/bridge"
import { acpStore, agentAccess } from "@/state/acp-state"
import { latestPendingQuestion } from "@mako/host/contracts/live-questions"
import { readBackLive } from "@/state/live-recovery"
import { ANSWERED_DIFFERENTLY } from "@mako/host/contracts/approval-response"
import type { LivePermissionResponse } from "@mako/host/contracts/providers-acp"
import { toast } from "sonner"
import { createHook, createStore } from "@/state/store"
import type { HeldWrite, HeldWriteEnd } from "@mako/host/contracts/held-writes"
import { clientStorageScope } from "@/lib/client-storage-scope"

/**
 * Answers on their way, by the approval's or question's id: this window's own calls still out (`calling`), and every
 * answer its host is sending, from any window (`host`: sent, or held while the device that asked can't be reached, so
 * it goes once the link is back). The card says the answer is on its way rather than asking again.
 */
const sendingStore = createStore<{ calling: ReadonlySet<string>; host: ReadonlyMap<string, HeldWrite> }>({ calling: new Set(), host: new Map() })
const useSending = createHook(sendingStore)

/**
 * This window's own calls still out, by id: whether its host held the answer meanwhile (`held`), and how the host said
 * it ended (`ended`), if it has. A held answer's end is the host's word, not the call's: taken back, the call fails with
 * the host's "took your answer back", which isn't a failure to say.
 */
type Call = { conversationId: string; held?: true; ended?: HeldWriteEnd }
const calls = new Map<string, Call>()

/**
 * This window's answers whose own call ended before the host said how they ended (it timed out, or a held answer's
 * call failed), by id to their conversation: the host's word (`held-writes`) is said as it comes.
 */
const waited = new Map<string, string>()

/**
 * Every answer a window gave and hasn't said the end of yet, in the profile's storage as well, by id to when it was
 * given and its conversation: a window that starts after the app did (a quit, an update) takes up what the last one
 * waited for, and says how it ended, since the host that kept it may let it go as it starts. Whichever window says one
 * takes it out.
 */
const LEFT = "mako.answer-left."
const leftKey = (requestId: string) => LEFT + encodeURIComponent(clientStorageScope()) + "." + requestId

/**
 * How long a window's answer can take to reach its host. The call itself can be out far longer (each try waits five
 * minutes of silence, `callRuntime`), but the host lists an answer for another device from its first try until it ends
 * (`heldAnswers`), and answers one for this Mac at once: one given longer ago that the host doesn't list has no
 * window's call out for it. Its window said its end, holds it for the host's word, or is gone.
 */
const CALL_MS = 45_000

function leave(requestId: string, conversationId: string): void {
  try { globalThis.localStorage?.setItem(leftKey(requestId), `${Date.now()} ${conversationId}`) } catch { /* This window still says it. */ }
}

/** When an answer left in storage was given, and to which conversation (`leave`); nothing for what this build didn't write. */
function leftOf(stored: string | null): { at: number; conversationId: string } | undefined {
  const space = stored?.indexOf(" ") ?? -1
  const at = stored && space > 0 ? Number(stored.slice(0, space)) : Number.NaN
  return stored && Number.isSafeInteger(at) && space < stored.length - 1 ? { at, conversationId: stored.slice(space + 1) } : undefined
}

/** Whether this window says how `requestId`'s answer ended: no other window said it first. */
function claim(requestId: string): boolean {
  try {
    const storage = globalThis.localStorage
    if (!storage) return true
    const key = leftKey(requestId)
    if (storage.getItem(key) === null) return false
    storage.removeItem(key)
  } catch { /* Said here, as storage can't say otherwise. */ }
  return true
}

/**
 * What other windows left unsaid (`leave`), taken up as this window reads what its host holds: only answers given
 * longer ago than a call can be out, so none is another open window's still on its way, which that window says. One
 * given since is looked at again once it's that old (`sayLeft`): how long until then, if any is left.
 */
function takeUpLeft(): number | undefined {
  let next: number | undefined
  try {
    const storage = globalThis.localStorage
    if (!storage) return
    const prefix = LEFT + encodeURIComponent(clientStorageScope()) + "."
    for (let at = 0; at < storage.length; at++) {
      const key = storage.key(at)
      if (!key?.startsWith(prefix)) continue
      const requestId = key.slice(prefix.length)
      const left = calls.has(requestId) || waited.has(requestId) ? undefined : leftOf(storage.getItem(key))
      if (!left) continue
      const wait = left.at + CALL_MS - Date.now()
      if (wait <= 0) waited.set(requestId, left.conversationId)
      else next = Math.min(next ?? wait, wait)
    }
  } catch { /* Nothing to take up. */ }
  return next
}

/** The next look at what other windows left, while one given lately may yet be left with no window to say it. */
let lookAgain: ReturnType<typeof setTimeout> | undefined

/**
 * Answers the person took back in this window, by id to their conversation, while the host still has them. One whose
 * try was already on its way may land anyway, and the card would go from sending to answered with nothing said.
 */
const takingBack = new Map<string, string>()

/**
 * What a card says while its host holds the answer for the device that asked (`useAnswerHeld`): why it waits, by the
 * name of where the Thread runs (`elsewhere`) when the card has it.
 */
export function heldAnswerWords(elsewhere: string | undefined): string {
  return `Sending once ${elsewhere ?? "the device that asked"} can be reached.`
}

/** Whether an answer to `requestId` is on its way, from this window or another. */
export function answerSending(requestId: string): boolean {
  const { calling, host } = sendingStore.get()
  return calling.has(requestId) || host.has(requestId)
}

export function useAnswerSending(requestId: string): boolean {
  return useSending((state) => state.calling.has(requestId) || state.host.has(requestId))
}

/**
 * Whether the host holds `requestId`'s answer waiting for the device that asked, which the person can take back before
 * it goes. One whose try is on its way can't be: it may land. The window that gave it shows this as soon as the host
 * says so, though its own call is still out: that call ends with the host's word.
 */
export function useAnswerHeld(requestId: string): boolean {
  return useSending((state) => !!state.host.get(requestId)?.waiting)
}

function calling(requestId: string, on: boolean): void {
  sendingStore.set((state) => {
    if (state.calling.has(requestId) === on) return {}
    const ids = new Set(state.calling)
    if (on) ids.add(requestId)
    else ids.delete(requestId)
    return { calling: ids }
  })
}

function hostHolds(held: readonly HeldWrite[]): void {
  const of = new Map(held.flatMap((write) => write.kind === "answer" ? [[write.requestId, write] as const] : []))
  sendingStore.set({ host: of })
  for (const [requestId, call] of calls) if (of.get(requestId)?.conversationId === call.conversationId) call.held = true
  // A take-back the host no longer has ended: the end of one whose try was on its way comes with the list it leaves.
  for (const [requestId, conversationId] of takingBack) if (of.get(requestId)?.conversationId !== conversationId) takingBack.delete(requestId)
}

/**
 * The host's answers on their way changed (`held-writes`). One taken back here that landed anyway is said; one this
 * window's call is out for ends with that call; one this window stopped waiting for is said as it ended.
 */
export function heldAnswersChanged(held: readonly HeldWrite[], write?: HeldWriteEnd): void {
  const ended = write?.kind === "answer" ? write : undefined
  if (ended && ended.outcome === "taken" && takingBack.get(ended.requestId) === ended.conversationId)
    toast("Your answer was already sent", { description: "It reached the device that asked before you took it back." })
  hostHolds(held)
  if (!ended) return
  const call = calls.get(ended.requestId)
  if (call?.conversationId === ended.conversationId) call.ended = ended
  else if (waited.get(ended.requestId) === ended.conversationId) {
    waited.delete(ended.requestId)
    if (claim(ended.requestId)) void hostEnded(ended)
  }
}

/**
 * How the host said a held answer of this window's ended. Taken back here: the person did that themselves, and the card
 * asks again, unless a try may have landed first: then it's read back, and said if it didn't. True when it was taken.
 */
function hostEnded(ended: HeldWriteEnd): Promise<boolean> {
  if (ended.outcome === "cancelled" && !ended.perhapsTaken) return Promise.resolve(false)
  const reason = ended.outcome === "taken" ? undefined : "perhapsTaken" in ended && ended.perhapsTaken ? `${ended.reason} It may have reached its device before the link dropped.` : ended.reason
  return settled(ended.conversationId, ended.requestId, reason)
}

/**
 * What the host is sending, read as this window starts, after each reconnect, and once an answer another window left
 * is old enough to take up. An answer this window stopped waiting for that the host no longer has ended while nobody
 * was listening (the host stopped, or settled it): read back, and asked again if it's still asked.
 */
export async function heldAnswersRead(held: readonly HeldWrite[]): Promise<void> {
  hostHolds(held)
  await sayLeft()
}

/** What this window waited for, or took up from others, that its host no longer has, as the host's list last said. */
async function sayLeft(): Promise<void> {
  const next = takeUpLeft()
  if (next !== undefined && lookAgain === undefined) lookAgain = setTimeout(() => {
    lookAgain = undefined
    void sayLeft()
  }, next)
  for (const [requestId, conversation] of waited) {
    if (sendingStore.get().host.has(requestId)) continue
    waited.delete(requestId)
    if (!claim(requestId)) continue
    await readBackLive(conversation)
    if (asking(conversation, requestId))
      toast.error("Your answer wasn't sent", { description: "The device that asked is still waiting for an answer." })
  }
}

/** Takes back an answer the host holds, before it reaches the device that asked; the card asks again once it's back. */
export async function takeBackAnswer(requestId: string): Promise<void> {
  const held = sendingStore.get().host.get(requestId)
  if (!held) return
  takingBack.set(requestId, held.conversationId)
  // A host that's away says what it holds again as it's back (`readHeldWrites`), and hasn't taken it back.
  const left = await getMako().heldWrites({ kind: "answer", conversationId: held.conversationId, requestId }).catch(() => undefined)
  if (left) hostHolds(left)
  else takingBack.delete(requestId)
}

/** Whether conversation `id` still asks `requestId`, as its approval or its question waiting for an answer. */
function asking(id: string, requestId: string): boolean {
  const held = acpStore.get().conversations[id]
  if (held?.kind !== "live") return false
  return held.permission?.id === requestId || (!!held.control && latestPendingQuestion(held.control, held.requests ?? [])?.id === requestId)
}

/**
 * How an answer ended, said once: taken, read back; refused, why (`refused`: what the call failed with, or the host's
 * word on a held one this window stopped waiting for). True when the host took it.
 */
async function settled(id: string, requestId: string, refused?: string): Promise<boolean> {
  // Read back as it lands, which may be after newer batches: one older than what this window took meanwhile is past.
  const snapshot = await readBackLive(id)
  if (refused === undefined) return true
  if (refused.includes(ANSWERED_DIFFERENTLY)) {
    toast("Already answered", { description: "Someone answered this first, in another window or on another computer. Their answer stands." })
    return false
  }
  if (!snapshot?.control?.approvalResponses?.some(receipt => receipt.id === requestId)) toast.error(refused)
  return false
}

/**
 * Recover the saved receipt after either RPC outcome; never resend an answer
 * here. The host keeps the first answer and records the plan an approval
 * builds, so a click that lost to another window's answer only says so.
 * True only when the host took this answer.
 */
export async function answerLiveApproval(id: string, requestId: string, response: LivePermissionResponse): Promise<boolean> {
  const owner = acpStore.get().conversations[id]
  if (owner?.kind !== "live" || agentAccess(owner) === "read-only") return false
  if (owner.elsewhere !== undefined) {
    const current = owner.permission ?? (owner.control && latestPendingQuestion(owner.control, owner.requests ?? []))
    if (current?.id !== requestId || owner.permission?.gone) return false
  }
  // One answer at a time: a second click while the first is on its way would only be refused.
  if (answerSending(requestId)) return false
  let failure: unknown
  const call: Call = { conversationId: id }
  calls.set(requestId, call)
  calling(requestId, true)
  leave(requestId, id)
  try { await getMako().livePermission(id, requestId, response) } catch (error) { failure = error }
  calls.delete(requestId)
  calling(requestId, false)
  if (failure === undefined) {
    claim(requestId)
    return settled(id, requestId)
  }
  // Its host held the answer: how it ended is the host's word (`heldAnswersChanged`), said now if it came while the call
  // was out, or as it comes. This window's call may have timed out while the host still sends it, or the person
  // took it back, in this window or another, and the call failed with that.
  if (call.held) {
    if (call.ended) return claim(requestId) && hostEnded(call.ended)
    waited.set(requestId, id)
    return false
  }
  claim(requestId)
  return settled(id, requestId, failure instanceof Error ? failure.message : String(failure))
}
