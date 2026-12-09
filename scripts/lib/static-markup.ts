/**
 * `renderToStaticMarkup`'s output as a tree, for a test in Node with no DOM: each element's tag, attributes, children
 * and text, and a match for the simple selectors a component's own lookups use (`tag`, `.class`, `[attr]`,
 * `[attr="value"]`, `tag.class`, a list of them by commas). React writes well-formed markup, so tags open and close in
 * order; void tags close at once. A run of text is a node of its own, tagged `#text`.
 */
export interface MarkupNode {
  tag: string
  attrs: Record<string, string>
  children: MarkupNode[]
  /** A `#text` node's text, decoded. */
  text?: string
}

const TEXT = "#text"
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"])
const ENTITIES = new Map([["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["#x27", "'"], ["#39", "'"], ["nbsp", " "]])

function decode(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
    const named = ENTITIES.get(name)
    if (named !== undefined) return named
    if (name.startsWith("#x")) return String.fromCodePoint(Number.parseInt(name.slice(2), 16))
    if (name.startsWith("#")) return String.fromCodePoint(Number.parseInt(name.slice(1), 10))
    return whole
  })
}

export function parseMarkup(html: string): MarkupNode {
  const root: MarkupNode = { tag: "#root", attrs: {}, children: [] }
  const stack = [root]
  const pattern = /<!--[\s\S]*?-->|<\/([a-z0-9-]+)\s*>|<([a-z0-9-]+)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/gi
  for (const match of html.matchAll(pattern)) {
    const top = stack.at(-1)!
    if (match[1]) {
      stack.pop()
    } else if (match[2]) {
      const attrs: Record<string, string> = {}
      for (const attr of (match[3] ?? "").matchAll(/([^\s=>/]+)(?:="([^"]*)")?/g)) attrs[attr[1]!] = decode(attr[2] ?? "")
      const node: MarkupNode = { tag: match[2].toLowerCase(), attrs, children: [] }
      top.children.push(node)
      if (!match[4] && !VOID.has(node.tag)) stack.push(node)
    } else if (match[5]) {
      top.children.push({ tag: TEXT, attrs: {}, children: [], text: decode(match[5]) })
    }
  }
  return root
}

/** Everything a node reads as, its text nodes joined as the page runs them together. */
export function textOf(node: MarkupNode): string {
  return node.tag === TEXT ? (node.text ?? "") : node.children.map(textOf).join("")
}

/** Every element under `node`, in document order; text nodes aren't elements. */
export function* elements(node: MarkupNode): Generator<MarkupNode> {
  for (const child of node.children) {
    if (child.tag === TEXT) continue
    yield child
    yield* elements(child)
  }
}

function matchesOne(node: MarkupNode, selector: string): boolean {
  const parts = selector.trim().match(/^([a-z0-9]*)((?:\.[\w-]+)*)((?:\[[\w-]+(?:="[^"]*")?\])*)$/i)
  if (!parts) throw new Error(`Not a simple selector: ${selector}`)
  const [, tag, classes, attrs] = parts
  if (tag && node.tag !== tag.toLowerCase()) return false
  const has = new Set((node.attrs.class ?? "").split(/\s+/))
  for (const name of (classes ?? "").split(".").filter(Boolean)) if (!has.has(name)) return false
  for (const attr of (attrs ?? "").matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
    if (!(attr[1]! in node.attrs)) return false
    if (attr[2] !== undefined && node.attrs[attr[1]!] !== attr[2]) return false
  }
  return true
}

/** Whether the element matches one of the selectors in a comma-separated list. */
export function matchesSelector(node: MarkupNode, selectors: string): boolean {
  return selectors.split(",").some((selector) => matchesOne(node, selector))
}

export function queryAll(root: MarkupNode, selectors: string): MarkupNode[] {
  return [...elements(root)].filter((node) => matchesSelector(node, selectors))
}

export function query(root: MarkupNode, selectors: string): MarkupNode | undefined {
  for (const node of elements(root)) if (matchesSelector(node, selectors)) return node
  return undefined
}
