import { CATEGORIES, type PaletteCategory, type PaletteItem, type PaletteScope, type PaletteSection } from "@/components/palette/palette-search"
import { asksForProject } from "@/lib/project-query"

/**
 * The command palette's decisions, apart from what draws it (`command-palette.tsx`): what a request to show it does
 * to it, what each key does while it's open, and the rows it adds to what the search found.
 */

/** What `mako:palette` or `mako:quick-open` asked for: a tab, or straight into Switch model. */
export interface PaletteRequest {
  category?: PaletteCategory
  scope?: PaletteScope
}

export type PaletteShowStep =
  | { kind: "close" }
  /** `fresh`: it was closed, so it opens with nothing typed, as of now. `clearQuery`: a scope asked for starts empty. */
  | { kind: "show"; category: PaletteCategory; scope: PaletteScope | undefined; fresh: boolean; clearQuery: boolean }

/**
 * ⌘K or ⌘P (`fallback`: its tab) while the palette is `held` as it is: the chord that opened it closes it; another
 * tab's chord switches to that tab, keeping what's typed; closed, it opens empty.
 */
export function paletteShowStep(held: { open: boolean; category: PaletteCategory }, request: PaletteRequest, fallback: PaletteCategory): PaletteShowStep {
  const category = request.category ?? fallback
  if (held.open && held.category === category && !request.scope) return { kind: "close" }
  return { kind: "show", category, scope: request.scope, fresh: !held.open, clearQuery: Boolean(request.scope) }
}

/** The desk commands whose chords work the palette itself rather than closing it. */
export const PALETTE_CHORDS: ReadonlySet<string> = new Set(["view.command-palette", "view.quick-open", "model.pick"])

/** A key as the palette reads it. */
export interface PaletteKey {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** Where the palette stands as a key lands. */
export interface PaletteKeyState {
  /** Nothing typed. */
  empty: boolean
  /** The caret at the end of what's typed. */
  caretAtEnd: boolean
  /** Inside a project or the models. */
  scoped: boolean
  /** The highlighted row opens a project's scope. */
  rowScopes: boolean
  /** A row is highlighted. */
  active: boolean
}

export type PaletteKeyStep =
  | { kind: "close" }
  | { kind: "leave-scope" }
  | { kind: "move"; by: 1 | -1 }
  | { kind: "run"; alternate: boolean }
  | { kind: "enter-scope" }
  | { kind: "tab"; by: 1 | -1 }
  /** Nothing to do: Enter with no row, Tab on a row that isn't a project. Its default goes too. */
  | { kind: "nothing" }
  /** A key typed into the palette's field, as a field takes it. */
  | { kind: "typed" }

/**
 * What a key does while the palette is open. A chord a desk command owns (`command`, its id) goes on to it: ⌘K, ⌘P and
 * ⌘⇧M work the palette, any other closes it and runs (`"chord"` and `"close-for-chord"`). Every other key is the
 * palette's alone, never the page's underneath: Escape backs out of a scope, then closes; ↑/↓ (⌃N/⌃P) move; Enter runs
 * the row, ⌘Enter its alternate; Tab or → at the end of what's typed goes into a project; ←/→ with nothing typed move
 * between tabs, ← and Backspace leaving a scope.
 */
export function paletteKeyStep(event: PaletteKey, state: PaletteKeyState, command?: string): PaletteKeyStep | "chord" | "close-for-chord" {
  if (command !== undefined) return PALETTE_CHORDS.has(command) ? "chord" : "close-for-chord"
  const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
  if (event.key === "Escape") return state.scoped ? { kind: "leave-scope" } : { kind: "close" }
  if (event.key === "ArrowDown" || (event.ctrlKey && event.key === "n")) return { kind: "move", by: 1 }
  if (event.key === "ArrowUp" || (event.ctrlKey && event.key === "p")) return { kind: "move", by: -1 }
  if (event.key === "Enter") return state.active ? { kind: "run", alternate: event.metaKey || event.ctrlKey } : { kind: "nothing" }
  if (event.key === "Tab" && plain) return state.rowScopes ? { kind: "enter-scope" } : { kind: "nothing" }
  if (event.key === "ArrowRight" && plain && state.caretAtEnd && state.rowScopes) return { kind: "enter-scope" }
  if (event.key === "ArrowRight" && plain && state.empty && !state.scoped) return { kind: "tab", by: 1 }
  if (event.key === "ArrowLeft" && plain && state.empty) return state.scoped ? { kind: "leave-scope" } : { kind: "tab", by: -1 }
  if (event.key === "Backspace" && state.empty && state.scoped) return { kind: "leave-scope" }
  return { kind: "typed" }
}

/** Whether a key step takes the key's default from the field (the caret's move, a Tab out of it). */
export function stopsDefault(step: PaletteKeyStep): boolean {
  return step.kind !== "typed"
}

/** The tab `by` steps along from `category`, wrapping round. */
export function nextCategory(category: PaletteCategory, by: 1 | -1): PaletteCategory {
  const index = CATEGORIES.findIndex((entry) => entry.id === category)
  return CATEGORIES[(index + by + CATEGORIES.length) % CATEGORIES.length]!.id
}

/** What the rows the search found are told apart from: what's typed and where. */
export interface PaletteExtrasContext {
  /** What's typed, trimmed. */
  raw: string
  prefix: string | undefined
  category: PaletteCategory
  scope: PaletteScope | undefined
  /** The window can open a folder (`useCanChooseFolder`). */
  canChooseFolder: boolean
  /** The window has its Search everything command. */
  canSearchConversations: boolean
}

/** The rows the palette makes from what's typed. */
export interface PaletteExtraRows {
  openProject: (raw: string) => PaletteItem
  searchConversations: (raw: string) => PaletteItem
  newThread: (raw: string, scope: PaletteScope | undefined) => PaletteItem
}

/**
 * The search's sections with the palette's own rows: a path or a GitHub address is a project to open, first; two
 * letters or more search every conversation, last; and nothing found makes the words a new Thread.
 */
export function withPaletteExtras(found: PaletteSection[], context: PaletteExtrasContext, rows: PaletteExtraRows): PaletteSection[] {
  const { raw, prefix, category, scope } = context
  const sections = [...found]
  if (context.canChooseFolder && !scope && category === "all" && asksForProject(raw))
    sections.unshift({ group: "projects", label: "Open project", more: 0, rows: [{ item: rows.openProject(raw) }] })
  if (raw.length >= 2 && !prefix && !scope && category === "all" && context.canSearchConversations)
    sections.push({ group: "actions", label: "In conversations", more: 0, rows: [{ item: rows.searchConversations(raw) }] })
  if (!sections.some((section) => section.label !== "In conversations") && raw && !prefix && category !== "files" && category !== "pulls" && scope?.kind !== "models")
    sections.push({ group: "actions", label: "No matches", more: 0, rows: [{ item: rows.newThread(raw, scope) }] })
  return sections
}
