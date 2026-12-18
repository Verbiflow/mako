/**
 * The permission card's page (`electron/permission-card-electron.ts`): Mako's icon to drag into System Settings' list,
 * one line saying what to do, and where each grant stands. The main process calls `makoPermissionCard.render` with
 * each state; the page asks back through its preload (`makoPermissionCardHost`) to start the drag, close, or open
 * System Settings again. Dragging hands the main process the app bundle as a file drag, as Finder would.
 */
import "./card.css"
import type { CardAsk, CardState } from "@mako/host/contracts/permission-card"

declare global {
  interface Window {
    makoPermissionCard?: { render(state: CardState): void; leave(): void }
    makoPermissionCardHost?: { ask(ask: CardAsk): void }
  }
}

const SVG = "http://www.w3.org/2000/svg"

function icon(paths: string[], strokeWidth: number): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.setAttribute("fill", "none")
  svg.setAttribute("stroke", "currentColor")
  svg.setAttribute("stroke-width", String(strokeWidth))
  svg.setAttribute("stroke-linecap", "round")
  svg.setAttribute("stroke-linejoin", "round")
  svg.setAttribute("aria-hidden", "true")
  for (const d of paths) {
    const path = document.createElementNS(SVG, "path")
    path.setAttribute("d", d)
    svg.append(path)
  }
  return svg
}

const CHECK = ["M20 6 9 17l-5-5"]
const CLOSE = ["M18 6 6 18", "M6 6l12 12"]
const CHEVRON = ["M15 18l-6-6 6-6"]

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag)
  if (className) made.className = className
  return made
}

const card = element("div", "card")
card.setAttribute("role", "dialog")
card.setAttribute("aria-live", "polite")
const well = element("div", "well")
const picture = element("img")
picture.alt = "Mako"
picture.draggable = true
const check = element("div", "check")
check.append(icon(CHECK, 2.25))
const toward = element("div", "toward")
toward.append(icon(CHEVRON, 2))
well.append(picture, check, toward)

const words = element("div", "words")
const title = element("p", "title")
const line = element("p", "line")
const reopen = element("button", "reopen")
reopen.type = "button"
reopen.textContent = "Open System Settings"
words.append(title, line, reopen)

const steps = element("ol", "steps")
const close = element("button", "close")
close.type = "button"
close.setAttribute("aria-label", "Close")
close.append(icon(CLOSE, 2))
card.append(well, words, steps, close)
document.body.append(card)

const ask = (what: CardAsk) => window.makoPermissionCardHost?.ask(what)

// The drag is the app's own: the page starts it, and the main process carries the bundle (`webContents.startDrag`).
picture.addEventListener("dragstart", (event) => {
  event.preventDefault()
  if (card.dataset.phase !== "drag") return
  card.toggleAttribute("data-dragging", true)
  ask("drag")
})
const dropped = () => card.toggleAttribute("data-dragging", false)
window.addEventListener("mouseup", dropped)
window.addEventListener("blur", dropped)
close.addEventListener("click", () => ask("close"))
reopen.addEventListener("click", () => ask("reopen"))

let shown: CardState | undefined
let swap: ReturnType<typeof setTimeout> | undefined

function drawSteps(state: CardState) {
  steps.replaceChildren(
    ...state.steps.map((each) => {
      const item = element("li")
      item.toggleAttribute("data-granted", each.granted)
      item.toggleAttribute("data-current", !each.granted && each.step === state.step && state.phase !== "done")
      item.append(element("span", "dot"), icon(CHECK, 3), each.label)
      return item
    })
  )
}

function drawWords(state: CardState) {
  title.textContent = state.title
  line.textContent = state.line
}

function render(state: CardState) {
  if (state.icon && picture.src !== state.icon) picture.src = state.icon
  card.dataset.phase = state.phase
  card.dataset.side = state.side
  card.removeAttribute("data-leaving")
  if (state.phase !== "drag") dropped()
  drawSteps(state)
  // New words fade through, so a step changing reads as a change rather than a flicker.
  if (shown && (shown.title !== state.title || shown.line !== state.line)) {
    clearTimeout(swap)
    words.toggleAttribute("data-swapping", true)
    swap = setTimeout(() => {
      drawWords(state)
      words.toggleAttribute("data-swapping", false)
    }, 120)
  } else drawWords(state)
  shown = state
  if (!card.hasAttribute("data-shown")) requestAnimationFrame(() => card.toggleAttribute("data-shown", true))
}

window.makoPermissionCard = {
  render,
  leave: () => card.toggleAttribute("data-leaving", true),
}
