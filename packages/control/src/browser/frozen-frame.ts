interface Box { x: number; y: number; width: number; height: number }

// This runs only in the tab's isolated world. No markup, URLs, accessible names, values,
// selectors or text leave the page. A target is a rectangle on this picture, never a locator.
export function surveyFrame(key: string) {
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
  const hidden = new Set<Node>()
  const tracked = new Map<Element, DOMRect>()
  const fields = "input,select,textarea,[contenteditable],[data-private],iframe,frame,object,embed,video,canvas,foreignObject"
  let remaining = 20_000
  for (const root of roots) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      if (--remaining < 0) return null
      if (!(node instanceof Element)) continue
      const tag = node.localName
      if (node.shadowRoot) roots.push(node.shadowRoot)
      const mask = node.matches(fields) || (tag.includes("-") && !node.shadowRoot) ||
        (node.parentNode && hidden.has(node.parentNode))
      if (mask) {
        hidden.add(node)
        if (node.shadowRoot) hidden.add(node.shadowRoot)
        if (hidden.size > 512) return null
      } else if (targets.length >= 1200 || !/^(a|button|label|h[1-6]|p|li|img|article|section|nav|header|footer|td|th|span|div|svg)$/.test(tag)) continue
      const r = node.getBoundingClientRect()
      if (mask) tracked.set(node, r)
      if (!r.width || !r.height || r.bottom <= 0 || r.right <= 0 || r.left >= view.width || r.top >= view.height) continue
      const x = Math.max(0, mask ? Math.floor(r.left) - 4 : Math.ceil(r.left))
      const y = Math.max(0, mask ? Math.floor(r.top) - 4 : Math.ceil(r.top))
      const width = Math.min(view.width, mask ? Math.ceil(r.right) + 4 : Math.floor(r.right)) - x
      const height = Math.min(view.height, mask ? Math.ceil(r.bottom) + 4 : Math.floor(r.bottom)) - y
      if (mask) masks.push({ x, y, width, height })
      else if (width >= 6 && height >= 6 && width * height < view.width * view.height * 0.6) {
        tracked.set(node, r)
        targets.push({ x, y, width, height, tag })
      }
    }
  }
  let changed = false
  const markChanged = () => {
    changed = true
    observer.disconnect()
    tracked.clear()
  }
  const observer = new MutationObserver(markChanged)
  for (const root of roots) observer.observe(root, { subtree: true, attributes: true, characterData: true, childList: true })
  const original = JSON.stringify(view)
  const url = location.href
  const close = () => {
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
