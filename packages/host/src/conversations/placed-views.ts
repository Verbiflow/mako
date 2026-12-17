import { createHash } from "node:crypto"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { VIEW_PREFIX } from "../contracts/placed-view.js"

function digest(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex")
}

export function viewAddress(account: string, row: ListedSession): string {
  const scope = digest([account, row.runsOn.kind === "device" && row.runsOn.deviceId, row.generation, row.thread,
    row.session, row.conversation, row.harness])
  return VIEW_PREFIX + row.session + ":" + scope + ":" + row.conversation
}

/**
 * A withdrawal must never give a stale bare address to the surviving peer. Remember only
 * a digest for each collision. Account rows, never these digests, supply the current route.
 */
export class PlacedViews {
  readonly #known = new Set<string>()
  readonly #addresses = new Map<string, string>()

  readonly #changed: () => void

  constructor(changed: () => void) { this.#changed = changed }

  restore(keys: string[] = []): void {
    for (const key of keys) this.#known.add(key)
  }

  stored(): string[] | undefined {
    return this.#known.size ? [...this.#known] : undefined
  }

  get active(): boolean { return !!this.#addresses.size }

  split(id: string, collision: boolean): boolean {
    if (!collision && !this.#known.size) return false
    const key = digest([id])
    if (this.#known.has(key)) return true
    if (!collision) return false
    this.#known.add(key)
    this.#changed()
    return true
  }

  clear(rows: Map<string, ListedSession | undefined>, only?: ReadonlySet<string>): void {
    for (const [session, address] of this.#addresses) {
      const row = rows.get(address)
      if (only && row && !only.has(row.conversation)) continue
      this.#addresses.delete(session)
      rows.delete(address)
    }
  }

  add(account: string, row: ListedSession): string {
    const address = viewAddress(account, row)
    this.#addresses.set(row.session, address)
    return address
  }

  id(row: ListedSession): string {
    return this.#addresses.get(row.session) ?? row.conversation
  }

  project(row: ListedSession): ListedSession {
    const view = this.#addresses.get(row.session)
    return view ? { ...row, conversation: view } : row
  }
}
