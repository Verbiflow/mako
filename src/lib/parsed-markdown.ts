import { remarkHeadingAnchors } from "./markdown-headings"
import { unified, type Plugin, type PluggableList, type Transformer } from "unified"
import remarkParse from "remark-parse"
import remarkGfm from "remark-gfm"
import remarkRehype from "remark-rehype"
import type { Code, Root as MarkdownRoot } from "mdast"
import { visit } from "unist-util-visit"
import type { ElementContent, Root } from "hast"
import { remarkFileCitations } from "./citation-markdown"
import { remarkPromptReferences } from "./prompt-markdown"
import { rehypeAssetGroups } from "./markdown-asset-groups"

export function prosePlugins(
  references?: Parameters<typeof remarkPromptReferences>[0] | null
): PluggableList {
  return references
    ? [remarkGfm, [remarkPromptReferences, references], remarkFileCitations, remarkHeadingAnchors, remarkPartialCodeLines]
    : [remarkGfm, remarkFileCitations, remarkHeadingAnchors, remarkPartialCodeLines]
}

/**
 * Marks a code block left open at the end of the text whose last line is still being written (`data-partial-line` on
 * its `code`), so a streaming answer doesn't draw that line as whole. A block whose closing fence was written is done.
 */
function remarkPartialCodeLines(): Transformer<MarkdownRoot> {
  return (tree, file) => {
    const text = String(file)
    visit(tree, "code", (node: Code) => {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start === undefined || end === undefined) return
      const lines = text.slice(start, end).split("\n")
      // The first and last lines without the quote or list marks around them: the fences, if it has both.
      const opening = /^[\s>]*(`{3,}|~{3,})/.exec(lines[0] ?? "")?.[1]
      const closing = lines.length > 1 ? /^[\s>]*(`{3,}|~{3,})\s*$/.exec(lines.at(-1) ?? "")?.[1] : undefined
      const closed = Boolean(opening && closing && closing[0] === opening[0] && closing.length >= opening.length)
      if (!closed && end === text.length && !text.endsWith("\n")) {
        // Rehype adds a newline even when the last line is still being written.
        node.data ??= {}
        node.data.hProperties = { ...node.data.hProperties, "data-partial-line": "true" }
      }
    })
  }
}

export function parseProse(text: string): Root {
  const parser = unified()
    .use(remarkParse)
    .use(prosePlugins())
    .use(remarkRehype, { allowDangerousHtml: true })
  // The text goes with its tree: a plugin that reads the source (`remarkPartialCodeLines`) reads it as React Markdown's do.
  return parser.runSync(parser.parse(text), text)
}

/**
 * A settled answer's tree as `Prose` draws it: parsed whole, with its galleries formed and the previews its native
 * visuals already show left out (`rehypeAssetGroups`). Both read the whole answer, so they run here, beside the parse.
 */
export function parseSettledProse(text: string, previewedFiles?: readonly string[]): Root {
  const tree = parseProse(text)
  unified().use(rehypeAssetGroups, { previewedFiles }).runSync(tree)
  return tree
}

/**
 * A whole answer's tree cut where its text was cut into `pieces` (`streamPieces`): each top-level block goes with the
 * piece its source starts in, and what has no source (the line breaks between blocks, a gallery made from a list) with
 * the block before it. Joined in order, the parts are the tree's blocks, so drawn one after another they are the
 * whole answer drawn at once; each part is what that piece drew while the answer streamed, wherever the whole answer
 * reads the same as the piece alone.
 */
export function treePieces(tree: Root, pieces: readonly string[]): Root[] {
  const parts: Root[] = pieces.map(() => ({ type: "root", children: [] }))
  let piece = 0
  let end = pieces[0]?.length ?? 0
  for (const node of tree.children) {
    const start = node.position?.start.offset
    if (start !== undefined)
      while (piece < pieces.length - 1 && start >= end) {
        piece += 1
        end += pieces[piece]!.length
      }
    parts[piece]?.children.push(node)
  }
  return parts
}

export const skipMarkdownParse: Plugin<[], MarkdownRoot> = function () {
  this.parser = () => ({ type: "root", children: [] })
}

// The asset and URL transforms edit elements, their properties and child lists.
// Text and source positions in a large table can stay with the original parse.
function copyTableNode(node: ElementContent): ElementContent {
  if (node.type !== "element") return node
  return { ...node, properties: { ...node.properties }, children: node.children.map(copyTableNode) }
}

export function reuseParsedProse(tree: Root) {
  const only = tree.children[0]
  if (tree.children.length === 1 && only?.type === "element" && only.tagName === "table")
    return () => ({ ...tree, children: [copyTableNode(only)] })
  return () => structuredClone(tree)
}

/** What the prose worker is asked: `settled` for a whole answer drawn as `parseSettledProse` draws it. */
export interface ProseParseRequest {
  text: string
  settled?: { previewedFiles?: readonly string[] }
}

export type ProseParseReply = { ok: true; tree: Root } | { ok: false }
