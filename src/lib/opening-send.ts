import type { ThreadsState } from "@/state/thread-state"

/**
 * What a send says and waits on while the conversation it goes to is opening (`openingHoldsSend` decides whether it's
 * held): the send button's words, the one notice a held send gives, whether a send waits for the fresh read to say
 * where it goes, and how a failed read shows in the viewer. Apart from the composer and the viewer, so
 * `test-opening-send.tsx` checks them without a window.
 */

type Opening = NonNullable<ThreadsState["opening"]>

/**
 * The send button's words while a send can't go yet: waiting on the fresh read to say where it goes, or on the
 * conversation's first read. The button turns and can't be pressed, so Enter needs no notice of its own.
 */
export function sendWaitingWords(held: Opening | null, confirmingRoute: boolean): string | undefined {
  if (confirmingRoute) return "Sending once this conversation has loaded…"
  return held?.kind === "loading" ? "Loading this conversation…" : undefined
}

/** Enter does nothing while the conversation's first read is under way: the send button already says so. */
export function enterWaitsQuietly(held: Opening | null): boolean {
  return held?.kind === "loading"
}

/**
 * The notice a held send gives, in the viewer's words: a failed read gives its reason, that the draft is kept, and
 * Retry; one still loading says to wait. The composer shows it under one id, so pressing again replaces it.
 */
export function openingHeldNotice(held: Opening) {
  if (held.kind === "failed")
    return { title: "Could not load this conversation", description: `${held.error.replace(/\.?$/, ".")} Your draft is saved.`, retry: "Retry loading" }
  return { title: "Wait for this conversation to load before sending. Your draft is saved." }
}

/**
 * Whether a send waits for the fresh read of the conversation on screen. The host routes a reply by path, so most
 * sends go at once; a session that only goes on from its transcript (`copyOnly`, `resumeUnavailable`) is routed by
 * the window, so its send waits for the read to say so still.
 */
export function sendWaitsForFreshRead(state: Pick<ThreadsState, "viewing" | "opening">): boolean {
  const { viewing, opening } = state
  return Boolean(viewing && opening?.kind === "loading" && opening.ref.path === viewing.ref.path && (viewing.ref.copyOnly || viewing.ref.resumeUnavailable))
}

/**
 * How a failed read shows: with nothing of the conversation on screen it takes the column (`unread`, the viewer's
 * error with Retry); over saved messages it is one quiet line above them (`refresh`), and they stay readable and
 * sendable to. Null when no read failed.
 */
export function failedReadShows(thread: { ref: { path: string } } | null, opening: ThreadsState["opening"]): "unread" | "refresh" | null {
  if (opening?.kind !== "failed") return null
  return thread?.ref.path === opening.ref.path ? "refresh" : "unread"
}
