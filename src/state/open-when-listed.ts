import { acpStore } from "@/state/acp-state"
import { inboxView } from "@/state/inbox-view"
import { threadsStore } from "@/state/thread-store"
import { viewerStore } from "@/state/viewer"

/** Where a window was asked to open a conversation it didn't list yet. */
export type ListedOpenCause = "launch" | "reload" | "notification" | "link" | "menu-bar"

interface HeldOpen {
  id: string
  cause: ListedOpenCause
  open: (id: string) => void
  /** True while the person hasn't opened anything since the ask (`inboxView`'s intent). */
  current: () => boolean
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
 * conversation, the Thread viewed or the panes, however it changed and even if it changed back, unless it's the
 * window's own start choosing (`asWindow`); or the person typed or sent (`personActed`). A person's ask outranks the
 * window's own restore. There's no timer: an ask nothing lets go of waits for its listing, or the next ask.
 */
let held: HeldOpen | undefined
let unwatch: (() => void) | undefined
let windowChoosing = false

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

/** Holds `ask`, and lets it go at the first change to what's on screen that isn't the window's own start. */
function hold(ask: HeldOpen): void {
  held = ask
  if (unwatch) return
  let shown = screen()
  const changed = () => {
    const now = screen()
    if (now === shown) return
    shown = now
    if (!windowChoosing) letGo()
  }
  const stops = [acpStore.subscribe(changed), threadsStore.subscribe(changed), viewerStore.subscribe(changed)]
  unwatch = () => stops.forEach((stop) => stop())
}

/**
 * Opens `id` with `open` if this window lists it; else holds it until it's listed (`openListed`). `current`: the
 * person's intent, when the ask claimed it before something it awaited; by default a person's ask claims it now, and
 * a restore only notes it, so it doesn't count as the person's open.
 */
export function openWhenListed(id: string, cause: ListedOpenCause, open: (id: string) => void, current?: () => boolean): void {
  const restoring = restores.has(cause)
  if (restoring && held && !restores.has(held.cause) && held.current()) return
  const mine = current ?? (restoring ? inboxView.unmoved() : inboxView.pendingOpen())
  letGo()
  if (acpStore.get().conversations[id]) {
    if (mine()) open(id)
    return
  }
  hold({ id, cause, open, current: mine })
}

/**
 * Runs the window's own start choosing what it shows meanwhile (the newest it lists, the one it last showed, or New):
 * the window's doing, not the person's, so it lets no held ask go.
 */
export function asWindow(choose: () => void): void {
  windowChoosing = true
  try {
    choose()
  } finally {
    windowChoosing = false
  }
}

/** The person typed in a composer or sent: they're at work where they are, and a held ask is let go. */
export function personActed(): void {
  if (held) letGo()
}

/** Called once a listing is taken in: the held ask it names is opened, if the person hasn't moved since. */
export function openListed(): void {
  const ask = held
  if (!ask || !acpStore.get().conversations[ask.id]) return
  letGo()
  if (ask.current()) ask.open(ask.id)
}

/** The ask still held, for its tests. */
export function heldOpen(): { id: string; cause: ListedOpenCause } | undefined {
  return held && { id: held.id, cause: held.cause }
}
