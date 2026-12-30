import { useLayoutEffect, useState, type RefObject } from "react"
import { BulkBar } from "./list-bulk"
import { toast } from "sonner"
import { ListSelection, type Selectable } from "@/lib/list-selection"
import { cloudAccountStore, useCloudAccount } from "@/state/cloud-account"

export interface BulkAction {
  label: string
  success?: (count: number) => string
  scope: string
  /** Checked rows keep their revision while off screen. Only focus needs a mounted button. */
  windowed?: { rows: readonly Selectable[]; reveal: (key: string) => void }
  /** Return the keys completed. A failed or superseded item must never be retried automatically. */
  run: (rows: Selectable[], current: (row: Selectable) => boolean) => Promise<string[]> | string[]
}

function accountId(state: ReturnType<typeof cloudAccountStore.get>) {
  const account = state.account?.state
  return account?.status === "signed-in" ? account.account.id : undefined
}

interface Cell extends Selectable {
  button?: HTMLElement
  index: number
}

/** Only the summary repaints on a sweep. Index the mounted checks in display order after layout changes. */
export class Checks {
  private windowed?: BulkAction["windowed"]
  cells = new Map<string, Cell>()
  order: Cell[] = []
  selection = new ListSelection((key, checked) => this.cells.get(key)?.button?.setAttribute("aria-checked", String(checked)))
  busy = false
  active?: Cell
  extending = false
  generation = 0
  root?: HTMLElement
  notify = () => {}

  subscribe(notify: () => void) {
    this.notify = notify
    return () => { this.notify = () => {} }
  }

  attach(box: HTMLElement) {
    this.root = box
    const stop = listen(box, this)
    const observer = new MutationObserver(() => this.sync())
    observer.observe(box, { subtree: true, attributes: true, attributeFilter: ["inert"] })
    return () => {
      observer.disconnect()
      stop()
      this.root = undefined
    }
  }

  reset() {
    this.busy = false
    this.clear()
    this.generation++
    this.active = undefined
    this.extending = false
  }

  update(windowed: BulkAction["windowed"]) {
    this.windowed = windowed
    this.sync()
  }

  sync() {
    const order: Cell[] = []
    for (const button of this.root!.querySelectorAll<HTMLElement>("[data-list-check]")) {
      const key = button.closest<HTMLElement>("[data-list-row]")?.dataset.listRow
      if (key && !button.closest("[inert]")) order.push({ key, button, revision: button.dataset.listCheck!, index: order.length })
      else button.setAttribute("aria-checked", "false")
    }
    const mounted = new Map(order.map(cell => [cell.key, cell]))
    this.order = this.windowed?.rows.map(({ key, revision }, index) => ({ key, revision, index, button: mounted.get(key)?.button })) ?? order
    this.cells = this.windowed ? new Map(this.order.map(cell => [cell.key, cell])) : mounted
    this.selection.sync(this.order)
    for (const key of this.selection.keys()) this.cells.get(key)!.button?.setAttribute("aria-checked", "true")
    this.notify()
  }

  clear() {
    this.selection.clear()
    this.notify()
  }

  focus(cell?: Cell) {
    this.active = cell
    if (!cell) return
    const hidden = !this.cells.get(cell.key)?.button
    if (hidden) this.windowed?.reveal(cell.key)
    const button = this.cells.get(cell.key)?.button
    button?.focus({ preventScroll: true })
    if (hidden) button?.scrollIntoView({ block: "nearest" })
    return button
  }

  async apply(action: BulkAction) {
    if (this.busy) return
    this.sync()
    const rows = this.selection.keys().map(key => this.cells.get(key)!)
    if (!rows.length) return
    const generation = this.generation
    const account = accountId(cloudAccountStore.get())
    const current = (row: Selectable) => generation === this.generation && account === accountId(cloudAccountStore.get()) && this.cells.get(row.key)?.revision === row.revision
    this.busy = true
    this.notify()
    let completed: string[] = []
    try {
      completed = await action.run(rows, current)
    } catch {
      // A rejected batch (for example clipboard permission) leaves the checks available.
    } finally {
      if (this.root && generation === this.generation) {
        this.busy = false
        this.selection.clear(completed)
        this.notify()
        if (completed.length < rows.length) toast.error(`${action.label} · ${completed.length} of ${rows.length} confirmed`)
        else if (action.success) toast.success(action.success(rows.length))
        if (document.activeElement === document.body || document.activeElement?.closest("[data-list-bulk], [data-list-check]")) {
          const next = this.order[Math.min(rows[0]!.index, this.order.length - 1)]
          if (next) this.focus(next)
          else this.root.querySelector<HTMLElement>("[data-list-row][data-selected]")?.focus({ preventScroll: true })
        }
      }
    }
  }
}

