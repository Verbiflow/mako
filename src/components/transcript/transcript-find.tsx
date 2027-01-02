import { memo, useCallback, useId, useEffect, useRef, useState, type RefObject } from "react"
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react"
import type { Navigation } from "./navigator-prompts"
import { FIND_SOURCE_ATTRIBUTE, findSourceOf, onSourceDrew, type FindSource } from "@/components/transcript/find-sources"

/**
 * Mako's own find for a Thread's transcript (⌘F on a Mac, Ctrl+F elsewhere). The desk's window has no find of its
 * own, and a browser's sees only what's drawn: a huge output shown whole draws only the lines near its view
 * (`WindowedLines`). This one reads the transcript's drawn text as the browser would, and each windowed output's whole
 * text from its find source, so a match far down an output is found, drawn, scrolled to and lit like any other.
 */

/** A match: a range in the drawn text, or offsets in a source's whole text. */
type RenderedMatch =
  | { kind: "drawn"; range: Range }
  | { kind: "source"; element: Element; source: FindSource; start: number; end: number }

type Match = RenderedMatch | { kind: "prompt"; id: string }

function turnOf(match: Match): string | undefined {
  if (match.kind === "prompt") return match.id
  const element = match.kind === "source" ? match.element : match.range.startContainer.parentElement
  return element?.closest<HTMLElement>("[data-exchange]")?.dataset.exchange
}

/** Merge one stop per unmounted question with the exact matches on screen. Only turns in the held
 * window qualify. A jump to an earlier index entry would read every page between it and the window. */
function withPrompts(root: HTMLElement, query: string, drawn: RenderedMatch[], navigation: Navigation): Match[] {
  const mounted = new Set(Array.from(root.querySelectorAll<HTMLElement>("[data-exchange]:not([data-unloaded])"), row => row.dataset.exchange))
  const needle = query.toLowerCase()
  const found: Match[] = []
  let at = 0
  for (const [index, prompt] of navigation.prompts.entries()) {
    if (!prompt.exchange || mounted.has(prompt.id) || !prompt.label.toLowerCase().includes(needle)) continue
    while (at < drawn.length) {
      const id = turnOf(drawn[at]!)
      const question = id && navigation.active(id)
      if (question && navigation.indexOf(question) >= index) break
      found.push(drawn[at++]!)
    }
    found.push({ kind: "prompt", id: prompt.id })
  }
  return found.concat(drawn.slice(at))
}

/** Elements whose text runs on into the next text node: a match may cross them, as one in bold mid-sentence does. */
const BLOCK = "p,li,td,th,pre,div,h1,h2,h3,h4,h5,h6,blockquote,dt,dd,summary,button,label,figcaption,[data-tree-row]"
const SKIPPED = new Set(["SCRIPT", "STYLE", "TEMPLATE", "svg", "TEXTAREA", "INPUT", "NOSCRIPT"])

/** The highlights every find bar shares: the matches, and the one stepped to. */
function highlights() {
  let all = CSS.highlights.get("mako-find")
  let current = CSS.highlights.get("mako-find-current")
  if (!all) CSS.highlights.set("mako-find", (all = new Highlight()))
  if (!current) {
    current = new Highlight()
    current.priority = 1
    CSS.highlights.set("mako-find-current", current)
  }
  return { all, current }
}

/**
 * Every match of `needle` under `root`, in the order they read, ignoring case as a browser's find does. Drawn text is
 * read node by node, a run of nodes in one block read as one string; an element that's a find source is read from its
 * source instead, and what it draws is skipped.
 */
