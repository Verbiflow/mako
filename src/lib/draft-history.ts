/**
 * The composer's own undo and redo, kept with the draft rather than in the field.
 *
 * The desk's textarea shows each chip as its label (`draftView`), so a paste, a picked mention or a chip that goes
 * re-renders the field's text, and a value set from code wipes the browser's undo history: after a pasted chip ⌘Z did
 * nothing. The phone's field is set from code too (a suggestion taken, dictation, a queued message's edit). So each
 * composer records its draft's edits here and answers ⌘Z, ⇧⌘Z, the Edit menu and the system's undo gestures from it.
 *
 * A step is the stretch an edit changed, never the whole draft: where it starts, what it took out and what it put in,
 * and the selection before it. Typing joins one step until a pause, a new word or a caret move, as native undo groups
 * it; deleting the same; a paste, a chip put in or taken out, a suggestion taken or a draft restored is a step of its
 * own. An IME composition is one step from its start to its commit, never a step per keystroke of it. Each draft keeps
 * at most `STEP_LIMIT` steps and `CHAR_LIMIT` characters of them, and at most `DRAFT_LIMIT` drafts keep any.
 */
export interface DraftSelection {
  start: number
  end: number
}

/** How an edit joins the step before it: typing and deleting run on, anything else is a step of its own. */
export type DraftStepKind = "typing" | "deleting" | "whole"

export interface DraftTravel {
  text: string
  selection: DraftSelection
}

interface DraftStep {
  at: number
  removed: string
  inserted: string
  /** The selection before the step, which undo puts back. */
  before: DraftSelection
  kind: DraftStepKind | "composing"
  time: number
  /** Whether the next edit may still join it. */
  open: boolean
}

const STEP_LIMIT = 200
const CHAR_LIMIT = 200_000
const DRAFT_LIMIT = 24
/** A pause this long in typing or deleting starts a new step. */
const PAUSE_MS = 1_000

