import type { PointerEvent as ReactPointerEvent } from "react"
import type { ApexLanding } from "@mako/host/contracts/apex-places"
import type { ApexProject } from "@/components/rail/apex-avatar"
import { landApex } from "@/state/apex-places"
import { prefsStore } from "@/state/prefs"
import { createHook, createStore } from "@/state/store"

/**
 * An Apex moves by hand within the rail's Apexes: hold its row and move past 4 px, and it lifts; under Manual a line
 * says where it lands among the others, and a folder's header (or the Apexes title, for the top level) lights while
 * it would go in there. Letting go keeps it (`landApex`, which follows the account); Escape puts it back. Carried out
 * of the rail, it's the row's own drag again (`pressTab`: beside the chat, or into the composer), which this hands
 * the press to.
 */
const SLOP = 4
const EDGE = 28
const EDGE_SPEED = 10

export interface ApexDrag {
  thread: string
  title: string
  project: ApexProject | undefined
  y: number
  landing: ApexLanding | null
  /** What lights while it would land there: a folder's id, `""` for the top level. */
  into: string | null
  /** Where the line is drawn, under Manual. */
  line: { top: number; left: number; width: number } | null
}

export const apexDragStore = createStore<{ drag: ApexDrag | null; said: string }>({ drag: null, said: "" })
export const useApexDrag = createHook(apexDragStore)

const PLACES = ".thread-jump-scope [data-apex-places]"

function slots(dragged: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`${PLACES} [data-apex-slot]`)].filter((slot) => slot.dataset.apexSlot !== dragged && !slot.closest("[inert]") && slot.offsetParent !== null)
}

function within(element: Element | null, y: number): DOMRect | null {
  const box = element?.getBoundingClientRect()
  return box && y >= box.top && y < box.bottom ? box : null
}

/** Where `y` would land the Apex `thread` dragged from the list `from`, and what says so. */
function landingAt(y: number, thread: string, from: string): Pick<ApexDrag, "landing" | "into" | "line"> {
  const manual = prefsStore.get().railApexes.sort === "manual"
  const listed = slots(thread)
  const firstIn = (key: string) => listed.find((slot) => (slot.dataset.apexIn ?? "") === key)?.dataset.apexSlot
  const into = (key: string, landing: ApexLanding) => ({ landing, into: key === from && !manual ? null : key, line: null })
  // A folder's header takes it in, at its top; the Apexes title takes it out of every folder, to the top.
  for (const header of document.querySelectorAll<HTMLElement>(`${PLACES} [data-apex-folder]`)) {
    if (!within(header, y)) continue
    const id = header.dataset.apexFolder ?? ""
    const folder = prefsStore.get().railApexes.folders.find((each) => each.id === id)
    return into(id, { folder: id, before: firstIn(id) ?? folder?.apexes.find((each) => each !== thread) ?? null })
  }
  if (within(document.querySelector(`.thread-jump-scope [data-rail-section="apexes"]`), y)) return into("", { folder: null, before: firstIn("") ?? null })
  if (!listed.length) return into("", { folder: null, before: null })
  // Over a row, or in the room after one (its Fins, a gap): before it in its upper half, else after it.
  const over = listed.find((slot) => within(slot, y)) ?? listed.findLast((slot) => slot.getBoundingClientRect().bottom <= y) ?? listed[0]!
  const box = over.getBoundingClientRect()
  const key = over.dataset.apexIn ?? ""
  const before = y < box.top + box.height / 2
  const next = before ? over : listed[listed.indexOf(over) + 1]
  const sameList = next && (next.dataset.apexIn ?? "") === key ? next : undefined
  const landing = { folder: key || null, before: sameList?.dataset.apexSlot ?? null }
  if (!manual) return into(key, landing)
  const at = sameList ? sameList.getBoundingClientRect().top : box.bottom
  return { landing, into: null, line: { top: at - 1, left: box.left + 6, width: box.width - 12 } }
}

