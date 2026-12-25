import type { LiveHistoryCursor, PromptPlace } from "@mako/host/contracts/live-history"
import { promptBefore, type PromptIndex, type PromptIndexEntry, type PromptWords } from "@mako/host/contracts/prompt-index"
import { acpStore, type AcpConversation } from "@/state/acp-state"
import { readLiveValue } from "@/state/live-history"
import { readAgainCount, whenReadAgain } from "@/state/transcript-owner"
import { unrepairedRead } from "@mako/host/contracts/live-conversations"
import { liveReadingSource, transcriptReaders } from "@/state/transcript-reading"
import { createHook, createStore } from "@/state/store"

/**
 * Each live conversation's prompt index (`contracts/prompt-index.ts`) as this window read it from its owner: the
 * prompts before the window it held then, which the turn navigator draws beside the prompts on its loaded pages.
 *
 * What lies before a window's start doesn't change while its owner's start stands (a journal only grows at its end),
 * so the index is read once and kept while the window holds at least as much (`covers`), however often the window's
 * view is read again. A window that drops pages, a new start of the owner (`epoch`, which a move to another device
 * changes too) or a rewritten history reads it again. An owner from before the index refuses the read; the navigator
 * then draws the prompts its pages hold, as it did, until the owner's next start.
 */
export interface HeldPromptIndex {
  epoch?: string
  /** The window's start it was read against: it lists the prompts before this. */
  before: LiveHistoryCursor
  prompts: readonly PromptIndexEntry[]
  complete: boolean
}

type Held = HeldPromptIndex | { refused: string | undefined }

const indexes = createStore<{ held: Readonly<Record<string, Held>> }>({ held: {} })
const usePromptIndexes = createHook(indexes)
const reading = new Map<string, Promise<void>>()
const failedAt = new Map<string, number>()
/** After a failed read, the next demand waits this long before trying again. */
const RETRY_MS = 5_000

/** Conversation `id`'s index, or undefined while there is none to draw. */
export function usePromptIndex(id: string | undefined): HeldPromptIndex | undefined {
  return usePromptIndexes((state) => {
    const held = id ? state.held[id] : undefined
    return held && "prompts" in held ? held : undefined
  })
}

function windowOf(conversation: AcpConversation | undefined) {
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
  const window = windowOf(acpStore.get().conversations[id])
  if (!window || reading.has(id)) return
  const held = indexes.get().held[id]
  if (held && "refused" in held) {
    if (held.refused === window.epoch) return
  } else if (held && held.epoch === window.epoch && covers(held.before, window.start)) return
  if (Date.now() - (failedAt.get(id) ?? 0) < RETRY_MS) return
  const release = transcriptReaders.protect(liveReadingSource(id), "*")
  const askedAt = readAgainCount(id)
  const work = (async () => {
    try {
      const { withLiveView } = await import("@/state/live-recovery")
      const index = await withLiveView(id, () => {
        const current = windowOf(acpStore.get().conversations[id])
        if (!current) return Promise.resolve(undefined)
        return readLiveValue<PromptIndex>(id, { kind: "prompts", token: current.token, before: current.start })
      })
      if (!index?.before) return
      failedAt.delete(id)
      const epoch = window.epoch
      indexes.set((state) => ({ held: { ...state.held, [id]: { epoch, before: index.before!, prompts: index.prompts, complete: index.complete } } }))
    } catch (error) {
      // An owner from before the index doesn't know the read. Ask it again only once it starts again.
      if (error instanceof Error && /prompts|Invalid (?:input|discriminator)|Unknown Mako host method|newer shared host/i.test(error.message))
        indexes.set((state) => ({ held: { ...state.held, [id]: { refused: window.epoch } } }))
      else {
        failedAt.set(id, Date.now())
        // Refused while the host couldn't confirm the conversation: asked again once it says it can. One ask a
        // conversation: a later refusal (the next demand, 5 s on) replaces the one before.
        if (error instanceof Error && unrepairedRead(error.message)) {
          reasking.get(id)?.()
          reasking.set(id, whenReadAgain(id, askedAt, () => {
            reasking.delete(id)
            askWhenHeld(id)
          }))
        }
      }
    } finally {
      release()
      reading.delete(id)
    }
  })()
  reading.set(id, work)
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
  failedAt.delete(id)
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
    if (windowOf(held)) wantPromptIndex(id)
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
