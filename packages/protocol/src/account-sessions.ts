import type { AccountEvent } from "./account-events.js"
import { quietDevice, type ArchivedThread, type ListedSession, type QuietDevice, type QuietWhy, type SessionListings } from "./thread-listing.js"
import type { WaitingMessage } from "./waiting.js"

/** The account's events about its Threads, as against its devices: what the list of them follows. */
export type AccountListEvent = "sessions-listed" | "sessions-unlisted" | "messages-waiting" | "device-quiet" | "thread-archived" | "thread-unarchived"
/** A change to the account's list of Sessions, as its stream said it, with its number there. */
export type AccountListHeard = { seq: number; event: Extract<AccountEvent, { type: AccountListEvent }> }
const ACCOUNT_LIST_EVENTS: ReadonlySet<string> = new Set<AccountListEvent>(["sessions-listed", "sessions-unlisted", "messages-waiting", "device-quiet", "thread-archived", "thread-unarchived"])
/** Whether an account's event is about its list of Sessions, which `AccountSessions` follows, rather than its devices. */
export const isAccountListEvent = (event: AccountEvent): event is Extract<AccountEvent, { type: AccountListEvent }> => ACCOUNT_LIST_EVENTS.has(event.type)

/**
 * Each event replaces a whole value by key. Until a snapshot covers it, remember
 * only its latest number, even for a deletion of a key we haven't seen yet.
 */
class ListPart<T> {
  readonly rows = new Map<string, T>()
  readonly #changed = new Map<string, number>()

  apply(seq: number, key: string, value?: T): boolean {
    this.#changed.set(key, seq)
    if (value === undefined) return this.rows.delete(key)
    this.rows.set(key, value)
    return true
  }

  replace(seq: number, incoming: Map<string, T>): void {
    for (const [key, changed] of this.#changed) {
      if (changed <= seq) {
        this.#changed.delete(key)
        continue
      }
      const later = this.rows.get(key)
      if (later === undefined) incoming.delete(key)
      else incoming.set(key, later)
    }
    this.rows.clear()
    for (const [key, value] of incoming) this.rows.set(key, value)
  }

  clear(): void {
    this.rows.clear()
    this.#changed.clear()
  }
}

/**
 * The account's Sessions as every device lists them, held in step with the account's stream, by a Mac's host and a
 * browser alike: the list `GET /v1/sessions` answered, then each change the stream says after it, in order, by its
 * number. A change heard
 * before the list answered waits for it and applies only if it's newer; one heard twice, or older than the list,
 * changes nothing. So the list read and the stream can't disagree, whichever comes first. The cloud already held each
 * row to the one-owner rule; this keeps whatever it said last. Which devices are quiet is kept beside the rows, once
 * per device, as the cloud says it.
 */
export class AccountSessions {
  readonly #sessions = new ListPart<ListedSession>()
  /** Each Session's messages waiting for its owner, as the list and the stream said them last. */
  readonly #waiting = new ListPart<WaitingMessage[]>()
  /** Each quiet device, by ID: when the cloud last heard from it, and whether it takes a continue back (`QuietDevice`). */
  readonly #quiet = new ListPart<QuietDevice>()
  /** The account's archived cloud Threads, by cloud Thread: its own objects' word, never a device's. */
  readonly #archived = new ListPart<ArchivedThread>()
  /** The stream's number the list stands at; undefined until it's been read. */
  #seq: number | undefined
  /** Only a newer whole snapshot can supersede a read that repairs a gap. */
  #listedThrough: number | undefined
  readonly #early: AccountListHeard[] = []

  /** Whether the list has been read: until then a change heard only waits. */
  get known(): boolean {
    return this.#seq !== undefined
  }

  /** The stream's number the list stands at; undefined until it's been read. */
  get seq(): number | undefined {
    return this.#seq
  }

  /** Every listed Session, as the list now stands. */
  sessions(): ReadonlyMap<string, ListedSession> {
    return this.#sessions.rows
  }

  /** A Session's messages waiting for its owner, oldest first; none when nothing waits. */
  waiting(session: string): readonly WaitingMessage[] {
    return this.#waiting.rows.get(session) ?? []
  }