/** Where `before` and `after` differ, read from `near` (the caret before the edit) when it's known. */
function difference(before: string, after: string, near?: number): Pick<DraftStep, "at" | "removed" | "inserted"> {
  const most = Math.min(before.length, after.length)
  let prefix = 0
  const limit = near === undefined ? most : Math.min(near, most)
  while (prefix < limit && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  while (suffix < most - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++
  return { at: prefix, removed: before.slice(prefix, before.length - suffix), inserted: after.slice(prefix, after.length - suffix) }
}

const space = /\s/

export class DraftHistory {
  private undos: DraftStep[] = []
  private redos: DraftStep[] = []
  /** The draft after the last step: an edit that starts from other text was made elsewhere, and is a step of its own. */
  private text: string | undefined
  private chars = 0
  private composition = 0
  composing = false

  /** `selection` is the selection the edit replaced, in `before`. */
  record(before: string, after: string, kind: DraftStepKind, selection?: DraftSelection, now = Date.now()): void {
    if (after === this.text || before === after) {
      this.text = after
      return
    }
    if (this.text !== undefined && before !== this.text) {
      // Emptied elsewhere is a message sent: ⌘Z never brings it back into the field.
      if (before) this.push(this.text, before, "whole", undefined, now)
      else this.reset()
    }
    this.push(before, after, this.composing ? "composing" : kind, selection, now)
    this.redos = []
  }

  /** The next edit starts a step of its own: the caret moved, or the field let go. */
  seal(): void {
    const last = this.undos.at(-1)
    if (last && !this.composing) last.open = false
  }

  startComposition(): void {
    this.seal()
    this.composition++
    this.composing = true
  }

  /** A composition's commit can arrive just after its end (Safari's order), so it closes a moment later. */
  endComposition(): void {
    const ended = ++this.composition
    setTimeout(() => {
      if (ended !== this.composition) return
      this.composing = false
      this.seal()
    }, 0)
  }

  undo(current: string): DraftTravel | undefined {
    if (this.text !== undefined && current !== this.text) {
      if (!current) return this.lost(current)
      this.record(this.text, current, "whole")
    }
    const step = this.undos.pop()
    if (!step) return undefined
    this.chars -= step.removed.length + step.inserted.length
    if (current.slice(step.at, step.at + step.inserted.length) !== step.inserted) return this.lost(current)
    this.text = current.slice(0, step.at) + step.removed + current.slice(step.at + step.inserted.length)
    step.open = false
    this.redos.push(step)
    return { text: this.text, selection: step.before }
  }

  redo(current: string): DraftTravel | undefined {
    const step = this.redos.at(-1)
    if (!step || current !== this.text) return undefined
    this.redos.pop()
    this.text = current.slice(0, step.at) + step.inserted + current.slice(step.at + step.removed.length)
    this.undos.push(step)
    this.chars += step.removed.length + step.inserted.length
    const caret = step.at + step.inserted.length
    return { text: this.text, selection: { start: caret, end: caret } }
  }

  /** Forget every step: the draft was sent, or swapped for another. `text` is where the next edit starts. */
  reset(text?: string): void {
    this.undos = []
    this.redos = []
    this.chars = 0
    this.text = text
  }

  get steps(): number {
    return this.undos.length
  }

  get redoable(): number {
    return this.redos.length
  }

  /** The draft no longer holds what a step put in: nothing before it can be undone safely. */
  private lost(current: string): undefined {
    this.reset(current)
    return undefined
  }

  private push(before: string, after: string, kind: DraftStep["kind"], selection: DraftSelection | undefined, now: number): void {
    const change = difference(before, after, selection?.start)
    const last = this.undos.at(-1)
    if (last?.open && last.kind === kind && this.joins(last, change, now)) {
      // One stretch of `before` covers both edits; outside the last one's insertion `before` still reads as the text
      // the last step started from.
      const lo = Math.min(last.at, change.at)
      const hi = Math.max(last.at + last.inserted.length, change.at + change.removed.length)
      const removed = before.slice(lo, last.at) + last.removed + before.slice(last.at + last.inserted.length, hi)
      const inserted = after.slice(lo, hi + change.inserted.length - change.removed.length)
      this.chars += removed.length + inserted.length - last.removed.length - last.inserted.length
      Object.assign(last, { at: lo, removed, inserted, time: now })
    } else {
      const step: DraftStep = {
        ...change,
        before: selection ?? { start: change.at, end: change.at + change.removed.length },
        kind,
        time: now,
        open: kind !== "whole",
      }
      if (last) last.open = false
      this.undos.push(step)
      this.chars += change.removed.length + change.inserted.length
    }
    this.text = after
    while (this.undos.length > 1 && (this.undos.length > STEP_LIMIT || this.chars > CHAR_LIMIT)) {
      const dropped = this.undos.shift()!
      this.chars -= dropped.removed.length + dropped.inserted.length
    }
  }

  private joins(last: DraftStep, change: Pick<DraftStep, "at" | "removed" | "inserted">, now: number): boolean {
    if (last.kind === "composing") return true
    if (now - last.time > PAUSE_MS) return false
    if (last.kind === "typing")
      // A new word starts a step; the space before it stays with the word it ends.
      return !change.removed && change.at === last.at + last.inserted.length &&
        !(space.test(last.inserted.at(-1) ?? "") && !space.test(change.inserted[0] ?? ""))
    // Backspace runs back from the last deletion, Delete forward from it.
    return !change.inserted && (change.at + change.removed.length === last.at || change.at === last.at)
  }
}

const histories = new Map<string, DraftHistory>()

/** The history of the draft kept under `key`; the least recently used draft's goes past `DRAFT_LIMIT`. */
export function draftHistory(key: string): DraftHistory {
  let history = histories.get(key)
  if (history) histories.delete(key)
  else history = new DraftHistory()
  histories.set(key, history)
  if (histories.size > DRAFT_LIMIT) histories.delete(histories.keys().next().value!)
  return history
}

/** The step an edit is, from its `beforeinput` type and whether it replaced a selection. */
export function draftStepKind(inputType: string | undefined, collapsed: boolean): DraftStepKind {
  if (!collapsed) return inputType === "insertText" ? "typing" : "whole"
  if (inputType === "insertText" || inputType === "insertLineBreak" || inputType === "insertParagraph") return "typing"
  if (inputType === "deleteContentBackward" || inputType === "deleteContentForward") return "deleting"
  return "whole"
}

const apple = /mac|iphone|ipad/i.test(globalThis.navigator?.platform ?? "")

/**
 * Undo or redo from a key: ⌘Z and ⇧⌘Z on a Mac, an iPad or an iPhone's keyboard, Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y
 * elsewhere. A Mac's Ctrl+Y is the text system's yank, never redo.
 */
export function historyKey(
  event: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean },
  onApple = apple
): "undo" | "redo" | undefined {
  if (event.altKey || (onApple ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return undefined
  const key = event.key.toLowerCase()
  if (key === "z") return event.shiftKey ? "redo" : "undo"
  return key === "y" && !onApple && !event.shiftKey ? "redo" : undefined
}

/**
 * The Edit menu's Undo and Redo, which the desktop's main process runs in the window as a cancelable `mako:edit`: a
 * focused composer takes it (`mako:history`) from its draft's history and cancels both, and main gives any other field
 * Chromium's own. Here, so the desk's start reads none of it: this loads with the composer.
 */
globalThis.addEventListener?.("mako:edit", (event) => {
  const way = event instanceof CustomEvent && event.detail === "redo" ? "redo" : "undo"
  if (document.activeElement?.dispatchEvent(new CustomEvent("mako:history", { detail: way, cancelable: true })) === false)
    event.preventDefault()
})
