import { toDraftOffset, toViewOffset, type DraftView } from "@/lib/draft-view"
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react"
import { draftHistory, draftStepKind, historyKey, type DraftSelection } from "@/lib/draft-history"

/**
 * The web composer's field on its draft's own undo and redo (`draft-history.ts`), as the desk's composer is. Its words
 * are set from code when a suggestion is taken, dictation settles, a queued message's edit begins or ends and an unsent
 * message comes back, and a value set from code leaves the browser's own undo with nothing to go back to. Each change
 * of `text` is a step, typing and deleting run on as native undo groups them, and ⌘Z, ⇧⌘Z (Ctrl elsewhere) and the
 * system's undo (an iPhone's shake, an iPad's three-finger swipe, which arrive as `historyUndo`) travel through them,
 * the selection put back each time. A composition is one step from its start to its commit.
 */
export function useFieldHistory(
  input: RefObject<HTMLTextAreaElement | null>,
  key: string,
  text: string,
  setText: (text: string) => void,
  view: DraftView
) {
  const last = useRef({ key, text, view })
  /** The edit the field announced, read before it landed. */
  const edit = useRef<{ selection: DraftSelection; inputType: string; text: string } | null>(null)
  const pending = useRef<DraftSelection | null>(null)
  useLayoutEffect(() => {
    const was = last.current
    last.current = { key, text, view }
    const taken = edit.current?.text === was.text ? edit.current : null
    edit.current = null
    // Another draft (a queued message's edit, or the field's own again) keeps its own history.
    if (was.key === key && was.text !== text) {
      const collapsed = !taken || taken.selection.start === taken.selection.end
      draftHistory(key).record(was.text, text, draftStepKind(taken?.inputType, collapsed), taken?.selection)
    }
    const selection = pending.current
    pending.current = null
    if (selection) input.current?.setSelectionRange(toViewOffset(view, selection.start, true), toViewOffset(view, selection.end))
  }, [input, key, text, view])

  const travel = (way: "undo" | "redo") => {
    const history = draftHistory(key)
    if (history.composing) return false
    const moved = way === "undo" ? history.undo(last.current.text) : history.redo(last.current.text)
    if (!moved) return true
    pending.current = moved.selection
    setText(moved.text)
    return true
  }
  const travelRef = useRef(travel)
  useEffect(() => {
    travelRef.current = travel
  })
  useEffect(() => {
    const node = input.current
    if (!node) return
    const history = () => draftHistory(last.current.key)
    const before = (event: InputEvent) => {
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
        if (travelRef.current(event.inputType === "historyUndo" ? "undo" : "redo")) event.preventDefault()
        return
      }
      edit.current = { selection: { start: toDraftOffset(last.current.view, node.selectionStart, true), end: toDraftOffset(last.current.view, node.selectionEnd) }, inputType: event.inputType, text: last.current.text }
    }
    const composing = () => history().startComposition()
    const composed = () => history().endComposition()
    const seal = () => history().seal()
    node.addEventListener("beforeinput", before)
    node.addEventListener("compositionstart", composing)
    node.addEventListener("compositionend", composed)
    node.addEventListener("pointerdown", seal)
    node.addEventListener("blur", seal)
    return () => {
      node.removeEventListener("beforeinput", before)
      node.removeEventListener("compositionstart", composing)
      node.removeEventListener("compositionend", composed)
      node.removeEventListener("pointerdown", seal)
      node.removeEventListener("blur", seal)
    }
  }, [input])

  return {
    /** The field's keys: true when the key was undo or redo, taken here. */
    onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
      if (event.nativeEvent.isComposing) return false
      const way = historyKey(event)
      if (!way) {
        if (/^(Arrow|Home|End|Page)/.test(event.key)) draftHistory(key).seal()
        return false
      }
      if (travel(way)) event.preventDefault()
      return true
    },
    /** The words went: ⌘Z never brings a sent message back into the field. */
    sent() {
      draftHistory(key).reset("")
    },
  }
}
