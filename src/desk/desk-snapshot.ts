/**
 * The last desk this window drew, shown the moment the next one starts and taken away once the live desk has drawn
 * its own (`docs/renderer-loading.md`, "The last desk, drawn first").
 *
 * A desk can't draw itself until the host answers its boot and the open Thread's newest page: on a cold start that is
 * the host's whole start, seconds of an empty "New thread" in place of what the person left. So the window keeps a copy
 * of its own page (`#root`'s markup, each scrolled box's offset, the root's theme) and the next start paints that copy,
 * inert, over the page before React or the host has done anything. It is a picture: nothing in it can be pressed, and
 * the live desk replaces it whole.
 *
 * Kept only against the stylesheet it was drawn with (its hashed file name): a copy from another build would be
 * drawn with rules it wasn't made for. Only the desktop keeps one, where a window's storage is its profile's own.
 */

import { z } from "zod"

const KEY = "mako:desk-snapshot"
/** The layer the copy is drawn in, over the page. */
export const SNAPSHOT_LAYER = "desk-snapshot"
/** Marks a scrolled box in the copy with its offset (`top,left` or `end,left`), put back once it's drawn. */
const SCROLLED = "data-snapshot-scroll"
/** A copy larger than this isn't kept: reading it back would cost the start more than it saves. */
const MAX_CHARS = 2_000_000
/** What the copy never holds: what plays, paints by script or loads another page shows nothing from markup alone. */
const DROPPED = "script,iframe,webview,video,audio,canvas,object,embed"

const DeskSnapshotSchema = z.object({ sheet: z.string(), html: z.string(), rootClass: z.string(), rootStyle: z.string() })
type DeskSnapshot = z.infer<typeof DeskSnapshotSchema>

/** The stylesheet this build draws with: its file name changes with every build. None while Vite serves the desk. */
function stylesheet(): string | undefined {
  return document.querySelector<HTMLLinkElement>("link[rel=stylesheet]")?.href || undefined
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

/** Keeps a copy of the desk as it's drawn now, for the next start. Never a copy of the copy. */
export function keepDeskSnapshot(): void {
  const root = document.getElementById("root")
  const sheet = stylesheet()
  const store = storage()
  if (!root || !sheet || !store || document.getElementById(SNAPSHOT_LAYER) || !root.firstElementChild) return
  const scrolled: Element[] = []
  for (const element of root.querySelectorAll("*")) {
    if (element.scrollTop || element.scrollLeft) {
      // The copy lays out even the skipped turns above the reader. Their heights can put the newest
      // turn thousands of pixels beyond the saved offset. Keep a transcript at its end through resize.
      const atEnd = element.hasAttribute("data-transcript-viewport") &&
        Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop) <= 1
      element.setAttribute(SCROLLED, `${atEnd ? "end" : element.scrollTop},${element.scrollLeft}`)
      scrolled.push(element)
    }
  }
  const copy = document.createElement("div")
  for (const child of root.childNodes) copy.append(child.cloneNode(true))
  for (const element of scrolled) element.removeAttribute(SCROLLED)
  for (const element of copy.querySelectorAll(DROPPED)) element.remove()
  for (const element of copy.querySelectorAll("*")) {
    for (const name of element.getAttributeNames()) if (name.startsWith("on")) element.removeAttribute(name)
    // A blob's address dies with the page that made it.
    if (element.getAttribute("src")?.startsWith("blob:")) element.removeAttribute("src")
  }
  // React writes a field's value as its attribute too, and a field can hold a key being pasted: the copy is kept on
  // disk, so it keeps no field's value.
  for (const field of copy.querySelectorAll("input")) field.removeAttribute("value")
  const html = copy.innerHTML
  if (html.length > MAX_CHARS) return
  const snapshot: DeskSnapshot = {
    sheet,
    html,
    rootClass: document.documentElement.className,
    rootStyle: document.documentElement.getAttribute("style") ?? "",
  }
  try {
    store.setItem(KEY, JSON.stringify(snapshot))
  } catch {
    // Storage full: the next start draws as it always did.
    store.removeItem(KEY)
  }
}

function readSnapshot(): DeskSnapshot | undefined {
  const store = storage()
  const sheet = stylesheet()
  if (!store || !sheet) return undefined
  try {
    const kept = DeskSnapshotSchema.safeParse(JSON.parse(store.getItem(KEY) ?? "null"))
    return kept.success && kept.data.sheet === sheet ? kept.data : undefined
  } catch {
    return undefined
  }
}

/**
 * Draws the last desk's copy over the page, inert, before anything else runs. The live desk takes it away
 * (`releaseDeskSnapshot`). Returns whether there was one to draw.
 */
export function showDeskSnapshot(): boolean {
  const snapshot = readSnapshot()
  if (!snapshot || document.getElementById(SNAPSHOT_LAYER)) return false
  const page = document.documentElement
  // The theme the desk set on the root, until the desk sets its own.
  if (!page.className) page.className = snapshot.rootClass
  if (!page.getAttribute("style") && snapshot.rootStyle) page.setAttribute("style", snapshot.rootStyle)
  const layer = document.createElement("div")
  layer.id = SNAPSHOT_LAYER
  layer.inert = true
  layer.setAttribute("aria-hidden", "true")
  layer.innerHTML = snapshot.html
  document.body.prepend(layer)
  restoreScroll(layer)
  // The window opens at its default size and is fitted to the screen after: an offset put back at the taller size is
  // cut short by the box's end, so it's put back again at each size until the copy goes.
  window.addEventListener("resize", restoreOnResize)
  return true
}

function restoreScroll(layer: HTMLElement): void {
  for (const element of layer.querySelectorAll<HTMLElement>(`[${SCROLLED}]`)) {
    const [top, left] = (element.getAttribute(SCROLLED) ?? "").split(",")
    element.scrollTop = top === "end" ? element.scrollHeight : Number(top)
    element.scrollLeft = Number(left ?? 0)
  }
}

function restoreOnResize(): void {
  const layer = document.getElementById(SNAPSHOT_LAYER)
  if (layer) restoreScroll(layer)
}

/** Takes the copy away: the live desk has drawn, or can't. */
export function releaseDeskSnapshot(): void {
  window.removeEventListener("resize", restoreOnResize)
  document.getElementById(SNAPSHOT_LAYER)?.remove()
}
