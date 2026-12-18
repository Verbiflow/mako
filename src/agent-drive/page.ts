/**
 * The page of the desktop's drive overlay (`electron/agent-drive-electron.ts`): one script for both of a drive's
 * windows, `?part=glow` (the glow around the window an agent drives) and `?part=bar` (the bar under it, with Stop, and
 * Resume while paused). The main process calls `makoAgentDrive` with the drive's state and each input as it lands.
 *
 * At rest nothing moves: the glow is still, and only an input landing lifts it once, briefly, in 30 steps a second.
 */
import { GLOW_REACH, type AgentDriveBarMessage, type AgentDriveUpdate } from "@mako/host/contracts/agent-drive"

interface DrivePage {
  update(update: AgentDriveUpdate): void
  leave(): void
}

declare global {
  interface Window {
    makoAgentDrive?: DrivePage
    makoAgentDriveBar?: { say(message: AgentDriveBarMessage): void }
  }
}

const query = new URLSearchParams(location.search)
const part = query.get("part") === "bar" ? "bar" : "glow"
const theme = query.get("theme")
const light = matchMedia("(prefers-color-scheme: light)")
const applyTheme = () => document.documentElement.classList.toggle("light", theme ? theme === "light" : light.matches)
applyTheme()
if (!theme) light.addEventListener("change", applyTheme)
document.documentElement.style.setProperty("--reach", `${GLOW_REACH}px`)

const root = document.createElement("div")
root.className = part
document.body.append(root)

function element(tag: string, className: string, text?: string) {
  const made = document.createElement(tag)
  made.className = className
  if (text) made.textContent = text
  root.append(made)
  return made
}

let lift: HTMLElement | undefined
if (part === "glow") {
  element("div", "rim")
  lift = element("div", "lift")
} else {
  element("span", "dot")
  element("span", "words words-active", "Mako is using this window")
  element("span", "words words-paused", "Mako paused")
  const resume = element("button", "resume", "Resume")
  const stop = element("button", "stop", "Stop")
  resume.addEventListener("click", () => window.makoAgentDriveBar?.say({ press: "resume" }))
  stop.addEventListener("click", () => window.makoAgentDriveBar?.say({ press: "stop" }))
  // The window is sized to the bar and the room its shadow takes (the body's padding), and follows it as words change.
  new ResizeObserver(() => {
    const box = document.body.getBoundingClientRect()
    window.makoAgentDriveBar?.say({ size: { width: Math.ceil(box.width), height: Math.ceil(box.height) } })
  }).observe(root)
}

let shown = false
window.makoAgentDrive = {
  update({ state, acted }) {
    root.dataset.state = state
    if (!shown) {
      shown = true
      // The next frame, so the arrival transitions from where it starts.
      requestAnimationFrame(() => {
        root.dataset.shown = ""
      })
    }
    if (acted && lift && state === "active") {
      // Restarted from its start for each input: removing the attribute and reading layout ends the last lift.
      delete lift.dataset.lift
      void lift.offsetWidth
      lift.dataset.lift = ""
    }
  },
  leave() {
    root.dataset.leaving = ""
  },
}
