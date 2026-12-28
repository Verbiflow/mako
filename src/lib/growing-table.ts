import type { Root } from "hast"
import { visit } from "unist-util-visit"
import { startsWithText } from "./text-head"

function tableBody(tree: Root) {
  const table = tree.children[0]
  if (tree.children.length !== 1 || table?.type !== "element" || table.tagName !== "table") return
  const body = table.children.find(child => child.type === "element" && child.tagName === "tbody")
  if (body?.type === "element" && body.position?.start.line === 3) return body
}

/**
 * GFM reads each body row's inline Markdown independently. Keep the header and delimiter for column
 * count and alignment. A leading pipe on every new line keeps a definition or another block from
 * changing earlier cells. Leave rewrites, partial rows and anything outside this one table to a full parse.
 */
export function growingTable(previous: { text: string; tree: Root } | null, text: string) {
  if (!previous || !text.endsWith("\n") || !previous.text.endsWith("\n") ||
    text.length <= previous.text.length || !startsWithText(text, previous.text)) return
  const body = tableBody(previous.tree)
  const start = body?.position?.start.offset
  const endLine = previous.tree.position?.end.line
  if (!body || start === undefined || !endLine || previous.tree.position?.start.offset !== 0 ||
    previous.text[start - 1] !== "\n" || body.position?.end.offset !== previous.text.length - 1) return
  const added = text.slice(previous.text.length)
  if (added.length >= previous.text.length || !added.startsWith("|") || /\n(?!\||$)|\r|\uFEFF/.test(added)) return
  return {
    text: text.slice(0, start) + added,
    // Only the worker's new tree is changed. React may still be displaying the old one.
    join(tree: Root) {
      const next = tableBody(tree)
      if (!next?.position || !body.position || next.position.start.offset !== start ||
        next.children[0]?.type !== "text" || next.children[0].value !== "\n") return
      const shifted = new Set<object>()
      visit(tree, node => {
        if (!node.position) return
        for (const point of [node.position.start, node.position.end]) {
          if (point.line < 3 || shifted.has(point)) continue
          shifted.add(point)
          point.line += endLine - 3
          if (point.offset !== undefined) point.offset += previous.text.length - start
        }
      })
      next.position.start = body.position.start
      next.children = body.children.concat(next.children.slice(1))
      return tree
    },
  }
}