  /** When the cloud last heard from a quiet device; undefined for one it hears. */
  quietSince(deviceId: string): string | undefined {
    return this.#quiet.rows.get(deviceId)?.since
  }

  /** Why a quiet device went quiet, where it said (`QuietDevice.why`). */
  quietWhy(deviceId: string): QuietWhy | undefined {
    return this.#quiet.rows.get(deviceId)?.why
  }

  /** Every quiet device, as the cloud says it. */
  quiet(): readonly QuietDevice[] {
    return [...this.#quiet.rows.values()]
  }

  /** Every Session with messages waiting, and them. */
  allWaiting(): ReadonlyMap<string, readonly WaitingMessage[]> {
    return this.#waiting.rows
  }

  /** The account's archived cloud Threads, by cloud Thread, as the list and the stream said them last. */
  archived(): ReadonlyMap<string, ArchivedThread> {
    return this.#archived.rows
  }

  /** The whole list, as read: replaces what was held, then applies what the stream said after it. Whether anything changed. */
  listed(listings: SessionListings): boolean {
    const { seq } = listings
    if (this.#listedThrough !== undefined && seq < this.#listedThrough) return false
    const before = this.#snapshot()
    const waiting = new Map<string, WaitingMessage[]>()
    for (const message of listings.waiting ?? []) {
      const messages = waiting.get(message.session)
      if (messages) messages.push(message)
      else waiting.set(message.session, [message])
    }
    this.#sessions.replace(seq, new Map(listings.sessions.map(row => [row.session, row])))
    this.#waiting.replace(seq, waiting)
    this.#quiet.replace(seq, new Map(listings.quiet?.map(device => [device.deviceId, device])))
    this.#archived.replace(seq, new Map(listings.archived?.map(entry => [entry.thread, entry])))
    this.#listedThrough = seq
    this.#seq = Math.max(this.#seq ?? seq, seq)
    const early = this.#early.splice(0).sort((left, right) => left.seq - right.seq)
    for (const heard of early) this.#apply(heard)
    return before !== this.#snapshot()
  }

  /** One change the stream said: whether it changed the list. */
  heard(heard: AccountListHeard): boolean {
    if (this.#seq === undefined) {
      this.#early.push(heard)
      return false
    }
    return this.#apply(heard)
  }

  /** Forgets the list: signed out, or another account. */
  clear(): void {
    this.#sessions.clear()
    this.#waiting.clear()
    this.#quiet.clear()
    this.#archived.clear()
    this.#seq = undefined
    this.#listedThrough = undefined
    this.#early.length = 0
  }

  #apply({ seq, event }: AccountListHeard): boolean {
    if (this.#seq === undefined || seq <= this.#seq) return false
    this.#seq = seq
    if (event.type === "sessions-listed") {
      for (const session of event.sessions) this.#sessions.apply(seq, session.session, session)
      return true
    }
    if (event.type === "messages-waiting") {
      this.#waiting.apply(seq, event.session, event.messages.length ? event.messages : undefined)
      return true
    }
    if (event.type === "device-quiet") {
      if (event.since === null) return this.#quiet.apply(seq, event.deviceId)
      const held = this.#quiet.rows.get(event.deviceId)
      const changed = held?.since !== event.since || held.continues !== event.continues || held.why !== event.why
      this.#quiet.apply(seq, event.deviceId, quietDevice(event.deviceId, event.since, event.continues === true, event.why))
      return changed
    }
    if (event.type === "thread-archived") {
      this.#archived.apply(seq, event.thread.thread, event.thread)
      return true
    }
    if (event.type === "thread-unarchived") return this.#archived.apply(seq, event.thread)
    let changed = false
    for (const session of event.sessions) changed = this.#sessions.apply(seq, session) || changed
    return changed
  }

  #snapshot(): string {
    const waiting = [...this.#waiting.rows].sort(([left], [right]) => (left < right ? -1 : 1))
    const quiet = [...this.#quiet.rows.values()].sort((left, right) => (left.deviceId < right.deviceId ? -1 : 1))
    const archived = [...this.#archived.rows.values()].sort((left, right) => (left.thread < right.thread ? -1 : 1))
    return JSON.stringify([[...this.#sessions.rows.values()].sort((left, right) => (left.session < right.session ? -1 : 1)), waiting, quiet, archived])
  }
}
