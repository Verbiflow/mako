import type { scanReview } from "./review-privacy.js"

interface Box { x: number; y: number; width: number; height: number }

// This runs only in the tab's isolated world. No markup, URLs, accessible names, values,
// selectors or text leave the page. A target is a rectangle on this picture, never a locator.
export function surveyFrame(key: string, scan: typeof scanReview) {
  if (!["http:", "https:", "file:"].includes(location.protocol)) return null
  const viewport = () => {
    const view = visualViewport
    if (!view || view.scale !== 1 || view.offsetLeft || view.offsetTop) return null
    return { width: Math.floor(view.width), height: Math.floor(view.height), x: scrollX, y: scrollY, dpr: devicePixelRatio }
  }
  const view = viewport()
  if (!view || view.width < 32 || view.height < 32 || view.width * view.height > 8_000_000) return null
  const targets: Array<Box & { tag: string }> = []
  const masks: Box[] = []
  const roots: (Document | ShadowRoot)[] = [document]
  const tracked = new Map<Element | Range, DOMRect>()
  // Text can paint outside a narrow box, or have no parent box at all with display: contents.
  const hide = (source: Element | Range) => {
    const r = source.getBoundingClientRect()
    tracked.set(source, r)
    const x = Math.max(0, Math.floor(r.left) - 4)
    const y = Math.max(0, Math.floor(r.top) - 4)
    const width = Math.min(view.width, Math.ceil(r.right) + 4) - x
    const height = Math.min(view.height, Math.ceil(r.bottom) + 4) - y
    if (r.width && r.height && width > 0 && height > 0) masks.push({ x, y, width, height })
  }
  const complete = scan(document, (node, hidden) => {
    if (hidden) hide(node)
    if (hidden || !(node instanceof Element)) return true
    const tag = node.localName
    if (targets.length >= 1200 || !/^(a|button|label|h[1-6]|p|li|img|article|section|nav|header|footer|td|th|span|div|svg)$/.test(tag)) return true
    const r = node.getBoundingClientRect()
    if (!r.width || !r.height || r.bottom <= 0 || r.right <= 0 || r.left >= view.width || r.top >= view.height) return true
    const x = Math.max(0, Math.ceil(r.left))
    const y = Math.max(0, Math.ceil(r.top))
    const width = Math.min(view.width, Math.floor(r.right)) - x
    const height = Math.min(view.height, Math.floor(r.bottom)) - y
    if (width >= 6 && height >= 6 && width * height < view.width * view.height * 0.6) {
      tracked.set(node, r)
      targets.push({ x, y, width, height, tag })
    }
    return true
  }, { frozen: true, shadow: (root) => roots.push(root) })
  if (!complete) return null
  const slots = new AbortController()
  let changed = false
  const markChanged = () => {
    changed = true
    slots.abort()
    observer.disconnect()
    tracked.clear()
  }
  const observer = new MutationObserver(markChanged)
  for (const root of roots) {
    observer.observe(root, { subtree: true, attributes: true, characterData: true, childList: true })
    // Manual assignment can change what a slot shows without a DOM mutation.
    if (root instanceof ShadowRoot) root.addEventListener("slotchange", markChanged, { capture: true, signal: slots.signal })
  }
  const original = JSON.stringify(view)
  const url = location.href
  const close = () => {
    slots.abort()
    observer.disconnect()
    clearTimeout(timeout)
    Reflect.deleteProperty(globalThis, key)
  }
  const timeout = setTimeout(close, 600_000)
  Object.defineProperty(globalThis, key, { configurable: true, value: {
    close,
    changed() {
      if (observer.takeRecords().length || location.href !== url || JSON.stringify(viewport()) !== original) changed = true
      for (const [node, rect] of tracked) {
        const now = node.getBoundingClientRect()
        if (now.x !== rect.x || now.y !== rect.y || now.width !== rect.width || now.height !== rect.height) changed = true
      }
      if (changed) markChanged()
      return changed
    },
  } })
  return { ...view, masks, targets }
}
