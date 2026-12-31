import type { LiveHistoryCursor, PromptPlace } from "@mako/host/contracts/live-history"
import { promptBefore, type PromptIndex, type PromptIndexEntry, type PromptWords } from "@mako/host/contracts/prompt-index"
import { acpStore, type AcpConversation } from "@/state/acp-state"
import { readLiveValue } from "@/state/live-history"
import { readAgainCount, whenReadAgain } from "@/state/transcript-owner"
import { unrepairedRead } from "@mako/host/contracts/live-conversations"
import { liveReadingSource, transcriptReaders } from "@/state/transcript-reading"
import { createStore } from "@/state/store"

/**
 * Each live conversation's prompt index (`contracts/prompt-index.ts`) as this window read it from its owner: the
 * prompts before the window it held then, which the turn navigator draws beside the prompts on its loaded pages.
 *
 * What lies before the window's start is fixed for a particular history token,
 * so the index is read once and kept while the window holds at least as much (`covers`), however often the window's
 * view is read again. A window that drops pages, a new start of the owner (`epoch`, which a move to another device
 * changes too) or a rewritten history reads it again. An owner from before the index refuses the read. The navigator
 * then draws the prompts its pages hold, as it did, until the next view.
 */
interface HeldPromptIndex {
  /** The window's start it was read against: it lists the prompts before this. */
  before: LiveHistoryCursor
  prompts: readonly PromptIndexEntry[]
  complete: boolean
}

interface Held {
  token: string
  partialReads?: number
  epoch?: string
  index?: HeldPromptIndex
  refused?: true
  retryAt?: number
  repairing?: boolean
}

export const promptIndexes = createStore<{ held: Readonly<Record<string, Held>> }>({ held: {} })
const reading = new Map<string, { epoch?: string; token: string }>()

function remember(id: string, held: Held) {
  promptIndexes.set(state => ({ held: { ...state.held, [id]: held } }))
}

const RETRY_MS = 5_000

export function promptWindow(conversation: AcpConversation | undefined) {
  if (conversation?.kind !== "live" || !conversation.hydrated || !conversation.history?.before) return undefined
  return { token: conversation.history.token, epoch: conversation.epoch,
    start: { blocks: conversation.history.blockStart, base: conversation.base?.start ?? 0 } }
}

/** Whether an index read against `before` lists every prompt before `start`. */
function covers(before: LiveHistoryCursor, start: LiveHistoryCursor): boolean {
  return !promptBefore(before, start)
}

/** Reads conversation `id`'s index when what this window holds of it doesn't cover the window's start. */
export function wantPromptIndex(id: string): void {
  const window = promptWindow(acpStore.get().conversations[id])
  if (!window) return
  const { epoch, token } = window
  const pending = reading.get(id)
  if (pending && pending.epoch === epoch && pending.token === token) return
  const saved = promptIndexes.get().held[id]
  const held = saved?.epoch === epoch && saved?.token === token ? saved : undefined
  const index = held?.index
  if (held?.refused || (held?.retryAt ?? 0) > Date.now()) return
  if (index?.complete && covers(index.before, window.start)) return

  // A new owner can answer before the old one finishes. Neither a late failure nor a late cursor belongs to it.
  reasking.get(id)?.()
  reasking.delete(id)
  const read = { epoch, token }
  reading.set(id, read)
  const current = () => {
    const view = promptWindow(acpStore.get().conversations[id])
    return reading.get(id) === read && view?.epoch === epoch && view?.token === token ? view : undefined
  }
  const release = transcriptReaders.protect(liveReadingSource(id), "*")
  const askedAt = readAgainCount(id)
  void (async () => {
    try {
      const { withLiveView } = await import("@/state/live-recovery")
      const answer = await withLiveView(id, () => {
        const view = current()
        if (!view) return Promise.resolve(undefined)
        return readLiveValue<PromptIndex>(id, { kind: "prompts", token: view.token, before: view.start })
      })
      if (!current()) return
      if (!answer?.before || answer.token !== token) throw new Error("The prompt index did not name its page.")
      // A native record can be temporarily unreadable even when the journal succeeded. Keep its
      // usable questions and back off while mounted if that record is permanently gone.
      const partialReads = answer.complete ? 0 : (held?.partialReads ?? 0) + 1
      remember(id, { ...read, index: { before: answer.before, prompts: answer.prompts, complete: answer.complete },
        ...(partialReads && { partialReads, retryAt: Date.now() + RETRY_MS * 2 ** Math.min(6, partialReads - 1) }) })
    } catch (error) {
      if (!current()) return
      // An owner from before the index doesn't know the read. Wait for a different view.
      if (error instanceof Error && /Invalid (?:input|discriminator)|Unknown Mako host method|newer shared host/i.test(error.message)) {
        remember(id, { ...read, refused: true })
        return
      }
      const repairing = error instanceof Error && unrepairedRead(error.message)
      remember(id, { ...read, index, retryAt: Date.now() + RETRY_MS, repairing })
      if (repairing) {
        reasking.set(id, whenReadAgain(id, askedAt, () => {
          reasking.delete(id)
          askWhenHeld(id)
        }))
      }
    } finally {
      release()
      if (reading.get(id) === read) {
        reading.delete(id)
        const latest = promptWindow(acpStore.get().conversations[id])
        if (latest && (latest.epoch !== epoch || latest.token !== token || !covers(window.start, latest.start))) wantPromptIndex(id)
      }
    }
  })()
}