function listen(root: HTMLElement, checks: Checks) {
  const { selection } = checks
  const scroll = root.matches("[data-list-scroller]") ? root : root.querySelector<HTMLElement>("[data-list-scroller]")!
  const header = scroll.querySelector<HTMLElement>("[data-list-header]")!
  let drag: { pointer: number; x: number; y: number } | undefined
  let frame = 0
  let suppress = false
  function cellAt(target: EventTarget | null) {
    if (!(target instanceof Element) || !root.contains(target)) return
    if (target.closest("button:not([data-list-check]),a,input,textarea,select,[contenteditable],[role=switch],[data-row-actions]")) return
    const key = target.closest<HTMLElement>("[data-list-row]")?.dataset.listRow
    return key ? checks.cells.get(key) : undefined
  }
  function sample(scrollAtEdge = true) {
    frame = 0
    if (!drag) return
    const top = header.getBoundingClientRect().bottom
    const bottom = scroll.getBoundingClientRect().bottom
    const y = Math.max(top + 1, Math.min(bottom - 1, drag.y))
    const cell = cellAt(document.elementFromPoint(drag.x, y))
    if (cell) {
      selection.extend(cell.key)
      checks.notify()
    }
    const speed = Math.max(0, 36 - (bottom - y)) - Math.max(0, 36 - (y - top))
    if (scrollAtEdge && speed) {
      const before = scroll.scrollTop
      scroll.scrollTop += speed
      if (scroll.scrollTop !== before) frame = requestAnimationFrame(() => sample())
    }
  }
  function end(cancel: boolean) {
    if (!drag) return
    const { pointer } = drag
    drag = undefined
    cancelAnimationFrame(frame)
    frame = 0
    if (cancel) selection.cancel()
    else selection.finish()
    if (root.hasPointerCapture(pointer)) root.releasePointerCapture(pointer)
    checks.notify()
  }
  const events = new AbortController()
  const options = { capture: true, signal: events.signal }
  root.addEventListener("pointerdown", event => {
    if (drag || !event.isPrimary) return
    checks.extending = false
    suppress = false
    const cell = cellAt(event.target)
    if (!cell || event.button !== 0 || event.pointerType === "touch" || event.shiftKey || checks.busy) return
    if (!(event.target instanceof Node) || !cell.button?.contains(event.target)) return
    event.preventDefault()
    suppress = true
    root.setPointerCapture(event.pointerId)
    drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY }
    checks.focus(cell)
    selection.begin(cell.key, false)
    checks.notify()
  }, options)
  root.addEventListener("pointermove", event => {
    if (drag?.pointer !== event.pointerId) return
    drag.y = event.clientY
    if (!frame) frame = requestAnimationFrame(() => sample())
  }, options)
  root.addEventListener("pointerup", event => {
    if (drag?.pointer !== event.pointerId) return
    drag.y = event.clientY
    cancelAnimationFrame(frame)
    sample(false)
    end(false)
  }, options)
  const cancel = () => end(true)
  root.addEventListener("pointercancel", cancel, options)
  root.addEventListener("lostpointercapture", cancel, options)
  window.addEventListener("blur", cancel, { signal: events.signal })
  root.addEventListener("click", event => {
    const cell = cellAt(event.target)
    if (!(suppress && event.detail)) {
      if (!cell) return
      if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !(event.target instanceof Node && cell.button?.contains(event.target))) {
        if (!checks.busy) checks.clear()
        cell.button?.closest<HTMLElement>("[data-list-row]")?.focus({ preventScroll: true })
        return
      }
      if (!checks.busy) {
        checks.focus(cell)
        selection.toggle(cell.key, event.shiftKey)
        checks.notify()
      }
    }
    suppress = false
    event.preventDefault()
    event.stopPropagation()
  }, options)
  root.addEventListener("dblclick", event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || (event.target instanceof Element && event.target.closest("[data-list-check]"))) event.stopPropagation()
  }, options)
  window.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.altKey) return
    if (!["Escape", " ", "x", "b", "a", "A"].includes(event.key) && !(event.shiftKey && (event.key === "ArrowDown" || event.key === "ArrowUp"))) return
    if (document.querySelector("[role=dialog],[role=menu],[role=listbox][data-state=open]")) return
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const cell = cellAt(target)
    const bar = target.closest("[data-list-bulk]")
    if (target.closest("input, textarea, select, [contenteditable]")) return
    const row = target.matches("[data-list-row]") && root.contains(target)
    if (event.key === "Escape" && (selection.size || drag) && (drag || cell || row || bar || target === document.body)) {
      if (drag) cancel()
      else if (!checks.busy) checks.clear()
      if (bar) checks.focus((checks.active && checks.cells.get(checks.active.key)) ?? checks.order[0])
    } else if ((!cell && !row) || drag || checks.busy) return
    else if (event.ctrlKey || event.metaKey) {
      if (event.key.toLowerCase() !== "a" || !checks.order.length) return
      selection.all()
    } else if (event.key === "b" && selection.size) {
      root.closest("section")?.querySelector<HTMLElement>("[data-list-bulk] button")?.focus()
    } else if (cell && (event.key === " " || event.key === "x")) {
      if (!event.repeat) selection.toggle(cell.key, event.shiftKey)
      checks.active = cell
    } else if (cell && event.shiftKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const next = checks.order[cell.index + (event.key === "ArrowDown" ? 1 : -1)] ?? cell
      if (!checks.extending || checks.active?.key !== cell.key) selection.begin(cell.key, true)
      checks.extending = true
      selection.extend(next.key)
      checks.focus(next)?.scrollIntoView({ block: "nearest" })
    } else return
    event.preventDefault()
    checks.notify()
  }, options)
  window.addEventListener("keyup", event => {
    if (event.key === "Shift" && checks.extending) {
      checks.extending = false
      selection.finish()
    }
  }, options)
  return () => {
    cancel()
    events.abort()
  }
}

export function useListBulk(root: RefObject<HTMLElement | null>, action: BulkAction) {
  const [checks] = useState(() => new Checks())
  const account = useCloudAccount(accountId)
  // Stay ahead of the page's ordinary arrow handler even after changing views.
  useLayoutEffect(() => checks.attach(root.current!), [checks, root])
  useLayoutEffect(() => () => checks.reset(), [account, action.scope, checks])
  useLayoutEffect(() => checks.update(action.windowed))
  return <BulkBar checks={checks} action={action} />
}
