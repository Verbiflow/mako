import { useState } from "react"

/**
 * A field's words over a value kept elsewhere, which can change while the field is open: on another device, by an
 * agent's approved proposal, in another window. The words were only ever read once when the field opened, so an
 * untouched field kept old words, and leaving it saved them over the newer ones.
 *
 * - Untouched, the field takes each newer value as it comes.
 * - Being edited, it keeps the person's words; a newer value is held as `newer` for them to choose.
 * - What the field wrote itself (`saving`), and what it started from, coming back aren't newer: a save shown at once,
 *   or put back when the host refused it, is the field's own.
 */
export interface SyncedText {
  /** The words in the field. */
  text: string
  /** The value they were read from, or last settled against. */
  base: string
  /** The person changed the words since the field last took a value, and hasn't saved them yet. */
  edited: boolean
  /** Values this field wrote, or started from, whose coming back isn't a change from elsewhere. */
  mine: readonly string[]
}

const same = (left: string, right: string) => left.trim() === right.trim()

export function openText(saved: string): SyncedText {
  return { text: saved, base: saved, edited: false, mine: [saved] }
}

/** The field once the kept value reads `saved`; the same object when nothing changes. */
export function heard(field: SyncedText, saved: string): SyncedText {
  if (saved === field.base) return field
  if (!field.edited) return openText(saved)
  if (same(field.text, saved) || field.mine.some((value) => same(value, saved))) return { ...field, base: saved }
  return field
}

/** A value kept elsewhere that the person's unsaved words differ from: theirs to choose. Undefined when there's none. */
export function newerThan(field: SyncedText, saved: string): string | undefined {
  return saved !== field.base && field.edited && !same(field.text, saved) ? saved : undefined
}

export function typed(field: SyncedText, text: string): SyncedText {
  return { ...field, text, edited: true }
}

export function writing(field: SyncedText, text: string): SyncedText {
  return { ...field, mine: [...field.mine, text] }
}

/** Their words are kept now: what's kept reads them, or will. */
export function settled(field: SyncedText): SyncedText {
  return { ...field, edited: false }
}

/** The person keeps their words over `saved`, the newer value; the field then saves them. */
export function keptOver(field: SyncedText, saved: string): SyncedText {
  return { ...field, base: saved, mine: [...field.mine, saved] }
}

export interface SyncedField {
  text: string
  edited: boolean
  /** A newer value the person's unsaved words differ from (`newerThan`). */
  newer: string | undefined
  change(text: string): void
  /** The field is about to save `text`. */
  saving(text: string): void
  /** The save went through. */
  saved(): void
  /** Back to what's kept now: Escape, Cancel, "Use the newer". */
  reset(): void
  /** The person keeps their words over the newer value; save them next. */
  keepMine(): void
}

/** A text field over `saved`, a value kept elsewhere that can change while the field is open (`SyncedText`). */
export function useSyncedText(saved: string): SyncedField {
  const [field, setField] = useState(() => openText(saved))
  // A newer value is taken while rendering, so an untouched field never shows the old words for a frame.
  const current = heard(field, saved)
  if (current !== field) setField(current)
  return {
    text: current.text,
    edited: current.edited,
    newer: newerThan(current, saved),
    change: (text) => setField((was) => typed(was, text)),
    saving: (text) => setField((was) => writing(was, text)),
    saved: () => setField((was) => settled(was)),
    // What this render showed: the value kept now, or the newer one the line offered.
    reset: () => setField(openText(saved)),
    keepMine: () => setField((was) => keptOver(was, saved)),
  }
}
