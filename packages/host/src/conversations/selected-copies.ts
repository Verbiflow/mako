import type { CopyBinding } from "@mako/protocol/records"
import { THREAD_WATCHED_LEASE_MS } from "../contracts/children.js"
import type { CloudAccount } from "../usage/index.js"

type Entry = { conversationId: string }
type Display = {
  binding: CopyBinding
  current(): boolean
  watch: NonNullable<CloudAccount["watchDisplay"]>
  changed(): void
  through: number
  wanted: number
  stop?: () => void
}

/** A view may open just before its focus lease arrives. Remember the source on the entry,
 * but keep a subscription only while a local window watches that exact fallback. */
export class SelectedCopies {
  readonly #windows = new Map<string, { entry: Entry; timer: ReturnType<typeof setTimeout> }>()
  readonly #copies = new WeakMap<Entry, Display>()

  focus(client: string, entry: Entry): void {
    const held = this.#windows.get(client)
    if (held?.entry !== entry) this.blur(client)
    else clearTimeout(held.timer)
    const timer = setTimeout(() => this.blur(client), THREAD_WATCHED_LEASE_MS)
    timer.unref()
    this.#windows.set(client, { entry, timer })
    this.#join(entry)
  }

  blur(client: string, id?: string): void {
    const held = this.#windows.get(client)
    if (!held || id && held.entry.conversationId !== id) return
    clearTimeout(held.timer)
    this.#windows.delete(client)
    if ([...this.#windows.values()].some(window => window.entry === held.entry)) return
    const display = this.#copies.get(held.entry)
    if (!display) return
    // A suspended window can renew without a new read. Keep the cursor but
    // replace the object so callbacks from the retired watch cannot reach it.
    this.#copies.set(held.entry, { ...display, stop: undefined, wanted: 0 })
    display.stop?.()
  }

  close(): void {
    for (const client of this.#windows.keys()) this.blur(client)
  }

  release(entry: Entry): void {
    const display = this.#copies.get(entry)
    this.#copies.delete(entry)
    display?.stop?.()
  }

  reconcile(): void {
    for (const { entry } of this.#windows.values()) {
      const held = this.#copies.get(entry)
      if (held && !held.current()) this.release(entry)
    }
  }

  minimum(entry: Entry, client: string, binding: CopyBinding): number | undefined {
    const held = this.#copies.get(entry)
    if (this.#windows.get(client)?.entry === entry && held?.binding.tag === binding.tag &&
        held.wanted > held.through && held.current()) return held.wanted
  }

  read(entry: Entry, next: Omit<Display, "wanted" | "stop">, minimum?: number): void {
    const held = this.#copies.get(entry)
    if (held && held.binding.tag === next.binding.tag && held.current()) {
      held.through = Math.max(held.through, next.through)
      // A newer commit overtook the read. A failed or kept answer for the same
      // demand waits for another commit, focus or reconnect.
      if (minimum && held.wanted > Math.max(minimum, held.through)) held.changed()
      return
    }
    this.release(entry)
    this.#copies.set(entry, { ...next, wanted: 0 })
    this.#join(entry)
  }

  #join(entry: Entry): void {
    const held = this.#copies.get(entry)
    if (!held || held.stop || ![...this.#windows.values()].some(window => window.entry === entry) || !held.current()) return
    held.stop = held.watch({
      binding: held.binding,
      after: () => {
        held.wanted = 0
        return held.through
      },
      changed: through => {
        if (this.#copies.get(entry) !== held || through <= Math.max(held.through, held.wanted)) return
        if (!held.current()) return this.release(entry)
        held.wanted = through
        held.changed()
      },
    })
  }
}
