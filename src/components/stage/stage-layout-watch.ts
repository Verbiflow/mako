import { onWindowShown, windowShown } from "@/lib/window-shown"

/** How long after a change the stage's layout is read: a split arriving or a pane resizing moves several boxes at once. */
const SETTLE_MS = 250
/** Off for this long before it's said: a split arriving or a window being resized settles well within it. */
const OFF_FOR_MS = 3_000
/** A composer this far above the bottom of its pane isn't sitting at the bottom. */
const COMPOSER_SLACK = 48
/** Panes this far short of their workbench don't fill it. */
const FILL_SLACK = 24
/** A pane this tall with nothing in it is a blank stretch of the window. */
const EMPTY_TALL = 120

export interface PaneReading {
  id: string | undefined
  width: number
  height: number
  tabs: number
  shows: "chat" | "document" | "notice" | "nothing"
  transcript: boolean
  composer: boolean
  /** How far its composer's bottom sits above the pane's, when it holds the composer. */
  composerGap?: number
  empty: boolean
}

export interface LayoutReading {
  window: { width: number; height: number }
  workbench: { width: number; height: number }
  split: "right" | "down"
  dock: number
  panes: PaneReading[]
  why: string[]
}

/**
 * What the stage holds as it's laid out: its workbench, each pane's size and what it shows (never its words), and
 * why it's off, when it is: panes that don't fill the workbench, a composer above the bottom of its pane, or a pane
 * with nothing in it.
 */
export function readStageLayout(stage: HTMLElement): LayoutReading | undefined {
  const workbench = stage.querySelector<HTMLElement>("[data-workbench]")
  if (!workbench) return undefined
  const box = workbench.getBoundingClientRect()
  const panes = [...workbench.querySelectorAll<HTMLElement>(".workbench-pane")]
  const rects = panes.map((pane) => pane.getBoundingClientRect())
  const split = rects.length > 1 && Math.abs(rects[0]!.top - rects[1]!.top) > 1 ? "down" : "right"
  const readings = panes.map((pane, index): PaneReading => {
    const rect = rects[index]!
    const strip = pane.querySelector<HTMLElement>(":scope > :first-child")
    const body = [...pane.children].filter((child) => child !== strip && child.getBoundingClientRect().height > 0)
    const transcript = Boolean(pane.querySelector("[data-transcript-viewport]"))
    const composer = pane.querySelector<HTMLElement>("[data-composer]")
    const notice = Boolean(pane.querySelector("[data-pane-notice], [data-pane-empty]"))
    const document = Boolean(pane.querySelector("[data-document-view], iframe, img, canvas, video, pre, code"))
    const filled = body.some((child) => child instanceof HTMLElement && child.innerText.trim() !== "") || document
    const bodyHeight = rect.bottom - (strip?.getBoundingClientRect().bottom ?? rect.top)
    return {
      id: pane.dataset.paneId,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      tabs: strip?.querySelectorAll('[role="tab"]').length ?? 0,
      shows: transcript || composer ? "chat" : notice ? "notice" : document ? "document" : "nothing",
      transcript,
      composer: Boolean(composer),
      ...(composer && { composerGap: Math.round(rect.bottom - composer.getBoundingClientRect().bottom) }),
      empty: !filled && bodyHeight > EMPTY_TALL,
    }
  })
  const reach = split === "down" ? Math.max(...rects.map((rect) => rect.bottom)) - box.top : Math.max(...rects.map((rect) => rect.right)) - box.left
  const span = split === "down" ? box.height : box.width
  const why = layoutOffWhy(rects.length ? { reach, span } : undefined, readings)
  const dock = stage.querySelector<HTMLElement>(".terminal-panel")
  return {
    window: { width: innerWidth, height: innerHeight },
    workbench: { width: Math.round(box.width), height: Math.round(box.height) },
    split,
    dock: Math.round(dock?.getBoundingClientRect().height ?? 0),
    panes: readings,
    why,
  }
}

/**
 * Why a measured stage is off, in words for the log: its panes reach short of the workbench along their split (`fill`,
 * absent with no pane), a composer sits above the bottom of its pane, or a pane shows nothing. Empty when it's right.
 */
export function layoutOffWhy(fill: { reach: number; span: number } | undefined, panes: readonly Pick<PaneReading, "composerGap" | "empty">[]): string[] {
  const why: string[] = []
  if (fill && fill.reach < fill.span - FILL_SLACK) why.push("panes don't fill the workbench")
  for (const pane of panes) {
    if (pane.composerGap !== undefined && pane.composerGap > COMPOSER_SLACK) why.push(`a composer sits ${pane.composerGap}px above its pane's bottom`)
    if (pane.empty) why.push("a pane shows nothing")
  }
  return why
}

