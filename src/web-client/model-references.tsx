import { useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type RefObject } from "react"
import { AtSignIcon } from "lucide-react"
import { useModelMenu } from "@/components/composer/model-menu"
import { useMentionCatalog } from "@/components/composer/use-mention-catalog"
import { draftView, editDraftView, spanInside, toDraftOffset, toViewOffset } from "@/lib/draft-view"
import { mentionAt, replaceMention, type ActiveMention } from "@/lib/mentions"
import { webHarnessLabel } from "./labels"
import type { OfferedHarness } from "./start"

/** The field and its paint hold labels. Storage, clipboard, undo and delivery always hold IDs. */
export function useModelReferences(input: RefObject<HTMLTextAreaElement | null>, text: string, setText: (text: string) => void, offered?: readonly OfferedHarness[]) {
  const profiles = useMemo(() => offered?.map(row => ({ ...row, id: row.harness, label: webHarnessLabel(row.harness) })), [offered])
  const catalog = useMentionCatalog("", profiles)
  const view = useMemo(() => text.includes("model:") || text.includes("harness:")
    ? draftView(text, catalog.labels)
    : { text, spans: [] }, [text, catalog])
  const [trigger, setTrigger] = useState<{ text: string; mention: ActiveMention }>()
  if (trigger && trigger.text !== text) setTrigger(undefined)
  const mention = trigger?.text === text ? trigger.mention : undefined
  const [composition, setComposition] = useState<string>()
  const pending = useRef<number | undefined>(undefined)
  const last = useRef(0)
  const previous = useRef(view)
  const selection = useRef<{ text: string; start: number; end: number } | undefined>(undefined)
  const paint = useRef<HTMLDivElement>(null)
  const close = () => setTrigger(undefined)
  const change = (draft: string, caret: number, search: boolean) => {
    const found = search && mentionAt(draft, caret)
    setTrigger(found && found.sigil === "@" ? { text: draft, mention: found } : undefined)
    pending.current = caret
    setText(draft)
    return Boolean(found && found.sigil === "@")
  }
  const menu = useModelMenu(catalog, mention?.query, value => {
    if (!mention) return
    const next = replaceMention(text, mention, value)
    change(next.text, next.caret, false)
    input.current?.focus()
  }, close)
  useLayoutEffect(() => {
    const node = input.current
    if (!node || composition !== undefined) return
    // A catalog arriving under the same draft can shorten a literal ID to a label.
    if (previous.current !== view && selection.current?.text === text && pending.current === undefined) {
      const { start, end } = selection.current
      node.setSelectionRange(toViewOffset(view, start, true), toViewOffset(view, end))
    }
    previous.current = view
    if (pending.current !== undefined) {
      const at = toViewOffset(view, pending.current)
      if (node.selectionStart !== at || node.selectionEnd !== at) node.setSelectionRange(at, at)
      last.current = at
      pending.current = undefined
    }
    if (paint.current) paint.current.scrollTop = node.scrollTop
  })
  const edit = (node: HTMLTextAreaElement) => {
    if (!view.spans.length) return change(node.value, node.selectionEnd, true)
    const next = editDraftView(text, view, node.value, node.selectionEnd)
    return change(next.draft, next.caret, true)
  }
  const copy = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const node = event.currentTarget
    if (!view.spans.length || node.selectionStart === node.selectionEnd) return
    const start = toDraftOffset(view, node.selectionStart, true)
    const end = toDraftOffset(view, node.selectionEnd)
    event.preventDefault()
    event.clipboardData.setData("text/plain", text.slice(start, end))
    if (event.type === "cut") change(text.slice(0, start) + text.slice(end), start, false)
  }
  const browse = () => {
    const node = input.current
    if (!node) return
    const at = toDraftOffset(view, node.selectionStart)
    const prefix = (at && !/\s/.test(text[at - 1]!) ? " " : "") + "@model:"
    change(text.slice(0, at) + prefix + text.slice(at), at + prefix.length, true)
    node.focus()
  }
  return {
    view, menu, edit, composing: composition !== undefined, close,
    button: catalog.rows.length ? <button type="button" className="web-icon-button web-composer-add" aria-label="Mention a model or harness" title="Mention a model or harness" onMouseDown={event => event.preventDefault()} onClick={browse}><AtSignIcon className="size-4" /></button> : null,
    paint: view.spans.length && composition === undefined ? (
      <div aria-hidden ref={paint} className="web-reference-paint">
        {view.spans.map((span, i) => <span key={span.viewStart}>
          {view.text.slice(view.spans[i - 1]?.viewEnd ?? 0, span.viewStart)}
          <span className="ref-token" data-model-reference={text.slice(span.draftStart, span.draftEnd)}>{view.text.slice(span.viewStart, span.viewEnd)}</span>
        </span>)}
        {view.text.slice(view.spans.at(-1)?.viewEnd)}{"\u200b"}
      </div>
    ) : null,
    field: {
      ...menu.aria,
      value: composition ?? view.text,
      onCopy: copy, onCut: copy,
      onScroll: () => { if (paint.current) paint.current.scrollTop = input.current?.scrollTop ?? 0 },
      onCompositionStart: () => { close(); setComposition(view.text) },
      onCompositionEnd: () => { setComposition(undefined); if (input.current) edit(input.current) },
    },
    compose: setComposition,
    select(node: HTMLTextAreaElement) {
      if (composition !== undefined) return
      const at = node.selectionStart
      const span = at === node.selectionEnd && spanInside(view, at)
      if (span) {
        const edge = last.current === span.viewEnd ? span.viewStart : span.viewEnd
        node.setSelectionRange(edge, edge)
      }
      last.current = node.selectionStart
      selection.current = { text, start: toDraftOffset(view, node.selectionStart, true), end: toDraftOffset(view, node.selectionEnd) }
      if (mention && (node.selectionStart !== node.selectionEnd || toDraftOffset(view, node.selectionStart) !== mention.end)) close()
    },
  }
}
