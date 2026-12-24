import { acpStore } from "@/state/acp-state"
import { threadsStore } from "@/state/thread-store"

/** Where a window was asked to open a conversation it didn't list yet. */
export type ListedOpenCause = "launch" | "reload" | "notification" | "link" | "menu-bar"

interface HeldOpen {
  id: string
  cause: ListedOpenCause
  open: (id: string) => unknown
  /** What the window showed when it was asked: anything else on screen once it's listed is the person's own pick. */
  shown: string | null
  viewing: string | null
}

/**
 * The conversation this window was asked to open before its host listed it, one at a time: the one it last showed at
 * its first start, a reload's, or one a notification, a link or the menu bar names. On a slow link another device's
 * conversation is listed here seconds after its owner reported it (its report reaches the cloud, then the account's
 * word reaches this host), and a desk opens only what it lists, so the ask is held. The listing that names it opens
 * it, as the person's own open would: read, followed, watched. Unless the person picked something else meanwhile, which
 * is theirs to keep. There's no timer: an ask that's never listed is let go by the next.
 */
let held: HeldOpen | undefined

function onScreen(): Pick<HeldOpen, "shown" | "viewing"> {
  return { shown: acpStore.get().activeKey, viewing: threadsStore.get().viewing?.ref.path ?? null }
}

/** Opens `id` with `open` if this window lists it; else holds it until it's listed (`openListed`). */
export function openWhenListed(id: string, cause: ListedOpenCause, open: (id: string) => unknown): void {
  held = undefined
  if (acpStore.get().conversations[id]) {
    open(id)
    return
  }
  held = { id, cause, open, ...onScreen() }
}

/** Called once a listing is taken in: the held ask it names is opened, if the window still shows what it did. */
export function openListed(): void {
  const ask = held
  if (!ask || !acpStore.get().conversations[ask.id]) return
  held = undefined
  const now = onScreen()
  if (now.shown === ask.shown && now.viewing === ask.viewing) ask.open(ask.id)
}

/** The ask still held, for its tests. */
export function heldOpen(): { id: string; cause: ListedOpenCause } | undefined {
  return held && { id: held.id, cause: held.cause }
}