/** Conversations whose index was refused during a repair, each with how to stop waiting for the host to say it can. */
const reasking = new Map<string, () => void>()
/** Those the host said it can read, waiting for this window to hold a view of them again. */
const askAgain = new Set<string>()
let stopAsking: (() => void) | undefined

/** How many conversations wait to have their index asked for again, and whether the window's store is watched for one. */
export function promptIndexWaits() {
  return { reasking: reasking.size, askAgain: askAgain.size, watching: stopAsking !== undefined }
}

/**
 * Reads conversation `id`'s index again as soon as this window holds a view of it. The host says it can be read as the
 * same listing has the window read its view again, so at that moment there's often no view to read the index against;
 * nothing else asks once it lands, since the window's start is where it was. It waits only while that view is read
 * again: one the window let go of asks when it's opened again, as its start moves, and one whose whole history it holds
 * has no index to read.
 */
function askWhenHeld(id: string): void {
  const held = promptIndexes.get().held[id]
  if (held?.repairing) remember(id, { epoch: held.epoch, token: held.token, index: held.index })
  askAgain.add(id)
  stopAsking ??= acpStore.subscribe(askHeld)
  askHeld()
}

function askHeld(): void {
  const { conversations } = acpStore.get()
  for (const id of askAgain) {
    const held = conversations[id]
    if (held?.kind === "live" && !held.hydrated && held.history?.before) continue
    askAgain.delete(id)
    if (promptWindow(held)) wantPromptIndex(id)
  }
  if (askAgain.size) return
  stopAsking?.()
  stopAsking = undefined
}

/**
 * The whole words of the prompt at `at` in conversation `id`, read from its owner against the view this window holds:
 * a prompt only the index holds, or one whose turn this window let go of (`ReleasedTurn`), when Copy needs all of it.
 */
export async function readPromptWords(id: string, at: PromptPlace): Promise<PromptWords> {
  const release = transcriptReaders.protect(liveReadingSource(id), "*")
  try {
    const { withLiveView } = await import("@/state/live-recovery")
    return await withLiveView(id, () => {
      const held = acpStore.get().conversations[id]
      if (held?.kind !== "live" || !held.history) throw new Error("This conversation's history isn't open in this window.")
      return readLiveValue<PromptWords>(id, { kind: "prompt", token: held.history.token, at })
    })
  } finally {
    release()
  }
}

/** Where the prompt of a turn this window let go of lies (`ReleasedTurn`), so Copy can read its whole words. */
export function releasedPromptPlace(id: string, turnId: string): PromptPlace | undefined {
  const held = acpStore.get().conversations[id]
  const turn = held?.kind === "live" ? held.releasedTurns?.find((each) => each.id === turnId) : undefined
  if (!turn) return undefined
  return turn.blocks.end > turn.blocks.start ? { side: "live", index: turn.blocks.start } : { side: "base", index: turn.base.start }
}
