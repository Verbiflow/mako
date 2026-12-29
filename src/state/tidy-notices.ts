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
    let opened = false
    for (const entry of entries) {
      if (entry.tidy?.notificationDelivery === "desktop" && !entry.status && entry.unreadAt === null) {
        if (!this.#pending.size) opened = true
        this.#pending.set(entry.thread, entry.tidy.id)
      } else this.#pending.delete(entry.thread)
    }
    return opened ? this.#pending.values().next().value : undefined
  }
}
