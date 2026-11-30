import { z } from "zod"
import { isDefaultOrder } from "./harness-defaults.js"

/**
 * Your models (Settings › Models): one ordered list of what Mako runs. Each harness has one row that follows its
 * default (no `model`: the person's choice in Settings › Models, else Mako's recommendation, `harness-defaults.ts`),
 * and the person may pin more rows, each a model of a harness. The list's order is the person's harness order: a
 * harness counts at its first row, for the harness Mako picks and for where work goes when a plan runs out. The first
 * `SHORTCUT_SLOTS` rows the person can use are ⌃⌘1–5, and the composer's picker lists them first.
 *
 * It's kept as two preferences that follow the account (`contracts/preferences.ts`): `harnessOrder`, which every build
 * reads, and `models.order`, the whole list, only while it holds a pinned row. Every writer writes both
 * (`savedModelOrder`). Where they disagree, because an older build changed the harness order alone, the harness order
 * wins and the list is read regrouped by it (`modelOrder`).
 */
export const ModelEntrySchema = z.lazy(() => z.object({
  harness: z.string().min(1).max(64),
  /** A pinned model; none for the row that follows the harness's default. */
  model: z.string().min(1).max(256).optional(),
}))
export type ModelEntry = z.infer<typeof ModelEntrySchema>

export const MODEL_ORDER_MAX = 40
export const ModelOrderSchema = z.lazy(() => z.array(ModelEntrySchema).max(MODEL_ORDER_MAX))

/** How many rows have a chord, ⌃⌘1 to ⌃⌘5. */
export const SHORTCUT_SLOTS = 5

export function sameEntry(left: ModelEntry, right: ModelEntry): boolean {
  return left.harness === right.harness && left.model === right.model
}

/** The harnesses in the list's order, each at its first row. */
export function harnessesOf(list: readonly ModelEntry[]): string[] {
  return [...new Set(list.map((entry) => entry.harness))]
}

/**
 * The list in effect: `saved` (`models.order`) over `order`, every known harness in the person's order
 * (`harnessOrder(saved, known)`). Rows of a harness not in `order` and repeated rows are dropped. A list whose harnesses
 * stand in another order than `order` is regrouped by it. A harness with no default row gets one, ahead of its pinned
 * rows, or where `order` puts it.
 */
export function modelOrder(saved: readonly ModelEntry[] | undefined, order: readonly string[]): ModelEntry[] {
  const kept: ModelEntry[] = []
  for (const entry of saved ?? []) {
    const row = entry.model === undefined ? { harness: entry.harness } : { harness: entry.harness, model: entry.model }
    if (order.includes(row.harness) && !kept.some((held) => sameEntry(held, row))) kept.push(row)
  }
  const list = followsOrder(kept, order) ? kept : order.flatMap((harness) => kept.filter((entry) => entry.harness === harness))
  for (const [at, harness] of order.entries()) {
    if (list.some((entry) => entry.harness === harness && entry.model === undefined)) continue
    const own = list.findIndex((entry) => entry.harness === harness)
    const later = list.findIndex((entry) => order.indexOf(entry.harness) > at)
    const index = own >= 0 ? own : later >= 0 ? later : list.length
    list.splice(index, 0, { harness })
  }
  return list
}

function followsOrder(list: readonly ModelEntry[], order: readonly string[]): boolean {
  const places = harnessesOf(list).map((harness) => order.indexOf(harness))
  return places.every((place, index) => index === 0 || place > places[index - 1]!)
}

/** `list` with `entry` pinned at its end, once; a default row is never pinned again. */
export function withPin(list: readonly ModelEntry[], entry: Required<ModelEntry>): ModelEntry[] {
  if (list.some((held) => sameEntry(held, entry)) || list.length >= MODEL_ORDER_MAX) return [...list]
  return [...list, { harness: entry.harness, model: entry.model }]
}

/**
 * `list` with `pins` (a window's loadout from before this list) merged in, in their own order, each after its
 * harness's first row and after the pin before it, so the harness order the person chose stays as it was. A pin that's
 * the harness's default already (`isDefault`), or in the list, isn't added again.
 */
export function withPins(list: readonly ModelEntry[], pins: readonly Required<ModelEntry>[], isDefault: (pin: Required<ModelEntry>) => boolean): ModelEntry[] {
  const next = [...list]
  let after = -1
  for (const pin of pins) {
    const first = next.findIndex((entry) => entry.harness === pin.harness)
    if (first < 0 || isDefault(pin) || next.length >= MODEL_ORDER_MAX) continue
    const held = next.findIndex((entry) => sameEntry(entry, pin))
    if (held >= 0) {
      after = Math.max(after, held)
      continue
    }
    after = Math.max(after, first) + 1
    next.splice(after, 0, { harness: pin.harness, model: pin.model })
  }
  return next
}

/** `list` with the row at `from` moved to `to`. */
export function movedEntry(list: readonly ModelEntry[], from: number, to: number): ModelEntry[] {
  const next = [...list]
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) return next
  const [entry] = next.splice(from, 1)
  next.splice(to, 0, entry!)
  return next
}

/** The two preferences that keep the list; null clears one back to Mako's own. */
export interface SavedModelOrder {
  harnessOrder: string[] | null
  models: ModelEntry[] | null
}

/**
 * The two preferences that keep `list` (`known`: every known harness in Mako's own order): the harness order, none
 * while it's Mako's own, so later defaults still reach it; and the whole list, none while no row is pinned, since the
 * harness order alone says it then.
 */
export function savedModelOrder(list: readonly ModelEntry[], known: readonly string[]): SavedModelOrder {
  const order = harnessesOf(list)
  const full = [...order, ...known.filter((harness) => !order.includes(harness))]
  return {
    harnessOrder: isDefaultOrder(full, known) ? null : full,
    models: list.some((entry) => entry.model !== undefined) ? list.map((entry) => ({ ...entry })) : null,
  }
}

/** A row as an agent names it (the `settings` tool): `claude` for a harness's default, `claude:opus` for a pinned model. */
export function entryWords(entry: ModelEntry): string {
  return entry.model === undefined ? entry.harness : `${entry.harness}:${entry.model}`
}

/** A row from an agent's words (`entryWords`); a harness ID holds no colon, so a model ID may. */
export function entryFromWords(words: string): ModelEntry {
  const at = words.indexOf(":")
  if (at < 0) return { harness: words.trim() }
  const model = words.slice(at + 1).trim()
  return model ? { harness: words.slice(0, at).trim(), model } : { harness: words.slice(0, at).trim() }
}