function findMatches(root: Element, needle: string): RenderedMatch[] {
  const wanted = needle.toLowerCase()
  const matches: RenderedMatch[] = []
  if (!wanted) return matches
  let run: Text[] = []
  let runBlock: Element | null = null
  const flush = () => {
    if (!run.length) return
    const texts = run.map((node) => {
      const lower = node.data.toLowerCase()
      // A character whose lower case is longer (İ) would shift every offset after it: that node matches by its case.
      return lower.length === node.data.length ? lower : node.data
    })
    const joined = texts.join("")
    let at = joined.indexOf(wanted)
    if (at !== -1) {
      const ends: number[] = []
      let total = 0
      for (const text of texts) ends.push((total += text.length))
      const place = (offset: number, end: boolean): [Text, number] => {
        let index = 0
        while (index < ends.length - 1 && (end ? ends[index]! < offset : ends[index]! <= offset)) index += 1
        return [run[index]!, offset - (ends[index]! - texts[index]!.length)]
      }
      while (at !== -1) {
        const range = document.createRange()
        range.setStart(...place(at, false))
        range.setEnd(...place(at + wanted.length, true))
        matches.push({ kind: "drawn", range })
        at = joined.indexOf(wanted, at + wanted.length)
      }
    }
    run = []
    runBlock = null
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node instanceof Element) {
        if (node.hasAttribute("data-unloaded") || SKIPPED.has(node.tagName) || node.hasAttribute("hidden") || node.hasAttribute("data-find-skip")) return NodeFilter.FILTER_REJECT
        if (node.hasAttribute(FIND_SOURCE_ATTRIBUTE)) {
          const source = findSourceOf(node)
          if (!source) return NodeFilter.FILTER_SKIP
          flush()
          const text = source.text
          const lower = text.toLowerCase()
          const haystack = lower.length === text.length ? lower : text
          for (let at = haystack.indexOf(wanted); at !== -1; at = haystack.indexOf(wanted, at + wanted.length)) {
            matches.push({ kind: "source", element: node, source, start: at, end: at + wanted.length })
          }
          return NodeFilter.FILTER_REJECT
        }
        return NodeFilter.FILTER_SKIP
      }
      const text = node
      if (!(text instanceof Text) || !text.data) return NodeFilter.FILTER_SKIP
      const block = text.parentElement?.closest(BLOCK) ?? null
      if (block !== runBlock) flush()
      runBlock = block
      run.push(text)
      return NodeFilter.FILTER_SKIP
    },
  })
  while (walker.nextNode()) {
    // Every node is visited in `acceptNode`; none is accepted.
  }
  flush()
  // A closed peer disclosure can reveal a hit. Other hidden content still has no place to scroll to.
  return matches.filter((match) => {
    if (match.kind === "source") return true
    const element = match.range.startContainer.parentElement
    return element?.checkVisibility() !== false || element.closest("details[data-peer-messages]:not([open])")?.checkVisibility()
  })
}

/**
 * Of the transcript's own height, how much at its top and at its bottom doesn't count as in view: the find bar stands
 * over its top, and the jump button, the Shiver card and notices over its bottom.
 */
const CLEAR_TOP = 0.15
const CLEAR_BOTTOM = 0.3

/**
 * Scrolls each box from the range's out to `stop` (the transcript) so the range is in view in each, standing in the
 * middle of any it had to move; in the transcript, in view means clear of what stands over its edges.
 */
function scrollRangeIntoView(range: Range, stop: Element) {
  const start = range.startContainer
  for (let box = start instanceof Element ? start : start.parentElement; box; box = box.parentElement) {
    const style = getComputedStyle(box)
    if (/(auto|scroll)/.test(style.overflowY) && box.scrollHeight > box.clientHeight + 1) {
      const at = range.getBoundingClientRect()
      const frame = box.getBoundingClientRect()
      const [top, bottom] = box === stop ? [frame.top + frame.height * CLEAR_TOP, frame.bottom - frame.height * CLEAR_BOTTOM] : [frame.top, frame.bottom]
      if (at.top < top || at.bottom > bottom) box.scrollTop += at.top - frame.top - (frame.height - at.height) / 2
    }
    if (/(auto|scroll)/.test(style.overflowX) && box.scrollWidth > box.clientWidth + 1) {
      const at = range.getBoundingClientRect()
      const frame = box.getBoundingClientRect()
      if (at.left < frame.left || at.right > frame.right) box.scrollLeft += at.left - frame.left - (frame.width - at.width) / 2
    }
    if (box === stop) break
  }
}

