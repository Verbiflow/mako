import { acpStore } from "@/state/acp-state"
import { store } from "@/state/session"
import { keepDeskSnapshot, releaseDeskSnapshot, SNAPSHOT_LAYER } from "./desk-snapshot"
import { whenIdle } from "@/lib/idle"

/** How often the desk is copied again while it's shown (`keepDeskSnapshot`): a few milliseconds, at an idle moment. */
const KEEP_EVERY_MS = 30_000
/** The copy never stays longer than this, whatever the host does: by then the desk has said why it can't draw. */
const RELEASE_BY_MS = 60_000

/** A streaming transcript can keep moving. It should still take over from the copy. */
const SETTLE_BY_MS = 1_500

/**
 * Follow what can move under the person's pointer. Text, status and animation attributes change even when
 * the page stands still. Scroll restoration, on the other hand, can move the transcript without a DOM mutation.
 */
function deskLayout(root: HTMLElement): (Element | number)[] {
  const layout: (Element | number)[] = []
  for (const node of root.querySelectorAll("[data-rail-scroller], [data-rail], .companion-panel, .composer-input, [data-transcript-viewport]")) {
    const { x, y, width, height } = node.getBoundingClientRect()
    layout.push(node, x, y, width, height, node.scrollTop, node.scrollHeight)
  }
  return layout
}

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
  const root = document.getElementById("root")
  const copy = document.getElementById(SNAPSHOT_LAYER)
  const restoringChanges = Boolean(copy?.querySelector("[data-changes-header]"))
  let frame: number | undefined
  let released = !copy
  const letGo = () => {
    if (released) return
    released = true
    clearTimeout(deadline)
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    // A restored Thread is already in view. Revealing its entrance fade halfway would dim the text.
    for (const column of root?.querySelectorAll(".animate-thread") ?? []) {
      for (const animation of column.getAnimations()) {
        if (animation instanceof CSSAnimation && animation.animationName === "mako-thread") animation.finish()
      }
    }
    releaseDeskSnapshot()
    performance.mark("mako:snapshot-released")
  }
  const deadline = copy ? setTimeout(letGo, RELEASE_BY_MS) : undefined
  const settle = () => {
    const started = performance.now()
    let previous: (Element | number)[] | undefined
    const check = () => {
      if (!transcriptDrawn()) {
        frame = undefined
        return
      }
      const pending = root?.querySelector("[data-transcript-viewport][data-preserve-scroll], [data-composer][inert]") ||
        (restoringChanges && root?.querySelector('[data-git-loading="changes"]'))
      const layout = root && !pending ? deskLayout(root) : undefined
      const still = layout && previous?.length === layout.length && previous.every((value, index) => value === layout[index])
      if (still || performance.now() - started >= SETTLE_BY_MS) {
        letGo()
        return
      }
      previous = layout
      frame = requestAnimationFrame(check)
    }
    frame = requestAnimationFrame(check)
  }
  // When the boot answered and the live desk drew, marked for `npm run bench:desk-start` with or without a copy up.
  let booted = false
  let drawn = false
  const release = () => {
    if (!booted && store.get().phase === "ready") {
      booted = true
      performance.mark("mako:boot")
    }
    if (drawn && (released || frame !== undefined)) return
    if (!transcriptDrawn()) return
    if (!drawn) {
      drawn = true
      performance.mark("mako:desk-drawn")
    }
    if (!released && document.visibilityState === "visible") settle()
  }
  const stopStore = store.subscribe(release)
  const stopAcp = acpStore.subscribe(release)
  release()

  const keep = () => {
    if (store.get().phase === "ready" && !document.getElementById(SNAPSHOT_LAYER)) keepDeskSnapshot()
  }
  const every = setInterval(() => {
    if (document.visibilityState === "visible") whenIdle(keep, { timeout: 2_000 })
  }, KEEP_EVERY_MS)
  const visibility = () => {
    if (document.visibilityState === "hidden") {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      keep()
    } else if (!released) release()
  }
  window.addEventListener("pagehide", keep)
  document.addEventListener("visibilitychange", visibility)
  return () => {
    stopStore()
    stopAcp()
    clearTimeout(deadline)
    clearInterval(every)
    if (frame !== undefined) cancelAnimationFrame(frame)
    window.removeEventListener("pagehide", keep)
    document.removeEventListener("visibilitychange", visibility)
  }
}
