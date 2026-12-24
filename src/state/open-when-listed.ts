import { acpStore } from "@/state/acp-state"
import { inboxView } from "@/state/inbox-view"

/** Where a window was asked to open a conversation it didn't list yet. */
export type ListedOpenCause = "launch" | "reload" | "notification" | "link" | "menu-bar"

interface HeldOpen {
  id: string
  cause: ListedOpenCause
  open: (id: string) => void
  /** True while the person hasn't opened anything since the ask (`inboxView`'s intent): it's theirs once they have. */
  current: () => boolean
}

/** What the window does on its own at a start or a reload; the others are the person's asks. */
const restores = new Set<ListedOpenCause>(["launch", "reload"])

/**
 * The conversation this window was asked to open before its host listed it, one at a time: the one it last showed at
 * its first start, a reload's, or one a notification, a link or the menu bar names. On a slow link another device's
 * conversation is listed here seconds after its owner reported it (its report reaches the cloud, then the account's
 * word reaches this host), and a desk opens only what it lists, so the ask is held. The listing that names it opens
 * it, as the person's own open would: read, followed, watched. Unless the person opened something meanwhile, a pane
 * included, which is theirs to keep, however they came back. A person's ask outranks the window's own restore, which
 * never replaces it. There's no timer: an ask that's never listed is let go by the next.
 */
let held: HeldOpen | undefined

/**
 * Opens `id` with `open` if this window lists it; else holds it until it's listed (`openListed`). `current`: the
 * person's intent, when the ask claimed it before something it awaited; by default a person's ask claims it now, and
 * a restore only notes it, so it doesn't count as the person's open.
 */
export function openWhenListed(id: string, cause: ListedOpenCause, open: (id: string) => void, current?: () => boolean): void {
  const restoring = restores.has(cause)
  if (restoring && held && !restores.has(held.cause)) return
  const mine = current ?? (restoring ? inboxView.unmoved() : inboxView.pendingOpen())
  held = undefined
  if (acpStore.get().conversations[id]) {
    if (mine()) open(id)
    return
  }
  held = { id, cause, open, current: mine }
}

/** Called once a listing is taken in: the held ask it names is opened, if the person hasn't opened anything since. */
export function openListed(): void {
  const ask = held
  if (!ask || !acpStore.get().conversations[ask.id]) return
  held = undefined
  if (ask.current()) ask.open(ask.id)
}

/** The ask still held, for its tests. */
export function heldOpen(): { id: string; cause: ListedOpenCause } | undefined {
  return held && { id: held.id, cause: held.cause }
}