/**
 * When a reading is said: once the layout has stayed off for `offForMs` (before then, when to read it again), and again
 * only once what's off, the window's size or a pane changes. A right reading says nothing and starts the wait over.
 */
export function layoutOffSaying(offForMs = OFF_FOR_MS): (reading: Pick<LayoutReading, "why" | "window" | "panes"> | undefined, now: number) => { say: boolean; againIn?: number } {
  let since: number | undefined
  let said = ""
  return (reading, now) => {
    if (!reading?.why.length) {
      since = undefined
      return { say: false }
    }
    since ??= now
    if (now - since < offForMs) return { say: false, againIn: offForMs - (now - since) }
    const key = JSON.stringify([reading.why, reading.window, reading.panes.map((pane) => [pane.shows, pane.height, pane.width])])
    if (key === said) return { say: false }
    said = key
    return { say: true }
  }
}

/** The boxes a layout reading measures, and the lists whose children it reads. */
interface LayoutBoxes {
  sized: Set<Element>
  lists: Set<Element>
}

/**
 * What a check reads its layout from, inside `stage`: the stage, its workbench, each pane and what's directly in it,
 * each composer and every box between it and its pane, and the dock. A layout can only go off or come right by one of
 * them changing size, or a pane or a box on a composer's way coming or going.
 */
function layoutBoxes(stage: HTMLElement): LayoutBoxes {
  const sized = new Set<Element>([stage])
  const lists = new Set<Element>()
  const workbench = stage.querySelector<HTMLElement>("[data-workbench]")
  if (workbench) {
    sized.add(workbench)
    lists.add(workbench)
    for (const pane of workbench.querySelectorAll<HTMLElement>(".workbench-pane")) {
      sized.add(pane)
      lists.add(pane)
      for (const child of pane.children) sized.add(child)
      for (const composer of pane.querySelectorAll<HTMLElement>("[data-composer]"))
        for (let box: HTMLElement | null = composer; box && box !== pane; box = box.parentElement) {
          sized.add(box)
          lists.add(box)
        }
    }
  }
  const dock = stage.querySelector(".terminal-panel")
  if (dock) sized.add(dock)
  return { sized, lists }
}

/**
 * The desk says when its stage is laid out wrong, so the next time it happens there's evidence without anyone
 * catching it: a layout off for `OFF_FOR_MS` is logged once (`Stage layout off`, which the window's warnings carry to
 * the host's log, `renderer-health`) with the window's size, the workbench's, the dock's, and each pane's size and
 * what it shows, and said again only once the layout changes. A person saw the transcript squeezed into the top of
 * the window above blank space on 2026-11-11, and nothing recorded why.
 *
 * It reads the layout when it changes, never on a clock: a `ResizeObserver` on the boxes the reading measures
 * (`layoutBoxes`) and a `MutationObserver` on the lists panes and composers stand in, neither of which a streamed word
 * reaches. A layout found off is read once more when `OFF_FOR_MS` has passed; a settled one, right or already said,
 * wakes for nothing. It read every two seconds while the window showed.
 */
export function watchStageLayout(node: HTMLElement): () => void {
  const saying = layoutOffSaying()
  let timer: ReturnType<typeof setTimeout> | undefined
  let sized = new Set<Element>()
  const resized = new ResizeObserver(() => soon())
  const listed = new MutationObserver(() => soon())
  /** Watches what the layout is read from now: panes and composers come and go. */
  const watch = () => {
    const next = layoutBoxes(node)
    for (const box of sized) if (!next.sized.has(box)) resized.unobserve(box)
    for (const box of next.sized) if (!sized.has(box)) resized.observe(box)
    sized = next.sized
    listed.disconnect()
    for (const box of next.lists) listed.observe(box, { childList: true })
  }
  const check = () => {
    timer = undefined
    if (!windowShown()) return
    watch()
    const reading = readStageLayout(node)
    const verdict = saying(reading, performance.now())
    if (verdict.againIn !== undefined) timer = setTimeout(check, verdict.againIn)
    if (verdict.say) console.warn(`Stage layout off ${JSON.stringify(reading)}`)
  }
  /** A change, read once what moved with it has settled: a burst of them (a window being resized) is one reading. */
  const soon = () => {
    timer ??= setTimeout(check, SETTLE_MS)
  }
  soon()
  const unheard = onWindowShown((shown) => {
    if (shown) soon()
  })
  return () => {
    unheard()
    clearTimeout(timer)
    resized.disconnect()
    listed.disconnect()
  }
}
