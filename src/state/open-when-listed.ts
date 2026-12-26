import { acpStore } from "@/state/acp-state"
import { onWindowChange, windowChanging, type Origin } from "@/state/screen-origin"
import { threadsStore } from "@/state/thread-store"
import { viewerStore } from "@/state/viewer"

/** Where a window was asked to open a conversation it didn't list yet. */
export type ListedOpenCause = "launch" | "reload" | "notification" | "link" | "menu-bar"

interface HeldOpen {
  id: string
  cause: ListedOpenCause
  open: (id: string, by: Origin) => void
  /** Where the ask came from: the person's while they haven't opened anything since it (`inboxView`'s intent). */
  by: Origin
}

/** What the window does on its own at a start or a reload; the others are the person's asks. */
const restores = new Set<ListedOpenCause>(["launch", "reload"])

/**
 * The conversation this window was asked to open before its host listed it, one at a time: the one it last showed at
 * its first start, a reload's, or one a notification, a link or the menu bar names. On a slow link another device's
 * conversation is listed here seconds after its owner reported it (its report reaches the cloud, then the account's
 * word reaches this host), and a desk opens only what it lists, so the ask is held. The listing that names it opens
 * it, as the person's own open would: read, followed, watched.
 *
 * Unless the person did anything meanwhile, which leaves the screen theirs. Three things let the ask go: an explicit
 * open moved `inboxView`'s intent (the Inbox, Automations and Pulls included); what's on screen changed, the active
 * conversation, the Thread viewed or the panes, however it changed and even if it changed back, unless the window made
 * the change itself (`asWindow` in `screen-origin.ts`); or the person typed or sent (`personActed`). A person's ask
 * outranks the window's own restore. There's no timer: an ask nothing lets go of waits for its listing, or the next.
 */
let held: HeldOpen | undefined
let unwatch: (() => void) | undefined

/** What's on screen: the active conversation, the Thread viewed, and which pane shows which tab. */
function screen(): string {
  const { panes, focusedPaneId } = viewerStore.get()
  return JSON.stringify([acpStore.get().activeKey, threadsStore.get().viewing?.ref.path ?? null, focusedPaneId, panes.map((pane) => [pane.id, pane.activeId ?? null])])
}

function letGo(): void {
  held = undefined
  unwatch?.()
  unwatch = undefined
}

/** Holds `ask`, and lets it go at the first change to what's on screen that the window didn't make itself. */
function hold(ask: HeldOpen): void {
  held = ask
  if (!unwatch) unwatch = watchScreen(letGo)
}

/**
 * Calls `changed` at the first change to what's on screen that the window didn't make itself, and at each after until
 * stopped: the active conversation, the Thread viewed or the panes, even if it changes back. Returns what stops it.
 */
function watchScreen(changed: () => void): () => void {
  let shown = screen()
  const compare = () => {
    const now = screen()
    if (now === shown) return
    shown = now
    if (!windowChanging()) changed()
  }
  const window = onWindowChange({
    starting: () => {
      if (screen() !== shown) changed()
    },
    settled: () => void (shown = screen()),
  })
  const stops = [acpStore.subscribe(compare), threadsStore.subscribe(compare), viewerStore.subscribe(compare), window]
  return () => stops.forEach((stop) => stop())
}

/** A watch on the person, taken before an action waits (`personMoves`). */
export interface PersonMoves {
  /** True once the person moved the screen since, and from then on. */
  moved: () => boolean
  /** Ends the watch, once the wait is over. */
  stop: () => void
}

/**
 * Whether the person moves the screen from here before an action of `by`'s that waits lands: an explicit open since
 * `by` was taken, or any change to what's on screen the window didn't make, by the same rule that lets a held ask go.
 */
export function personMoves(by: Origin): PersonMoves {
  let changed = false
  const stop = watchScreen(() => (changed = true))
  return { moved: () => changed || !by.mine(), stop }
}

/**
 * Opens `id` with `open` if this window lists it; else holds it until it's listed (`openListed`), handing `open` the
 * ask's origin, `ask`. A person's ask claims their intent as it's made (`inboxView.pendingOpen`); a restore only notes it
 * (`personNow`), so it doesn't count as the person's open and gives way to whatever they open after. Either is taken
 * where the ask began, before anything it awaited.
 */
export function openWhenListed(ask: Origin, id: string, cause: ListedOpenCause, open: (id: string, by: Origin) => void): void {
  const restoring = restores.has(cause)
  if (restoring && held && !restores.has(held.cause) && held.by.mine()) return
  letGo()
  if (acpStore.get().conversations[id]) {
    if (ask.mine()) open(id, ask)
    return
  }
  hold({ id, cause, open, by: ask })
}

/**
 * The person typed in a composer or sent: they're at work where they are, and a held ask is let go. Not when the send
 * is the window's, as an older action of theirs lands after the ask (`Origin`): the newer ask still stands.
 */
export function personActed(by: Origin): void {
  by.apply(() => {
    if (held && !windowChanging()) letGo()
  })
}

/** Called once a listing is taken in: the held ask it names is opened, if the person hasn't moved since. */
export function openListed(): void {
  const ask = held
  if (!ask || !acpStore.get().conversations[ask.id]) return
  letGo()
  if (ask.by.mine()) ask.open(ask.id, ask.by)
}

/** The ask still held: what the window's own restore gives way to, and what its tests read. */
export function heldOpen(): { id: string; cause: ListedOpenCause } | undefined {
  return held && { id: held.id, cause: held.cause }
}
