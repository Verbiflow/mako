/*
 * Where one setting is drawn, so a search, the palette or a line elsewhere ("Settings › Projects & Git › Depth") lands on that
 * row and not only on its section. A deep link names it after its section, `git#depth`, as it named a group before.
 */

/** A setting's anchor from its name: "Show reasoning" → `show-reasoning`. Stable while the name is. */
export function settingAnchor(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

/** What a reveal is told to find: the anchor, and the name it's drawn under when no element carries the anchor. */
export interface SettingTarget {
  anchor: string
  title?: string
}

/**
 * What a setting's name may be drawn in, for one whose markup carries no anchor of its own: a heading, a label, or a
 * row's name in its weight. Only a whole name equal to the one asked for counts, so a sentence never does.
 */
export const NAMED = "[data-setting-title], h3, h4, legend, label, .font-medium, p.text-ui"
/** What a name heads, the nearest first: its row, a card's row, a list's item, its section. */
const HEADS = "[data-setting-row], [data-list-card-row], [role=listitem], section"

/** The element drawn for `target` inside `root`: its row's anchor, an element of that id, or a heading of its name. */
export function findSetting(root: ParentNode, target: SettingTarget): HTMLElement | null {
  const escaped = CSS.escape(target.anchor)
  const marked = root.querySelector<HTMLElement>(`[data-setting-row="${escaped}"]`)
  if (marked) return marked
  // A group's id is often its heading's: what it heads is what's shown.
  const byId = root.querySelector<HTMLElement>(`#${escaped}`)
  if (byId) return byId.matches(HEADS) ? byId : (byId.closest<HTMLElement>(HEADS) ?? byId)
  const names = new Set([target.anchor, ...(target.title ? [settingAnchor(target.title)] : [])])
  for (const named of root.querySelectorAll<HTMLElement>(NAMED)) {
    if (!names.has(settingAnchor(named.textContent ?? ""))) continue
    return named.closest<HTMLElement>(HEADS) ?? named.parentElement ?? named
  }
  return null
}

/** How long a reveal looks for its row: a section reads what it shows as it opens, and draws its rows once it has. */
const FIND_FOR_MS = 3_000

/**
 * Scrolls the setting into the middle of its pane and lights it for a moment (`data-setting-reveal`, a tone fill that
 * fades). Looks again each frame until the section has drawn it, for at most `FIND_FOR_MS`. Returns a stop.
 */
export function revealSetting(target: SettingTarget, root: () => ParentNode | null = () => document): () => void {
  const until = performance.now() + FIND_FOR_MS
  let frame = 0
  let fade: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const look = () => {
    const scope = root()
    const found = scope ? findSetting(scope, target) : null
    if (!found) {
      if (performance.now() < until) frame = requestAnimationFrame(look)
      return
    }
    // A section arriving slides into place: scrolled before it rests, the row would land a few pixels off.
    const arriving = document.getAnimations().filter((animation) => animation.playState === "running" && animation.effect instanceof KeyframeEffect && animation.effect.target instanceof Node && animation.effect.target.contains(found))
    void Promise.all(arriving.map((animation) => animation.finished.catch(() => undefined))).then(() => {
      if (!stopped) light(found)
    })
  }
  const light = (found: HTMLElement) => {
    found.scrollIntoView({ block: found.matches("section") ? "start" : "center" })
    // Lit again when asked again: the attribute leaves, a frame passes, it comes back and its animation replays.
    found.removeAttribute("data-setting-reveal")
    frame = requestAnimationFrame(() => {
      found.setAttribute("data-setting-reveal", "")
      fade = setTimeout(() => found.removeAttribute("data-setting-reveal"), REVEAL_MS)
    })
  }
  frame = requestAnimationFrame(look)
  return () => {
    stopped = true
    cancelAnimationFrame(frame)
    if (fade) clearTimeout(fade)
  }
}

/** As long as `setting-reveal` runs in `index.css`. */
export const REVEAL_MS = 2_200
