import { selectionRange } from "./selection-range"

export interface Selectable {
  key: string
  revision: string
}

/** Keep focus separate from checks. A reversible sweep remembers only the rows it crossed. */
export class ListSelection {
  private order: readonly Selectable[] = []
  private positions = new Map<string, number>()
  private picked = new Map<string, string>()
  private anchor?: string
  private sweep?: { start: number; end: number; add: boolean; before: Map<string, boolean> }

  private readonly paint?: (key: string, checked: boolean) => void

  constructor(paint?: (key: string, checked: boolean) => void) {
    this.paint = paint
  }

  get size() { return this.picked.size }

  keys() {
    return this.order.filter(row => this.picked.has(row.key)).map(row => row.key)
  }

  sync(rows: readonly Selectable[]) {
    if (rows.length === this.order.length && rows.every((row, i) => row.key === this.order[i]?.key && row.revision === this.order[i]?.revision)) return
    this.cancel()
    this.order = rows
    this.positions = new Map(rows.map((row, index) => [row.key, index]))
    for (const [key, revision] of this.picked) {
      if (rows[this.positions.get(key) ?? -1]?.revision !== revision) this.set(key, false)
    }
    if (this.anchor && !this.positions.has(this.anchor)) this.anchor = undefined
  }

  private set(key: string, checked: boolean) {
    if (this.picked.has(key) === checked) return
    if (checked) this.picked.set(key, this.order[this.positions.get(key)!]!.revision)
    else this.picked.delete(key)
    this.paint?.(key, checked)
  }

  clear(keys?: Iterable<string>) {
    this.finish()
    this.anchor = undefined
    for (const key of keys ?? this.picked.keys()) this.set(key, false)
  }

  all() {
    this.finish()
    for (const row of this.order) this.set(row.key, true)
  }

  toggle(key: string, range = false) {
    const to = this.positions.get(key)
    if (to === undefined) return
    this.finish()
    const from = range && this.anchor ? this.positions.get(this.anchor) : undefined
    if (from === undefined) this.anchor = key
    const add = from !== undefined || !this.picked.has(key)
    for (const row of selectionRange(this.order, from ?? to, to)) this.set(row.key, add)
  }

  begin(key: string, add: boolean) {
    const start = this.positions.get(key)
    if (start === undefined) return
    this.sweep = { start, end: start, add: add || !this.picked.has(key), before: new Map() }
    this.extend(key)
  }

  extend(key: string) {
    const sweep = this.sweep
    const to = this.positions.get(key)
    if (!sweep || to === undefined) return
    const { start, end, add, before } = sweep
    for (const row of selectionRange(this.order, end, to)) {
      if (!before.has(row.key)) before.set(row.key, this.picked.has(row.key))
      const inside = rowPositionBetween(this.positions.get(row.key)!, start, to)
      this.set(row.key, inside ? add : before.get(row.key)!)
    }
    sweep.end = to
  }

  finish() {
    if (this.sweep) this.anchor = this.order[this.sweep.start]?.key
    this.sweep = undefined
  }

  cancel() {
    if (this.sweep) for (const [key, checked] of this.sweep.before) this.set(key, checked)
    this.sweep = undefined
  }
}

function rowPositionBetween(index: number, start: number, end: number) {
  return index >= Math.min(start, end) && index <= Math.max(start, end)
}
