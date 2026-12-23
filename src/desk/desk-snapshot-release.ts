import { acpStore } from "@/state/acp-state"
import { store } from "@/state/session"
import { keepDeskSnapshot, releaseDeskSnapshot, SNAPSHOT_LAYER } from "./desk-snapshot"
import { whenIdle } from "@/lib/idle"

/** How often the desk is copied again while it's shown (`keepDeskSnapshot`): a few milliseconds, at an idle moment. */
const KEEP_EVERY_MS = 30_000
/** The copy never stays longer than this, whatever the host does: by then the desk has said why it can't draw. */
const RELEASE_BY_MS = 60_000

/**
 * Once the transcript is drawn, the copy stays until the live page has been still this long: the panels around the
 * transcript (Changes, the rail's rows) are their own chunks and reads, and each lands a frame or two apart.
 */
const STILL_MS = 120
/** ...but never longer than this after the transcript is drawn: a page that keeps changing (a streaming turn) is live. */
const SETTLE_BY_MS = 1_500

/** Whether the live desk has drawn what the copy shows: its boot, and the open Thread's newest page or why there is none. */
function transcriptDrawn(): boolean {
  const { phase } = store.get()
  if (phase === "detached") return true
  if (phase !== "ready") return false
  const { activeKey, conversations } = acpStore.get()
  const active = activeKey ? conversations[activeKey] : undefined
  if (active?.kind !== "live") return true
  return Boolean(active.hydrated || active.blocks.length || active.readRefusal || active.historyFailure)
}

/**
 * Takes the last desk's copy away once the live desk has drawn (two frames after, so the live one has painted), and
 * keeps a fresh copy while the desk is shown: when the window goes away or is hidden, and every `KEEP_EVERY_MS` at an
 * idle moment. Nothing watches the page once the copy is gone, so a streaming turn or a scroll pays nothing for it.
 */
export function bindDeskSnapshot(): () => void {
  // Only the desktop keeps one: its storage is its profile's own, and its window is the one that starts cold.
  if (!window.mako) return () => {}
  let lastChange = performance.now()
  const changes = new MutationObserver(() => { lastChange = performance.now() })
  const root = document.getElementById("root")
  const shown = Boolean(document.getElementById(SNAPSHOT_LAYER))
  if (root && shown) changes.observe(root, { subtree: true, childList: true, characterData: true, attributes: true })
  const letGo = () => {
    changes.disconnect()
    releaseDeskSnapshot()
    if (shown) performance.mark("mako:snapshot-released")
  }
  let releasing = !shown
  const settle = (drawnAt: number) => {
    const now = performance.now()
    if (now - lastChange >= STILL_MS || now - drawnAt >= SETTLE_BY_MS) requestAnimationFrame(() => requestAnimationFrame(letGo))
    else setTimeout(() => settle(drawnAt), STILL_MS)
  }
  // When the boot answered and the live desk drew, marked for `npm run bench:desk-start` with or without a copy up.
  let booted = false
  let drawn = false
  const release = () => {
    if (!booted && store.get().phase === "ready") {
      booted = true
      performance.mark("mako:boot")
    }
    if (!drawn && transcriptDrawn()) {
      drawn = true
      performance.mark("mako:desk-drawn")
    }
    if (releasing || !drawn) return
    releasing = true
    settle(performance.now())
  }
  const stopStore = store.subscribe(release)
  const stopAcp = acpStore.subscribe(release)
  const deadline = shown ? setTimeout(letGo, RELEASE_BY_MS) : undefined
  release()

  const keep = () => {
    if (store.get().phase === "ready" && !document.getElementById(SNAPSHOT_LAYER)) keepDeskSnapshot()
  }
  const every = setInterval(() => {
    if (document.visibilityState === "visible") whenIdle(keep, { timeout: 2_000 })
  }, KEEP_EVERY_MS)
  const hidden = () => { if (document.visibilityState === "hidden") keep() }
  window.addEventListener("pagehide", keep)
  document.addEventListener("visibilitychange", hidden)
  return () => {
    stopStore()
    stopAcp()
    clearTimeout(deadline)
    clearInterval(every)
    changes.disconnect()
    window.removeEventListener("pagehide", keep)
    document.removeEventListener("visibilitychange", hidden)
  }
}