/**
 * The transcript a find key is for: the one the focus is in or beside (its pane's composer), else the first one on
 * screen. None while a dialog the transcript isn't in holds the focus: the palette or Settings has its own keys.
 */
function transcriptFor(focus: Element | null): Element | null {
  const all = [...document.querySelectorAll("[data-transcript-viewport]")].filter((each) => each.checkVisibility())
  if (!all.length) return null
  const dialog = focus?.closest("[role=dialog],[aria-modal=true]")
  if (dialog && !all.some((each) => dialog.contains(each))) return null
  for (let node = focus; node && node !== document.body; node = node.parentElement) {
    const inside = all.filter((each) => node.contains(each))
    if (inside.length === 1) return inside[0]!
    if (inside.length > 1) break
  }
  return all[0]!
}

const isMac = globalThis.navigator?.platform.toLowerCase().includes("mac") ?? false

/** ⌘F on a Mac, Ctrl+F elsewhere. */
function isFindKey(event: KeyboardEvent): boolean {
  return event.key.toLowerCase() === "f" && (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey
}

/** ⌘G and ⇧⌘G on a Mac (F3 elsewhere too): the next and the previous match while the bar is open. */
function stepKey(event: KeyboardEvent): -1 | 1 | 0 {
  if (event.key === "F3") return event.shiftKey ? -1 : 1
  if (event.key.toLowerCase() === "g" && (isMac ? event.metaKey : event.ctrlKey) && !event.altKey) return event.shiftKey ? -1 : 1
  return 0
}

/** How long typing pauses before the transcript is searched again, and how often a changing page is. */
const QUIET_MS = 90

/**
 * The find bar over a transcript, closed until its find key. `viewport` is the transcript's scroll box, searched and
 * scrolled; `onReveal` tells the transcript a match is being scrolled to, as a reader's own move, so it stops following
 * its end and keeps the place.
 */
export const TranscriptFind = memo(function TranscriptFind({ viewport, onReveal, timeline }: {
  viewport: RefObject<HTMLElement | null>
  onReveal: () => void
  timeline: RefObject<{ navigation: Navigation; jump: (id: string) => void }>
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [state, setState] = useState<{ count: number; current: number }>({ count: 0, current: -1 })
  const scopeId = useId()
  const input = useRef<HTMLInputElement>(null)
  const waiting = useRef<string | undefined>(undefined)
  const matches = useRef<Match[]>([])
  const current = useRef(-1)
  const returnFocus = useRef<HTMLElement | null>(null)
  const reveal = useRef(onReveal)
  reveal.current = onReveal

  /** Lights every match drawn now, and the current one apart. */
  const light = useCallback(() => {
    const lit = highlights()
    for (const range of ownRanges.current) {
      lit.all.delete(range)
      lit.current.delete(range)
    }
    ownRanges.current = []
    const add = (range: Range, isCurrent: boolean) => {
      ownRanges.current.push(range)
      ;(isCurrent ? lit.current : lit.all).add(range)
    }
    const bySource = new Map<FindSource, ReadonlyArray<readonly [number, number]>>()
    matches.current.forEach((match, index) => {
      if (match.kind === "prompt") return
      if (match.kind === "drawn") return add(match.range, index === current.current)
      const spans = bySource.get(match.source) ?? match.source.drawn()
      bySource.set(match.source, spans)
      if (!spans.some(([start, end]) => match.start >= start && match.end <= end)) return
      const range = match.source.range(match.start, match.end)
      if (range) add(range, index === current.current)
    })
  }, [])
  const ownRanges = useRef<Range[]>([])

  /** Searches again; the match stepped to stays current when it's still there, else the nearest after it. */
  const search = useCallback((needle: string, keep: boolean) => {
    const root = viewport.current
    const before = keep ? matches.current[current.current] : undefined
    const found = root && needle ? withPrompts(root, needle, findMatches(root, needle), timeline.current.navigation) : []
    let index = found.length ? 0 : -1
    if (before && found.length) {
      const same = found.findIndex((match) =>
        before.kind === "prompt" ? turnOf(match) === before.id :
        match.kind === "drawn" && before.kind === "drawn"
          ? match.range.compareBoundaryPoints(Range.START_TO_START, before.range) === 0
          : match.kind === "source" && before.kind === "source" && match.element === before.element && match.start === before.start
      )
      index = same !== -1 ? same : Math.min(current.current, found.length - 1)
    } else if (found.length && root) {
      // A new query starts at the first match from the top of what's in view, as a browser's find does.
      const top = root.getBoundingClientRect().top
      const first = found.findIndex((match) => match.kind === "prompt" ? false : match.kind === "source" ? match.element.getBoundingClientRect().bottom >= top : match.range.getBoundingClientRect().bottom >= top)
      index = first === -1 ? 0 : first
    }
    matches.current = found
    current.current = index
    setState({ count: found.length, current: index })
    light()
    return index
  }, [viewport, light, timeline])

  const show = useCallback((index: number) => {
    const match = matches.current[index]
    const root = viewport.current
    if (!match || !root) return
    reveal.current()
    waiting.current = match.kind === "prompt" ? match.id : undefined
    if (match.kind === "prompt") {
      timeline.current.jump(match.id)
      return
    }
    const range = match.kind === "drawn" ? match.range : match.source.reveal(match.start, match.end)
    if (range) {
      // The browser opens a matching disclosure for native Find. Our range walk must do the same before measuring.
      const peers = range.startContainer.parentElement?.closest<HTMLDetailsElement>("details[data-peer-messages]")
      if (peers) peers.open = true
      // WebKit can still skip the offscreen turn after opening its disclosure. A zero rect would scroll
      // toward the start and unmount the very match we found. Lay out just this turn for the measurement.
      const turn = peers?.closest<HTMLElement>("[data-exchange]")
      if (turn && !range.getBoundingClientRect().height) {
        const previous = turn.style.contentVisibility
        turn.style.contentVisibility = "visible"
        try {
          scrollRangeIntoView(range, root)
        } finally {
          turn.style.contentVisibility = previous
        }
      } else scrollRangeIntoView(range, root)
    }
    light()
  }, [viewport, light, timeline])

  const step = useCallback((by: -1 | 1) => {
    const count = matches.current.length
    if (!count) return
    current.current = (current.current + by + count) % count
    setState({ count, current: current.current })
    show(current.current)
  }, [show])

  const close = useCallback(() => {
    waiting.current = undefined
    setOpen(false)
    matches.current = []
    current.current = -1
    setState({ count: 0, current: -1 })
    light()
    const back = returnFocus.current
    returnFocus.current = null
    if (back?.isConnected) back.focus({ preventScroll: true })
    else viewport.current?.focus({ preventScroll: true })
  }, [light, viewport])

  // The find key opens the bar on the transcript it's for, or goes back to its field and selects what's in it; in the
  // field already, it's left to the browser, so the web client keeps its find over the whole page.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      if (isFindKey(event)) {
        const root = viewport.current
        if (!root || transcriptFor(document.activeElement) !== root) return
        // Pressed again in the bar's own field, the key is the browser's: in a browser, its find over the whole page.
        if (document.activeElement === input.current) return
        event.preventDefault()
        if (!open && document.activeElement instanceof HTMLElement && document.activeElement !== input.current) returnFocus.current = document.activeElement
        setOpen(true)
        requestAnimationFrame(() => {
          input.current?.focus()
          input.current?.select()
        })
        return
      }
      const by = open ? stepKey(event) : 0
      if (by && viewport.current && transcriptFor(document.activeElement) === viewport.current) {
        event.preventDefault()
        step(by)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, step, viewport])

  // Typing searches once it pauses, and lands on the first match from what's in view.
  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => {
      const index = search(query, false)
      if (index >= 0) show(index)
    }, QUIET_MS)
    return () => clearTimeout(timer)
  }, [open, query, search, show])

  // While open, the transcript's changes (turns drawn as it scrolls, an answer streaming) are searched again, keeping
  // the current match; a windowed output drawing other lines only lights what it now draws.
  useEffect(() => {
    const root = viewport.current
    if (!open || !root || !query) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new MutationObserver((records) => {
      if (records.every((record) => (record.target instanceof Element ? record.target : record.target.parentElement)?.closest(`[${FIND_SOURCE_ATTRIBUTE}]`))) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        const index = search(query, true)
        // The jump may draw a placeholder before the answer. Only the requested turn can finish it.
        const selected = matches.current[index]
        if (!waiting.current) return
        if (!selected || turnOf(selected) !== waiting.current) waiting.current = undefined
        else if (selected.kind !== "prompt") show(index)
      }, QUIET_MS)
    })
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    const stop = onSourceDrew((element) => {
      if (root.contains(element)) light()
    })
    return () => {
      observer.disconnect()
      stop()
      clearTimeout(timer)
    }
  }, [open, query, search, show, light, viewport])

  useEffect(() => () => {
    const lit = highlights()
    for (const range of ownRanges.current) {
      lit.all.delete(range)
      lit.current.delete(range)
    }
  }, [])

  if (!open) return null
  const said = !query ? "" : state.count === 0 ? "No matches" : `${state.current + 1} of ${state.count.toLocaleString()}`
  return (
    <div
      role="search"
      aria-label="Find in conversation"
      data-transcript-find=""
      className="absolute top-2 right-4 z-20 flex h-8 max-w-[calc(100%-2rem)] items-center gap-1 bg-raised pr-1 pl-2.5 text-ui shadow-(--elevation-raised)"
    >
      <span id={scopeId} className="absolute top-full right-0 w-full bg-raised px-2 py-1 text-label text-muted-foreground">
        Searches loaded question previews and answers on screen.
      </span>
      <input
        ref={input}
        type="search"
        value={query}
        onChange={(event) => {
          waiting.current = undefined
          matches.current = []
          light()
          setQuery(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            // Enter before the pause's search ran searches now, then steps.
            if (matches.current.length === 0 && query) {
              const index = search(query, false)
              if (index >= 0) show(index)
              return
            }
            step(event.shiftKey ? -1 : 1)
          } else if (event.key === "Escape") {
            event.preventDefault()
            event.stopPropagation()
            close()
          }
        }}
        placeholder="Find"
        aria-label="Find in conversation"
        aria-describedby={`transcript-find-count ${scopeId}`}
        spellCheck={false}
        autoComplete="off"
        className="w-48 min-w-0 bg-transparent text-ui placeholder:text-faint focus:outline-none [&::-webkit-search-cancel-button]:hidden"
      />
      <span id="transcript-find-count" role="status" aria-live="polite" data-transcript-find-count="" className="min-w-14 text-right text-label whitespace-nowrap text-faint tabular-nums">
        {said}
      </span>
      <button type="button" aria-label="Previous match" disabled={!state.count} onClick={() => step(-1)} className="pressable p-1 text-muted-foreground hover:text-foreground disabled:opacity-40">
        <ChevronUpIcon className="size-3.5" />
      </button>
      <button type="button" aria-label="Next match" disabled={!state.count} onClick={() => step(1)} className="pressable p-1 text-muted-foreground hover:text-foreground disabled:opacity-40">
        <ChevronDownIcon className="size-3.5" />
      </button>
      <button type="button" aria-label="Close find" onClick={close} className="pressable p-1 text-muted-foreground hover:text-foreground">
        <XIcon className="size-3.5" />
      </button>
    </div>
  )
})
