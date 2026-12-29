import type { AutomationDelivery } from "@mako/host/contracts/automations"
import type { ThreadMarkEntry } from "@mako/host/contracts/thread-marks"

type NoticeMark = Pick<ThreadMarkEntry, "thread" | "status" | "unreadAt"> & {
  tidy?: { id: string; notificationDelivery?: AutomationDelivery }
}

/** One banner when the first desktop suggestion arrives. Further marks join the same open review. */
export class TidyNoticeGroup {
  readonly #pending = new Map<string, string>()
  #loaded = false

  hydrate(entries: readonly NoticeMark[]): void {
    this.#pending.clear()
    this.#loaded = true
    this.update(entries)
  }

  update(entries: readonly NoticeMark[]): string | undefined {
    if (!this.#loaded) return undefined
    const empty = this.#pending.size === 0
    for (const entry of entries) {
      if (entry.tidy?.notificationDelivery === "desktop" && !entry.status && entry.unreadAt === null)
        this.#pending.set(entry.thread, entry.tidy.id)
      else this.#pending.delete(entry.thread)
    }
    return empty ? this.#pending.values().next().value : undefined
  }
}
