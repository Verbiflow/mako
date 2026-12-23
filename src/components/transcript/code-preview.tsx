import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { codeHighlights, streamHighlights, type CodeLines } from "@/lib/highlight-client"
import { startsWithText } from "@/lib/text-head"
import { useVisible } from "./use-visible"
import { MediaContent } from "./media-preview"

const MAX_SOURCE = 100_000

interface CodeProps {
  source: string
  language: string
  streaming: boolean
}

/** Keep the same code element and its selection when an answer settles. */
export function HighlightedCode(props: CodeProps) {
  const [live, setLive] = useState(props.streaming)
  if (props.streaming && !live) setLive(true)
  return live ? <GrowingCode {...props} /> : <SettledCode {...props} />
}

function SettledCode({source, language}: CodeProps) {
  const {ref, visible} = useVisible()
  const [result, setResult] = useState<{source: string; language: string; lines: CodeLines}>()
  const kept = codeHighlights.get(source, language)
  useEffect(() => {
    if (!visible || source.length > MAX_SOURCE || kept) return
    let canceled = false
    void codeHighlights.want(source, language).then(
      (lines) => { if (!canceled && lines) setResult({source, language, lines}) },
      () => { /* Plain source remains readable when a grammar cannot load. */ }
    )
    return () => { canceled = true }
  }, [visible, source, language, kept])
  const lines = kept ?? (result?.source === source && result.language === language ? result.lines : undefined)
  return <div ref={ref}><pre><code>{lines
    ? lines.map((line, index) => <span key={index} className="code-line">{line.map((token, part) => <span key={part} style={{color: token.color}}>{token.content}</span>)}{index < lines.length - 1 ? "\n" : null}</span>)
    : source}</code></pre></div>
}

/** Only the uncoloured suffix is mutable. Appending to a Text leaves a reader's selection in place. */
function GrowingCode({ source, language, streaming }: CodeProps) {
  const { ref, visible } = useVisible()
  const code = useRef<HTMLElement>(null)
  const block = useRef<ReturnType<typeof growingBlock>>(null)
  useLayoutEffect(() => () => {
    block.current?.stop()
    block.current = null
  }, [])
  useLayoutEffect(() => {
    if (!code.current) return
    if (!block.current?.accepts(source, language)) {
      block.current?.stop()
      block.current = growingBlock(code.current, language)
    }
    block.current.draw(source, visible, streaming)
  }, [source, language, visible, streaming])
  // Use the pre's actual line height for the plain tail and every finished row. Rounding it per row drifts.
  return <div ref={ref}><pre><code ref={code} style={{ display: "block", lineHeight: "1lh" }} /></pre></div>
}

function growingBlock(code: HTMLElement, language: string) {
  const tail = document.createTextNode("")
  code.replaceChildren(tail)
  let drawn = ""
  let prefix = ""
  let complete = false
  const stream = streamHighlights(language, (lines, length) => colour(tail, lines, length))
  return {
    stop: stream.stop,
    accepts: (source: string, lang: string) =>
      language === lang && (source === drawn || (!complete && startsWithText(source, prefix))),
    draw(source: string, visible: boolean, streaming: boolean) {
      // Spaces on the unfinished line can become the indentation of a closing fence and disappear.
      if (!startsWithText(source, drawn)) {
        tail.deleteData(tail.length - (drawn.length - prefix.length), drawn.length - prefix.length)
        drawn = prefix
      }
      tail.appendData(source.slice(drawn.length))
      drawn = source
      prefix = source.slice(0, source.lastIndexOf("\n") + 1)
      if (!visible || complete || !source) return
      if (source.length > MAX_SOURCE || language === "text") return stream.stop()
      complete = !streaming
      stream.update(complete ? source : prefix, complete)
    },
  }
}

/** Colour just the newly finished lines. A selection in the plain tail follows the same characters into the spans. */
function colour(tail: Text, lines: CodeLines, length: number) {
  const fragment = document.createDocumentFragment()
  let left = length
  for (const line of lines) {
    const row = document.createElement("span")
    row.className = "code-line"
    // A single inline run lays out every token again on each append.
    row.style.display = "block"
    for (const token of line) {
      const span = document.createElement("span")
      if (token.color) span.style.color = token.color
      span.textContent = token.content
      row.append(span)
      left -= token.content.length
    }
    if (left > 0) {
      row.append("\n")
      left--
    }
    fragment.append(row)
  }
  const selection = document.getSelection()
  function point(node: Node, offset: number): [Node, number] {
    if (node !== tail) return [node, offset]
    if (offset > length) return [tail, offset - length]
    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT)
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const size = text.textContent?.length ?? 0
      if (offset <= size) return [text, offset]
      offset -= size
    }
    return [tail, 0]
  }
  const move = selection && !selection.isCollapsed && selection.anchorNode && selection.focusNode &&
    (selection.anchorNode === tail || selection.focusNode === tail)
    ? { anchor: point(selection.anchorNode, selection.anchorOffset), focus: point(selection.focusNode, selection.focusOffset) }
    : undefined
  // The reveal also has live ranges over the tail. Preserve those endpoints in the same DOM change.
  const restore: (() => void)[] = []
  globalThis.CSS?.highlights?.forEach((highlight) => highlight.forEach((range) => {
    if (!(range instanceof Range) || (range.startContainer !== tail && range.endContainer !== tail)) return
    const start = point(range.startContainer, range.startOffset)
    const end = point(range.endContainer, range.endOffset)
    restore.push(() => {
      range.setStart(...start)
      range.setEnd(...end)
    })
  }))
  tail.before(fragment)
  tail.deleteData(0, length)
  for (const reset of restore) reset()
  if (move) selection?.setBaseAndExtent(...move.anchor, ...move.focus)
}

export function DiagramPreview({source}: {source: string}) {
  const [result, setResult] = useState<{source: string; url: string} | {source: string; error: string}>()
  useEffect(() => {
    if (source.length > 50_000) return
    let canceled = false
    let url: string | undefined
    // A mounted diagram must start without waiting for an intersection event.
    // CodeBlock mounts this preview only once the source has settled.
    async function render() {
      try {
        const module = await import("@/lib/render-diagram")
        if (canceled) return
        const svg = await module.renderDiagram(source)
        if (canceled) return
        url = URL.createObjectURL(new Blob([svg], {type: "image/svg+xml"}))
        setResult({source, url})
      } catch {
        if (!canceled) setResult({source, error: "Diagram could not render. The source is available above."})
      }
    }
    void render()
    return () => { canceled = true; if (url) URL.revokeObjectURL(url) }
  }, [source])
  const current = result?.source === source ? result : undefined
  return <div className="min-h-12 p-3">
    {current && "url" in current
      ? <MediaContent name="Diagram" url={current.url} mimeType="image/svg+xml" onError={() => setResult({source, error: "Diagram preview unavailable"})} />
      : <p className="text-ui text-faint">{current && "error" in current ? current.error : source.length > 50_000 ? "Diagram is too large to preview. View its source." : "Rendering diagram…"}</p>}
  </div>
}
