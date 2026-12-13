// Both review tools run this function in an isolated world. Visit each open shadow tree
// before the host's light children. A slot (including one forwarded through another
// slot) then has its privacy mark before any assigned element or text needs it.
export function scanReview(
  root: Document | Element,
  visit: (node: Element | Range, hidden: boolean) => boolean,
  options: { frozen?: boolean; shadow?: (root: ShadowRoot) => void } = {},
): boolean {
  const fields = "input,select,textarea,[contenteditable],[data-private]"
  const opaque = "iframe,frame,object,embed,video,canvas,foreignObject"
  const protectedNodes = new Set<Node>()
  let privateSlot = false
  const walker = (start: Node) => document.createTreeWalker(start, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  const stack = [walker(root)]
  let roots = 256
  const enter = (shadow: ShadowRoot) => {
    options.shadow?.(shadow)
    stack.push(walker(shadow))
  }
  const chip = root instanceof Element
  if (chip) {
    if (root instanceof HTMLSlotElement) return false
    // For a single chip, inspect only its ancestors and subtree. A slot adds
    // ancestors between a light child and its DOM parent, the shadow host.
    let depth = 256
    for (let node: Node | null = root; node; ) {
      if (--depth < 0) return false
      if (node instanceof Element) {
        if (node.matches(fields)) return false
        node = node.assignedSlot ?? node.parentNode
      } else if (node instanceof ShadowRoot) {
        if (--roots < 0) return false
        options.shadow?.(node)
        node = node.host
      } else node = node.parentNode
    }
    if (root.shadowRoot) {
      if (--roots < 0) return false
      enter(root.shadowRoot)
    }
  }
  let remaining = 20_000
  let boxes = options.frozen ? 512 : 256
  while (stack.length) {
    const current = stack[stack.length - 1]!
    const node = current.nextNode()
    if (!node) {
      stack.pop()
      continue
    }
    if (--remaining < 0) return false
    if (!(node instanceof Element || node instanceof Text)) continue
    // A wrapper inside a shadow tree may get its accessible name from nodes
    // outside this chip's subtree. Don't describe it on incomplete evidence.
    if (chip && node instanceof HTMLSlotElement && node.getRootNode() instanceof ShadowRoot &&
      node.getRootNode() === root.getRootNode()) return false
    const slot = privateSlot ? node.assignedSlot : null
    const inherited = protectedNodes.has(node.parentNode!) || (slot !== null && protectedNodes.has(slot))
    if (node instanceof Text) {
      if (!inherited) continue
      if (--boxes < 0) return false
      const range = document.createRange()
      range.selectNodeContents(node)
      if (!visit(range, true)) return false
      continue
    }
    const shadow = node.shadowRoot
    if (shadow && --roots < 0) return false
    const hidden = inherited || node.matches(fields) || Boolean(options.frozen &&
      (node.matches(opaque) || (node.localName.includes("-") && !shadow)))
    if (hidden) {
      if (--boxes < 0) return false
      if (node instanceof HTMLSlotElement) privateSlot = true
      protectedNodes.add(node)
      if (shadow) {
        if (options.frozen && --boxes < 0) return false
        protectedNodes.add(shadow)
      }
    }
    if (!visit(node, hidden)) return false
    if (shadow) enter(shadow)
  }
  return true
}