/**
 * A press on an Apex's row where the rail arranges them (`data-apex-places`): watched for a drag, and true. Elsewhere,
 * false, and the row's own drag goes on. `handoff` is that drag, started from the press, for a pointer that leaves the
 * rail.
 */
export function pressApex(event: ReactPointerEvent, apex: { thread: string; title: string; project: ApexProject | undefined }, handoff?: (press: PointerEvent) => void): boolean {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false
  if (event.target instanceof Element && event.target.closest("input, [data-tip-quiet]")) return false
  const slot = event.currentTarget instanceof HTMLElement ? event.currentTarget.closest<HTMLElement>("[data-apex-slot]") : null
  if (!slot?.closest(PLACES)) return false
  const from = slot.dataset.apexIn ?? ""
  const startX = event.clientX
  const startY = event.clientY
  let lifted = false
  let lastY = startY
  let frame = 0
  const scroller = document.querySelector<HTMLElement>(".thread-jump-scope [data-rail-scroller]")
  const place = (y: number) => {
    const drag = apexDragStore.get().drag
    if (drag) apexDragStore.set({ drag: { ...drag, ...landingAt(y, apex.thread, from), y } })
  }
  const edgeScroll = () => {
    frame = 0
    if (!lifted || !scroller) return
    const box = scroller.getBoundingClientRect()
    const step = lastY < box.top + EDGE ? -EDGE_SPEED : lastY > box.bottom - EDGE ? EDGE_SPEED : 0
    if (!step) return
    scroller.scrollTop += step
    place(lastY)
    frame = requestAnimationFrame(edgeScroll)
  }
  const stop = () => {
    window.removeEventListener("pointermove", move)
    window.removeEventListener("pointerup", drop)
    window.removeEventListener("pointercancel", cancel)
    window.removeEventListener("keydown", escape, true)
    cancelAnimationFrame(frame)
    delete document.documentElement.dataset.apexDragging
  }
  const move = (moved: PointerEvent) => {
    lastY = moved.clientY
    // Out of the rail it's the row's own drag, from where it was pressed.
    const rail = scroller?.getBoundingClientRect()
    if (handoff && rail && moved.clientX > rail.right) {
      stop()
      if (lifted) apexDragStore.set({ drag: null })
      handoff(new PointerEvent("pointerdown", { button: 0, clientX: startX, clientY: startY }))
      return
    }
    if (!lifted) {
      if (Math.hypot(moved.clientX - startX, moved.clientY - startY) < SLOP) return
      lifted = true
      // Lifted, it selects no text on the way: what the press began is let go.
      document.documentElement.dataset.apexDragging = ""
      window.getSelection()?.removeAllRanges()
      apexDragStore.set({ drag: { ...apex, y: moved.clientY, landing: null, into: null, line: null } })
    }
    place(moved.clientY)
    if (!frame) frame = requestAnimationFrame(edgeScroll)
  }
  const cancel = () => {
    stop()
    if (lifted) apexDragStore.set({ drag: null, said: `${apex.title} stayed where it was` })
  }
  const drop = () => {
    stop()
    const drag = apexDragStore.get().drag
    if (!lifted || !drag) return
    // The click that ends a drag opens nothing.
    const swallow = (click: MouseEvent) => click.stopPropagation()
    window.addEventListener("click", swallow, { capture: true, once: true })
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0)
    apexDragStore.set({ drag: null })
    if (!drag.landing) return
    landApex(apex.thread, drag.landing)
    const folder = drag.landing.folder ? prefsStore.get().railApexes.folders.find((each) => each.id === drag.landing?.folder)?.name : undefined
    apexDragStore.set({ said: folder ? `Moved ${apex.title} into ${folder}` : `Moved ${apex.title}` })
  }
  const escape = (key: KeyboardEvent) => {
    if (key.key !== "Escape" || !lifted) return
    key.preventDefault()
    key.stopPropagation()
    cancel()
  }
  window.addEventListener("pointermove", move)
  window.addEventListener("pointerup", drop)
  window.addEventListener("pointercancel", cancel)
  window.addEventListener("keydown", escape, true)
  return true
}
